const { MockHttpsServer, fixture } = require('./https-server');

/**
 * Mock of a legacy SMA device (old web UI, e.g. Sunny Tripower Smart Energy).
 *
 * Session handling follows the device: the login returns a `sid` that every further request
 * carries as query parameter; an unknown or expired `sid` is answered with HTTP 200 and
 * `{err: 401}` in the body. Each login issues a new sid (`legacy-sid-1`, `legacy-sid-2`, ...).
 */
class LegacyDeviceMock extends MockHttpsServer {
    constructor() {
        super(request => this.handle(request));
        this.password = 'secret';
        this.logins = 0;
        /** @type {string | null} */
        this.sid = null;
        this.liveValues = fixture('legacy/getAllOnlValues.json');
        this.values = fixture('legacy/getValues.json');
    }

    /** Invalidates the current session, the next request with it is answered with err 401. */
    expireSession() {
        this.sid = null;
    }

    /**
     * Changes a single live value of the first (and only) device in getAllOnlValues.
     *
     * @param {string} key object key, e.g. "6100_40263F00"
     * @param {any[]} values list of `{val}` entries
     */
    setLiveValue(key, values) {
        const device = Object.keys(this.liveValues.result)[0];
        this.liveValues.result[device][key] = { 1: values };
    }

    /**
     * @param {import('./https-server').RecordedRequest} request recorded request
     * @returns {import('./https-server').MockResponse} response
     */
    handle(request) {
        const { method, path, query, body } = request;

        if (method === 'POST' && path === '/dyn/login.json') {
            if (!body || body.right !== 'istl' || body.pass !== this.password) {
                return { json: { err: 401 } };
            }
            this.logins++;
            const login = fixture('legacy/login.json');
            this.sid = login.result.sid.replace(/\d+$/, `${this.logins}`);
            login.result.sid = this.sid;
            return { json: login };
        }

        // Static files of the web UI need no session. The root page carries no script bundle, so
        // the adapter falls back to the plain translation file name.
        if (method === 'GET' && path === '/') {
            return { text: '<!doctype html><html><body></body></html>' };
        }
        if (method === 'GET' && path === '/data/ObjectMetadata_Istl.json') {
            return { json: fixture('legacy/ObjectMetadata_Istl.json') };
        }
        if (method === 'GET' && path === '/data/l10n/de-DE.json') {
            return { json: fixture('legacy/de-DE.json') };
        }

        if (method === 'POST' && path.startsWith('/dyn/')) {
            if (!this.sid || query.get('sid') !== this.sid) {
                return { json: { err: 401 } };
            }
            switch (path) {
                case '/dyn/getAllOnlValues.json':
                    return { json: this.liveValues };
                case '/dyn/getValues.json': {
                    // Answer only the requested keys, like the device does.
                    const keys = new Set(body?.keys || []);
                    const result = {};
                    for (const [device, values] of Object.entries(this.values.result)) {
                        result[device] = Object.fromEntries(Object.entries(values).filter(([key]) => keys.has(key)));
                    }
                    return { json: { result } };
                }
                case '/dyn/logout.json':
                    this.sid = null;
                    return { json: { result: { isLogin: false } } };
            }
        }
        return { status: 404, json: { err: 404 } };
    }
}

module.exports = { LegacyDeviceMock };
