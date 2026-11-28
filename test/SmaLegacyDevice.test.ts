import { expect } from 'chai';
import SmaLegacyDevice from '../src/SmaLegacyDevice';
import { SmaUnauthorizedError } from '../src/SmaDevice';
import { installTransport, type FakeResponse, type RecordedRequest } from './helpers/fakeTransport';
import login from './fixtures/legacy/login.json';
import metadata from './fixtures/legacy/ObjectMetadata_Istl.json';
import translations from './fixtures/legacy/de-DE.json';
import allOnlValues from './fixtures/legacy/getAllOnlValues.json';

/**
 * A legacy device (Sunny Tripower/Boy with the old web UI) that hands out a new session id
 * on every login and accepts only the most recent one.
 */
class FakeLegacyDevice {
    public sessions = 0;
    public validSid: string | null = null;
    /** Overrides for single paths. */
    public routes: Record<string, (request: RecordedRequest) => FakeResponse> = {};

    /**
     * @param request incoming request
     * @returns the answer of the device
     */
    public handle(request: RecordedRequest): FakeResponse | undefined {
        if (request.path in this.routes) {
            return this.routes[request.path](request);
        }
        if (request.path === '/dyn/login.json') {
            this.sessions++;
            this.validSid = `legacy-sid-${this.sessions}`;
            return { data: { result: { sid: this.validSid } } };
        }
        // An expired session is reported in the body of an HTTP 200.
        if (request.query.get('sid') !== this.validSid) {
            return { data: { err: 401 } };
        }
        switch (request.path) {
            case '/dyn/getAllOnlValues.json':
                return { data: allOnlValues };
            case '/dyn/logout.json':
                this.validSid = null;
                return { data: { result: { isLogin: false } } };
            case '/data/ObjectMetadata_Istl.json':
                return { data: metadata };
        }
        return undefined;
    }
}

/**
 * @returns a device wired to a fake legacy device
 */
function setup(): { device: SmaLegacyDevice; fake: FakeLegacyDevice; requests: RecordedRequest[] } {
    const device = new SmaLegacyDevice({ host: 'sma.invalid', password: 'secret' });
    const fake = new FakeLegacyDevice();
    const requests = installTransport(device, request => fake.handle(request));
    return { device, fake, requests };
}

describe('SmaLegacyDevice', () => {
    describe('login', () => {
        it('posts the password with the "istl" right and maps the sid to the access token', async () => {
            const { device, requests } = setup();

            const response = await device.authenticate();

            expect(response).to.deep.equal({ access_token: login.result.sid });
            expect(requests[0].method).to.equal('POST');
            expect(requests[0].path).to.equal('/dyn/login.json');
            expect(requests[0].data).to.deep.equal({ right: 'istl', pass: 'secret' });
        });

        it('notifies the authentication handler', async () => {
            const { device } = setup();
            const tokens: string[] = [];
            device.onAuthenticate(response => {
                tokens.push(response.access_token);
            });

            await device.authenticate();

            expect(tokens).to.deep.equal(['legacy-sid-1']);
        });

        it('rejects instead of continuing unauthenticated when the login fails', async () => {
            const { device, fake } = setup();
            fake.routes['/dyn/login.json'] = () => ({ status: 503, data: '' });

            await expect(device.authenticate()).to.be.rejected;
        });
    });

    describe('session id', () => {
        it('appends the sid as query parameter instead of an Authorization header', async () => {
            const { device, requests } = setup();
            await device.authenticate();

            await device.getAllOnlValues();

            const request = requests[requests.length - 1];
            expect(request.path).to.equal('/dyn/getAllOnlValues.json');
            expect(request.query.get('sid')).to.equal('legacy-sid-1');
            expect(request.data).to.deep.equal({ destDev: [] });
        });

        it('re-authenticates on an expired session and replays the request with the new sid', async () => {
            const { device, fake, requests } = setup();
            await device.authenticate();
            // The device restarted and forgot the session.
            fake.validSid = 'something-else';

            const response = await device.getAllOnlValues();

            expect(response).to.deep.equal(allOnlValues);
            const paths = requests.map(({ path, query }) => `${path}?sid=${query.get('sid')}`);
            expect(paths).to.deep.equal([
                '/dyn/login.json?sid=null',
                '/dyn/getAllOnlValues.json?sid=legacy-sid-1',
                '/dyn/login.json?sid=null',
                '/dyn/getAllOnlValues.json?sid=legacy-sid-2',
            ]);
        });

        it('rejects with an SmaUnauthorizedError if the replay is rejected as well', async () => {
            const { device, fake } = setup();
            await device.authenticate();
            fake.routes['/dyn/getAllOnlValues.json'] = () => ({ data: { err: 401 } });

            const error = await device.getAllOnlValues().then(
                () => null,
                (e: unknown) => e,
            );

            expect(error).to.be.instanceOf(SmaUnauthorizedError);
            expect(fake.sessions).to.equal(2);
        });
    });

    describe('requests', () => {
        it('requests the given keys with getValues', async () => {
            const { device, fake, requests } = setup();
            fake.routes['/dyn/getValues.json'] = () => ({ data: { result: {} } });
            await device.authenticate();

            await device.getValues(['6100_40263F00', '6800_10821E00']);

            expect(requests[requests.length - 1].data).to.deep.equal({
                destDev: [],
                keys: ['6100_40263F00', '6800_10821E00'],
            });
        });

        it('loads the object metadata', async () => {
            const { device } = setup();
            await device.authenticate();

            expect(await device.getObjectMetaData()).to.deep.equal(metadata);
        });

        it('logs out and forgets the session', async () => {
            const { device, requests } = setup();
            await device.authenticate();

            await device.logout();
            await device.logout();

            // The second call has no session left and must not hit the device again.
            expect(requests.filter(({ path }) => path === '/dyn/logout.json')).to.have.length(1);
        });
    });

    describe('tag translations', () => {
        it('resolves the cache-busted file name from the script bundle of the web UI', async () => {
            const { device, fake, requests } = setup();
            fake.routes['/'] = () => ({ data: '<script src="scripts/scripts.0a1b2c.js"></script>' });
            fake.routes['/scripts/scripts.0a1b2c.js'] = () => ({
                data: 'var cacheKeys={"data/l10n/en-US.json":"data/l10n/en-US.1.json","data/l10n/de-DE.json":"data/l10n/de-DE.4711.json"};',
            });
            fake.routes['/data/l10n/de-DE.4711.json'] = () => ({ data: translations });
            await device.authenticate();

            expect(await device.getTagTranslations()).to.deep.equal(translations);
            await device.getTagTranslations();

            // The lookup of the file name is cached, only the translations are fetched twice.
            expect(requests.filter(({ path }) => path === '/')).to.have.length(1);
            expect(requests.filter(({ path }) => path === '/data/l10n/de-DE.4711.json')).to.have.length(2);
        });

        it('falls back to the plain file name if the bundle cannot be found', async () => {
            const { device, fake } = setup();
            fake.routes['/'] = () => ({ data: '<html></html>' });
            fake.routes['/data/l10n/de-DE.json'] = () => ({ data: translations });
            await device.authenticate();

            expect(await device.getTagTranslations()).to.deep.equal(translations);
        });

        it('falls back to the plain file name if the web UI does not answer', async () => {
            const { device, fake } = setup();
            fake.routes['/'] = () => ({ status: 500, data: '' });
            fake.routes['/data/l10n/de-DE.json'] = () => ({ data: translations });
            await device.authenticate();

            expect(await device.getTagTranslations()).to.deep.equal(translations);
        });
    });
});
