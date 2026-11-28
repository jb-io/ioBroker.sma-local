import { expect } from 'chai';
import SmaEnnexosDevice from '../src/SmaEnnexosDevice';
import { getDevices, getMeta } from '../src/data';
import { installTransport, type FakeResponse, type RecordedRequest } from './helpers/fakeTransport';
import token from './fixtures/ennexos/token.json';
import environmentTripowerX from './fixtures/ennexos/environment.tripower-x.json';
import environmentEvCharger from './fixtures/ennexos/environment.ev-charger.json';
import live from './fixtures/ennexos/measurements-live.json';
import parameters from './fixtures/ennexos/parameters.json';

/**
 * An ennexOS device (Sunny Tripower X, EV Charger) that issues bearer tokens and answers
 * an unknown token with HTTP 401.
 */
class FakeEnnexosDevice {
    public logins = 0;
    public validToken: string | null = null;
    public environment: unknown = environmentTripowerX;
    /** Status an expired token is answered with; some firmware versions send 500. */
    public expiredStatus = 401;

    /**
     * @param request incoming request
     * @returns the answer of the device
     */
    public handle(request: RecordedRequest): FakeResponse | undefined {
        if (request.path === '/api/v1/token') {
            this.logins++;
            this.validToken = `ennexos-token-${this.logins}`;
            return { data: { ...token, access_token: this.validToken } };
        }
        if (request.path === '/webui/assets/conf/environment.json') {
            return { data: this.environment };
        }
        if (request.authorization !== `Bearer ${this.validToken}`) {
            return { status: this.expiredStatus, data: {} };
        }
        switch (request.path) {
            case '/api/v1/measurements/live':
                return { data: live };
            case '/api/v1/parameters/search':
                return { data: parameters };
            case '/api/v1/parameters/IGULD:SELF':
                return request.method === 'PUT' ? { status: 204, data: '' } : undefined;
        }
        return undefined;
    }
}

/**
 * @returns a device wired to a fake ennexOS device
 */
function setup(): { device: SmaEnnexosDevice; fake: FakeEnnexosDevice; requests: RecordedRequest[] } {
    const device = new SmaEnnexosDevice({ host: 'sma.invalid', username: 'user', password: 'secret' });
    const fake = new FakeEnnexosDevice();
    const requests = installTransport(device, request => fake.handle(request));
    return { device, fake, requests };
}

describe('SmaEnnexosDevice', () => {
    describe('login', () => {
        it('posts the credentials form encoded and returns the token response', async () => {
            const { device, requests } = setup();

            const response = await device.authenticate();

            expect(response?.access_token).to.equal('ennexos-token-1');
            expect(response?.expires_in).to.equal(token.expires_in);
            expect(requests[0].contentType).to.equal('application/x-www-form-urlencoded');
            const form = new URLSearchParams(requests[0].data as string);
            expect(Object.fromEntries(form)).to.deep.equal({
                grant_type: 'password',
                username: 'user',
                password: 'secret',
            });
        });

        it('sends the token as bearer header afterwards', async () => {
            const { device, requests } = setup();
            await device.authenticate();

            await device.getLiveMeasurementValues();

            expect(requests[1].authorization).to.equal('Bearer ennexos-token-1');
        });
    });

    describe('re-authentication', () => {
        for (const status of [401, 500]) {
            it(`logs in again and replays the request with the fresh header on HTTP ${status}`, async () => {
                const { device, fake, requests } = setup();
                fake.expiredStatus = status;
                device.setSessionToken('stored-token-from-last-run');

                const response = await device.getParameters();

                expect(response).to.deep.equal(parameters);
                expect(requests.map(({ path, authorization }) => `${path} ${authorization}`)).to.deep.equal([
                    '/api/v1/parameters/search Bearer stored-token-from-last-run',
                    '/api/v1/token undefined',
                    '/api/v1/parameters/search Bearer ennexos-token-1',
                ]);
            });
        }

        it('does not try to re-authenticate a failing login', async () => {
            const { device, fake } = setup();
            fake.handle = () => ({ status: 401, data: {} });

            await expect(device.authenticate()).to.be.rejected;
        });
    });

    describe('requests', () => {
        it('queries live values and parameters of the own component', async () => {
            const { device, requests } = setup();
            await device.authenticate();

            expect(await device.getLiveMeasurementValues()).to.deep.equal(live);
            expect(await device.getParameters()).to.deep.equal(parameters);

            expect(requests[1].data).to.deep.equal([{ componentId: 'IGULD:SELF' }]);
            expect(requests[2].data).to.deep.equal({ queryItems: [{ componentId: 'IGULD:SELF' }] });
        });

        it('writes a parameter of the own component like the WebUI', async () => {
            const { device, requests } = setup();
            await device.authenticate();

            await device.setParameter('Parameter.Chrg.Plan.En', 10);

            const [, write] = requests;
            expect(`${write.method} ${write.path}`).to.equal('PUT /api/v1/parameters/IGULD:SELF');
            expect(write.data).to.deep.include({ values: [{ channelId: 'Parameter.Chrg.Plan.En', timestamp: (write.data as any).values[0].timestamp, value: 10 }] });
            expect((write.data as any).values[0].timestamp).to.match(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
        });

        it('requests the environment only once', async () => {
            const { device, requests } = setup();

            await device.getEnvironment();
            await device.getEnvironment();

            expect(requests.filter(({ path }) => path === '/webui/assets/conf/environment.json')).to.have.length(1);
        });
    });

    describe('device definitions and translations', () => {
        it('uses the Tripower X data for the "universe-prod" environment', async () => {
            const { device } = setup();

            expect(await device.getDeviceDefinitions()).to.equal(getDevices('TripowerX'));
            expect(await device.getTranslations()).to.equal(getMeta('TripowerX', 'de').META);
        });

        it('uses the EV Charger data for the "evcharger" environment', async () => {
            const { device, fake } = setup();
            fake.environment = environmentEvCharger;

            expect(await device.getDeviceDefinitions()).to.equal(getDevices('EvCharger'));
            expect(await device.getTranslations()).to.equal(getMeta('EvCharger', 'de').META);
        });
    });
});
