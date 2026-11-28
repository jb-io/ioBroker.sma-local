const fs = require('node:fs');
const https = require('node:https');
const path = require('node:path');
const querystring = require('node:querystring');

const FIXTURES = path.join(__dirname, '..', 'fixtures');

/**
 * Reads a JSON fixture from test/fixtures/.
 *
 * @param {string} name path relative to test/fixtures, e.g. "legacy/login.json"
 * @returns {any} a fresh copy of the parsed fixture, safe to modify
 */
function fixture(name) {
    return JSON.parse(fs.readFileSync(path.join(FIXTURES, name), 'utf8'));
}

/**
 * @typedef {object} RecordedRequest
 * @property {string} method HTTP method
 * @property {string} path path without query string
 * @property {URLSearchParams} query parsed query string
 * @property {import('node:http').IncomingHttpHeaders} headers request headers
 * @property {any} body parsed JSON or form body, raw string otherwise
 * @property {number} [status] status code the mock answered with
 * @property {any} [response] JSON body the mock answered with
 */

/**
 * @typedef {object} MockResponse
 * @property {number} [status] HTTP status, 200 by default
 * @property {any} [json] body sent as JSON
 * @property {string} [text] body sent as plain text/html
 */

/**
 * Parses the request body according to its content type.
 *
 * @param {import('node:http').IncomingMessage} req incoming request
 * @param {string} raw raw body
 */
function parseBody(req, raw) {
    if (!raw) {
        return undefined;
    }
    const type = req.headers['content-type'] || '';
    try {
        if (type.includes('application/x-www-form-urlencoded')) {
            // axios sends objects as JSON if it does not serialise them itself, accept both
            return raw.trim().startsWith('{') ? JSON.parse(raw) : querystring.parse(raw);
        }
        return JSON.parse(raw);
    } catch {
        return raw;
    }
}

/**
 * HTTPS server on 127.0.0.1 with a dynamic port and the self-signed test certificate from
 * test/fixtures/tls/. The SMA devices use self-signed certificates as well; the adapter does
 * not verify them (`rejectUnauthorized: false` in SmaDevice), so no CA setup is needed.
 */
class MockHttpsServer {
    /**
     * @param {(request: RecordedRequest) => MockResponse} handler answers a request
     */
    constructor(handler) {
        this.handler = handler;
        /** @type {RecordedRequest[]} */
        this.requests = [];
        this.server = https.createServer(
            {
                key: fs.readFileSync(path.join(FIXTURES, 'tls', 'key.pem')),
                cert: fs.readFileSync(path.join(FIXTURES, 'tls', 'cert.pem')),
            },
            (req, res) => {
                let raw = '';
                req.setEncoding('utf8');
                req.on('data', chunk => (raw += chunk));
                req.on('end', () => {
                    const url = new URL(req.url || '/', 'https://127.0.0.1');
                    /** @type {RecordedRequest} */
                    const request = {
                        method: req.method || 'GET',
                        path: url.pathname,
                        query: url.searchParams,
                        headers: req.headers,
                        body: parseBody(req, raw),
                    };
                    let response;
                    try {
                        response = this.handler(request) || { status: 404, json: { error: 'not found' } };
                    } catch (error) {
                        response = { status: 500, json: { error: String(error) } };
                    }
                    request.status = response.status || 200;
                    request.response = response.json;
                    this.requests.push(request);
                    if (response.text !== undefined) {
                        res.writeHead(request.status, { 'content-type': 'text/html' });
                        res.end(response.text);
                    } else {
                        res.writeHead(request.status, { 'content-type': 'application/json' });
                        res.end(JSON.stringify(response.json ?? {}));
                    }
                });
            },
        );
    }

    /**
     * Starts listening on a free port.
     *
     * @returns {Promise<string>} host including port, as the adapter expects it in `native.host`
     */
    start() {
        return new Promise((resolve, reject) => {
            this.server.once('error', reject);
            this.server.listen(0, '127.0.0.1', () => {
                const address = /** @type {import('node:net').AddressInfo} */ (this.server.address());
                resolve(`127.0.0.1:${address.port}`);
            });
        });
    }

    /** Stops the server and drops the keep-alive connections of the adapter. */
    stop() {
        return new Promise(resolve => {
            this.server.closeAllConnections();
            this.server.close(() => resolve(undefined));
        });
    }

    /**
     * Recorded requests for a path.
     *
     * @param {string} path request path without query string
     * @returns {RecordedRequest[]} matching requests in order of arrival
     */
    requestsTo(path) {
        return this.requests.filter(request => request.path === path);
    }
}

module.exports = { MockHttpsServer, fixture };
