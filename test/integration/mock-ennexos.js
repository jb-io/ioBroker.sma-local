const { MockHttpsServer, fixture } = require('./https-server');

/**
 * Mock of an ennexOS device (new web UI): Sunny Tripower X or SMA EV Charger.
 *
 * The device model is reported by `/webui/assets/conf/environment.json`. Every token request
 * issues a new bearer token (`ennexos-token-1`, `ennexos-token-2`, ...); the API answers a
 * missing or expired token with HTTP 401.
 */
class EnnexosDeviceMock extends MockHttpsServer {
    /**
     * @param {'tripower-x' | 'ev-charger'} model selects the environment.json fixture
     */
    constructor(model) {
        super(request => this.handle(request));
        this.environment = fixture(`ennexos/environment.${model}.json`);
        this.username = 'user';
        this.password = 'secret';
        this.logins = 0;
        /** @type {string | null} */
        this.token = null;
        this.live = fixture('ennexos/measurements-live.json');
        this.parameters = fixture('ennexos/parameters.json');
    }

    /** Invalidates the current token, the next API request with it is answered with 401. */
    expireToken() {
        this.token = null;
    }

    /**
     * Sets (or adds) a single-value live channel.
     *
     * @param {string} channelId channel id, e.g. "Measurement.GridMs.TotW"
     * @param {string} value value as the device sends it (always a string)
     */
    setLiveValue(channelId, value) {
        const values = [{ time: new Date().toISOString(), value }];
        const channel = this.live.find(item => item.channelId === channelId);
        if (channel) {
            channel.values = values;
        } else {
            this.live.push({ channelId, componentId: 'IGULD:SELF', values });
        }
    }

    /**
     * @param {import('./https-server').RecordedRequest} request recorded request
     * @returns {import('./https-server').MockResponse} response
     */
    handle(request) {
        const { method, path, headers, body } = request;

        if (method === 'POST' && path === '/api/v1/token') {
            if (
                !body ||
                body.grant_type !== 'password' ||
                body.username !== this.username ||
                body.password !== this.password
            ) {
                return { status: 401, json: { error: 'invalid_grant' } };
            }
            this.logins++;
            const token = fixture('ennexos/token.json');
            this.token = token.access_token.replace(/\d+$/, `${this.logins}`);
            token.access_token = this.token;
            return { json: token };
        }

        // The web UI assets are served without authentication.
        if (method === 'GET' && path === '/webui/assets/conf/environment.json') {
            return { json: this.environment };
        }

        if (path.startsWith('/api/v1/')) {
            if (!this.token || headers.authorization !== `Bearer ${this.token}`) {
                return { status: 401, json: { error: 'unauthorized' } };
            }
            if (method === 'POST' && path === '/api/v1/measurements/live') {
                return { json: this.live };
            }
            if (method === 'POST' && path === '/api/v1/parameters/search') {
                return { json: this.parameters };
            }
        }
        return { status: 404, json: { error: 'not found' } };
    }
}

module.exports = { EnnexosDeviceMock };
