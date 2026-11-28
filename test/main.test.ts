import { expect } from 'chai';
import sinon from 'sinon';
import type { LoginResponse, SmaDeviceConfig } from '../src/SmaDevice';
import { getDevices, getMeta } from '../src/data';
import {
    activeTimers,
    createMockEnvironment,
    esModule,
    loadAdapter,
    logged,
    object,
    runReady,
    runTimers,
    runUnload,
    stateValue,
    type MockEnvironment,
} from './helpers/mockAdapter';
import metadata from './fixtures/legacy/ObjectMetadata_Istl.json';
import translations from './fixtures/legacy/de-DE.json';
import allOnlValues from './fixtures/legacy/getAllOnlValues.json';
import values from './fixtures/legacy/getValues.json';
import live from './fixtures/ennexos/measurements-live.json';
import parameters from './fixtures/ennexos/parameters.json';

/** Replaces both device classes; records instances and stubs every device call. */
class DeviceStub {
    public static instances: DeviceStub[] = [];
    /** Runs on construction, lets a test replace single stubs before main.ts uses them. */
    public static configure: ((device: DeviceStub) => void) | null = null;
    public authHandler: ((response: LoginResponse) => void | Promise<void>) | null = null;
    public setSessionToken = sinon.spy();
    public authenticate = sinon.spy(async (): Promise<LoginResponse> => {
        const response = { access_token: 'token-1', expires_in: 300 };
        await this.authHandler?.(response);
        return response;
    });
    public logout = sinon.stub().resolves();

    // legacy
    public getObjectMetaData = sinon.stub().resolves(metadata);
    public getTagTranslations = sinon.stub().resolves(translations);
    public getAllOnlValues = sinon.stub().resolves(allOnlValues);
    public getValues = sinon.stub().resolves(values);

    // ennexOS
    public getDeviceDefinitions = sinon.stub().resolves(getDevices('TripowerX'));
    public getTranslations = sinon.stub().resolves(getMeta('TripowerX', 'de').META);
    public getLiveMeasurementValues = sinon.stub().resolves(live);
    public getParameters = sinon.stub().resolves(parameters);
    public setParameter = sinon.stub().resolves();

    /** @param config device configuration passed by main.ts */
    public constructor(public readonly config: SmaDeviceConfig) {
        DeviceStub.instances.push(this);
        DeviceStub.configure?.(this);
    }

    /** @param handler authentication handler of main.ts */
    public onAuthenticate(handler: (response: LoginResponse) => void | Promise<void>): void {
        this.authHandler = handler;
    }
}
class LegacyDeviceStub extends DeviceStub {}
class EnnexosDeviceStub extends DeviceStub {}

/**
 * @param overrides differing configuration values
 * @returns a usable instance configuration
 */
const buildConfig = (overrides: Partial<ioBroker.AdapterConfig> = {}): ioBroker.AdapterConfig => ({
    host: '192.168.0.10',
    legacyDevice: false,
    username: 'user',
    password: 'secret',
    storeSessionToken: false,
    intervalLiveData: 30,
    intervalFull: 300,
    ...overrides,
});

/**
 * @param config instance configuration
 * @param seed prepares the mock database before the adapter starts
 * @param configure adjusts the device stub right after main.ts created it
 * @returns the mock environment with the adapter loaded
 */
function setup(
    config: ioBroker.AdapterConfig,
    seed?: (env: MockEnvironment) => void,
    configure: ((device: DeviceStub) => void) | null = null,
): MockEnvironment {
    DeviceStub.instances = [];
    DeviceStub.configure = configure;
    const env = createMockEnvironment('sma-local', config);
    seed?.(env);
    loadAdapter(env, {
        './SmaLegacyDevice': esModule(LegacyDeviceStub),
        './SmaEnnexosDevice': esModule(EnnexosDeviceStub),
    });
    return env;
}

/** @returns the device created by main.ts */
const device = (): DeviceStub => {
    expect(DeviceStub.instances, 'device instances').to.have.length(1);
    return DeviceStub.instances[0];
};

describe('main (wiring)', () => {
    describe('configuration', () => {
        it('creates an ennexOS device with username and password by default', async () => {
            const env = setup(buildConfig());

            await runReady(env.adapter);

            expect(device()).to.be.instanceOf(EnnexosDeviceStub);
            expect(device().config).to.deep.equal({ host: '192.168.0.10', username: 'user', password: 'secret' });
        });

        it('creates a legacy device with the password only if "legacyDevice" is set', async () => {
            const env = setup(buildConfig({ legacyDevice: true }));

            await runReady(env.adapter);

            expect(device()).to.be.instanceOf(LegacyDeviceStub);
            expect(device().config).to.deep.equal({ host: '192.168.0.10', password: 'secret' });
        });

        it('does nothing without host', async () => {
            const env = setup(buildConfig({ host: '' }));

            expect(await runReady(env.adapter), 'terminate').to.equal(false);

            expect(DeviceStub.instances).to.be.empty;
            expect(logged(env, 'error')[0]).to.include('No host configured');
            expect(stateValue(env, 'info.connection')).to.equal(false);
        });

        it('does not crash on the placeholder host of the default configuration', async () => {
            const env = setup(buildConfig({ host: 'SMA[serial number].local' }));

            expect(await runReady(env.adapter), 'terminate').to.equal(false);

            expect(DeviceStub.instances).to.be.empty;
            expect(logged(env, 'error')[0]).to.include('is not a valid host');
            expect(env.timers).to.be.empty;
        });

        it('logs disabled polls', async () => {
            const env = setup(buildConfig({ intervalLiveData: 0, intervalFull: 0 }));

            await runReady(env.adapter);

            const info = logged(env, 'info').join('\n');
            expect(info).to.include('Will not receive live data');
            expect(info).to.include('Will not receive full data');
        });
    });

    describe('authentication', () => {
        it('authenticates on start and reports the connection', async () => {
            const env = setup(buildConfig());

            await runReady(env.adapter);

            expect(device().authenticate.calledOnce).to.equal(true);
            expect(stateValue(env, 'info.connection')).to.equal(true);
            // Without storeSessionToken the token must not end up in a state.
            expect(object(env, 'info.session')).to.equal(undefined);
        });

        it('stores the session token if configured', async () => {
            const env = setup(buildConfig({ storeSessionToken: true }));

            await runReady(env.adapter);

            expect(object(env, 'info.session')).to.have.nested.property('common.type', 'string');
            expect(stateValue(env, 'info.session')).to.equal('token-1');
        });

        it('reuses a stored session token instead of logging in again', async () => {
            const env = setup(buildConfig({ storeSessionToken: true }), ({ database }) => {
                database.publishState('sma-local.0.info.session', { val: 'stored-token', ack: true });
            });

            await runReady(env.adapter);

            expect(device().setSessionToken.calledOnceWith('stored-token')).to.equal(true);
            expect(device().authenticate.called).to.equal(false);
        });

        it('ignores a stored session token that was not acknowledged', async () => {
            const env = setup(buildConfig({ storeSessionToken: true }), ({ database }) => {
                database.publishState('sma-local.0.info.session', { val: 'stored-token', ack: false });
            });

            await runReady(env.adapter);

            expect(device().setSessionToken.called).to.equal(false);
            expect(device().authenticate.calledOnce).to.equal(true);
        });

        it('keeps running and resets the connection if the device cannot be reached', async () => {
            const error = Object.assign(new Error('connect ECONNREFUSED 192.168.0.10:443'), { code: 'ECONNREFUSED' });
            const env = setup(buildConfig(), undefined, stub => {
                stub.authenticate = sinon.stub().rejects(error) as any;
            });

            expect(await runReady(env.adapter), 'terminate').to.equal(false);

            expect(logged(env, 'error')[0]).to.equal(
                'Could not set up the device at 192.168.0.10: Error: connect ECONNREFUSED 192.168.0.10:443, code=ECONNREFUSED',
            );
            expect(stateValue(env, 'info.connection')).to.equal(false);
            expect(env.timers).to.be.empty;
        });
    });

    describe('legacy device', () => {
        const legacy = (): MockEnvironment => setup(buildConfig({ legacyDevice: true }));

        it('schedules live and full polls with the configured intervals', async () => {
            const env = legacy();

            await runReady(env.adapter);

            expect(env.timers.map(({ kind, ms }) => `${kind} ${ms}`)).to.deep.equal([
                'interval 30000',
                'timeout 1000',
                'interval 300000',
                'timeout 2000',
            ]);
        });

        it('creates channels and states from the object metadata', async () => {
            const env = legacy();
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(object(env, 'Parameter.835').common.name).to.equal('AC-Seite');
            expect(object(env, 'Parameter.835.230').common.name).to.equal('Netzmessungen');
            const power = object(env, 'Parameter.835.230.6100_40263F00');
            expect(power.common).to.include({ name: 'Leistung', unit: 'W', type: 'number', role: 'value', write: false });
            expect(power.native.TagId).to.equal(416);
            expect(stateValue(env, 'Parameter.835.230.6100_40263F00')).to.equal(2345);
        });

        it('scales values, splits multiple values and translates tags', async () => {
            const env = legacy();
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(stateValue(env, 'Parameter.835.230.6100_40465300')).to.be.closeTo(4.321, 1e-9);
            expect(stateValue(env, 'Parameter.834.309.6380_40251E00.0')).to.equal(1200);
            expect(stateValue(env, 'Parameter.834.309.6380_40251E00.1')).to.equal(1100);
            expect(stateValue(env, 'Parameter.830.309.6180_08214800')).to.equal('Ok');
            expect(object(env, 'Parameter.830.309.6180_08214800').common.type).to.equal('mixed');
        });

        it('fills keys without live value from the full poll as writable text', async () => {
            const env = legacy();
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(device().getValues.firstCall.args[0]).to.deep.equal(Object.keys(metadata));
            const name = object(env, 'Parameter.830.309.6800_10821E00');
            expect(name.common).to.include({ type: 'string', role: 'text', write: true });
            expect(stateValue(env, 'Parameter.830.309.6800_10821E00')).to.equal('STP 10.0 SE');
        });

        it('requests the full data in chunks of 64 keys spread over the interval', async () => {
            const keys = Array.from({ length: 130 }, (_, index) => `6100_${String(index).padStart(8, '0')}`);
            const largeMetadata = Object.fromEntries(keys.map(key => [key, metadata['6100_40263F00']]));
            const env = setup(buildConfig({ legacyDevice: true }), undefined, stub => {
                stub.getObjectMetaData = sinon.stub().resolves(largeMetadata);
                stub.getValues = sinon.stub().resolves({ result: { device: {} } });
                // Live values for keys missing in the metadata crash the poll (see .dev notes).
                stub.getAllOnlValues = sinon.stub().resolves({ result: { device: {} } });
            });
            await runReady(env.adapter);

            await runTimers(env, 'timeout');
            await runTimers(env, 'timeout');
            await runTimers(env, 'timeout');

            const chunks = device().getValues.getCalls().map(call => (call.args[0] as string[]).length);
            expect(chunks).to.deep.equal([64, 64, 2]);
            // 3 chunks: the interval of 300 s is split into 4 slots of 75 s.
            expect(env.timers.slice(4).map(({ ms }) => ms)).to.deep.equal([75000, 75000]);
        });

        it('falls back to raw tag ids if the translations cannot be loaded', async () => {
            const env = setup(buildConfig({ legacyDevice: true }), undefined, stub => {
                stub.getTagTranslations = sinon.stub().rejects(new Error('404'));
            });
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(logged(env, 'warn')[0]).to.include('Failed to fetch tag translations');
            expect(object(env, 'Parameter.835.230.6100_40263F00').common).to.include({ name: '416', unit: '18' });
        });

        it('resets the connection if a poll fails and recovers with the next one', async () => {
            const env = legacy();
            await runReady(env.adapter);
            device().getAllOnlValues.onFirstCall().rejects(new Error('socket hang up'));
            const [liveInterval] = env.timers;

            await liveInterval.callback();
            expect(logged(env, 'error')).to.include('Error: socket hang up');
            expect(stateValue(env, 'info.connection')).to.equal(false);

            await liveInterval.callback();
            expect(stateValue(env, 'info.connection')).to.equal(true);
        });
    });

    describe('ennexOS device', () => {
        it('schedules live data and parameter polls with the configured intervals', async () => {
            const env = setup(buildConfig());

            await runReady(env.adapter);

            expect(env.timers.map(({ kind, ms }) => `${kind} ${ms}`)).to.deep.equal([
                'interval 30000',
                'timeout 1000',
                'interval 300000',
                'timeout 2000',
            ]);
        });

        it('writes live values typed after the device definition', async () => {
            const env = setup(buildConfig());
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(object(env, 'Measurement.GridMs').common.name).to.equal('AC-Seite');
            const power = object(env, 'Measurement.GridMs.TotW');
            expect(power.common).to.include({ name: 'Leistung', unit: 'W', type: 'number', role: 'value', write: false });
            expect(stateValue(env, 'Measurement.GridMs.TotW')).to.equal(1500.5);
            // "NaN" means the device has no value for the channel right now.
            expect(stateValue(env, 'Measurement.GridMs.A.phsA')).to.equal(null);
            // Array channels ("[]" suffix) are split into one state per entry.
            expect(stateValue(env, 'Measurement.DcMs.Watt.0')).to.equal(800);
            expect(stateValue(env, 'Measurement.DcMs.Watt.1')).to.equal(700);
        });

        it('writes parameters with limits, keeps numeric TEXT values as string', async () => {
            const env = setup(buildConfig());
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(stateValue(env, 'Parameter.Nameplate.SerNum')).to.equal('3012345678');
            expect(object(env, 'Parameter.Nameplate.SerNum').common.type).to.equal('string');
            expect(stateValue(env, 'Parameter.Inverter.WMax')).to.equal(10000);
            expect(object(env, 'Parameter.Inverter.WMax').common).to.include({ min: 0, max: 10000, write: true });
        });

        it('warns about channels without device definition and keeps their raw value', async () => {
            const env = setup(buildConfig());
            await runReady(env.adapter);

            await runTimers(env, 'timeout');

            expect(logged(env, 'warn')).to.include('Device definition for Parameter.Vendor.Unknown not found.');
            expect(stateValue(env, 'Parameter.Vendor.Unknown')).to.equal('Abc');
            expect(object(env, 'Parameter.Vendor.Unknown').common.type).to.equal('mixed');
        });

        it('resets the connection if a poll fails', async () => {
            const env = setup(buildConfig());
            await runReady(env.adapter);
            device().getLiveMeasurementValues.rejects(new Error('socket hang up'));
            const [liveInterval] = env.timers;

            await liveInterval.callback();

            expect(logged(env, 'error')).to.include('Error: socket hang up');
            expect(stateValue(env, 'info.connection')).to.equal(false);
        });
    });

    describe('ennexOS parameter writes', () => {
        const enumParameter = {
            channelId: 'Parameter.GriSw.Auto',
            editable: true,
            state: 'Successful',
            timestamp: '2026-11-28T10:00:00.000Z',
            value: '1130',
            possibleValues: ['1129', '1130'],
        };

        /**
         * @returns the environment after the first parameter poll
         */
        async function started(): Promise<MockEnvironment> {
            const env = setup(buildConfig(), undefined, stub => {
                stub.getParameters.resolves([{ ...parameters[0], values: [...parameters[0].values, enumParameter] }]);
            });
            await runReady(env.adapter);
            await runTimers(env, 'timeout');
            return env;
        }

        /**
         * @param env mock environment
         * @param id state id without namespace
         * @param val new value
         * @param ack acknowledge flag
         */
        async function change(env: MockEnvironment, id: string, val: ioBroker.StateValue, ack = false): Promise<void> {
            await env.adapter.stateChangeHandler(`${env.adapter.namespace}.${id}`, { val, ack, ts: 0, lc: 0, from: 'test' });
        }

        it('subscribes to the parameter states', async () => {
            const env = await started();

            expect(env.adapter.subscribeStatesAsync).to.have.been.calledWith('Parameter.*');
        });

        it('sends a changed SCALAR parameter as number and acknowledges it', async () => {
            const env = await started();

            await change(env, 'Parameter.Inverter.WMax', '8000');

            expect(device().setParameter).to.have.been.calledOnceWithExactly('Parameter.Inverter.WMax', 8000);
            expect(env.database.getState(`${env.adapter.namespace}.Parameter.Inverter.WMax`)).to.include({ val: '8000', ack: true });
        });

        it('creates ENUM parameters as number with translated states and sends the tag id', async () => {
            const env = await started();
            expect(stateValue(env, 'Parameter.GriSw.Auto')).to.equal(1130);
            expect(object(env, 'Parameter.GriSw.Auto').common).to.deep.include({
                type: 'number',
                role: 'level',
                write: true,
                states: { 1129: 'Ja', 1130: 'Nein' },
            });

            await change(env, 'Parameter.GriSw.Auto', 'Ja');
            await change(env, 'Parameter.GriSw.Auto', 1130);

            expect(device().setParameter.args).to.deep.equal([
                ['Parameter.GriSw.Auto', 1129],
                ['Parameter.GriSw.Auto', 1130],
            ]);
        });

        it('ignores acknowledged changes, read-only parameters and invalid values', async () => {
            const env = await started();

            await change(env, 'Parameter.Inverter.WMax', 8000, true);
            await change(env, 'Parameter.Nameplate.SerNum', '1');
            await change(env, 'Parameter.GriSw.Auto', 'Vielleicht');

            expect(device().setParameter.args).to.deep.equal([]);
            expect(logged(env, 'warn')).to.include.members([
                'Parameter Parameter.Nameplate.SerNum is not writable, ignoring the change.',
                'Invalid value "Vielleicht" for parameter Parameter.GriSw.Auto.',
            ]);
        });

        it('logs a failed write and does not acknowledge the value', async () => {
            const env = await started();
            device().setParameter.rejects(new Error('Bad Request'));

            await change(env, 'Parameter.Inverter.WMax', 8000);

            expect(logged(env, 'error')).to.include('Failed to write parameter Parameter.Inverter.WMax: Error: Bad Request');
            expect(stateValue(env, 'Parameter.Inverter.WMax')).to.equal(10000);
        });
    });

    describe('unload', () => {
        it('clears all timers and logs out of a legacy device', async () => {
            const env = setup(buildConfig({ legacyDevice: true }));
            await runReady(env.adapter);

            await runUnload(env.adapter);

            expect(activeTimers(env)).to.be.empty;
            expect(device().logout.calledOnce).to.equal(true);
        });

        it('clears all timers of an ennexOS device without logout', async () => {
            const env = setup(buildConfig());
            await runReady(env.adapter);

            await runUnload(env.adapter);

            expect(activeTimers(env)).to.be.empty;
            expect(device().logout.called).to.equal(false);
        });

        it('calls the callback even if the logout fails', async () => {
            const env = setup(buildConfig({ legacyDevice: true }), undefined, stub => {
                stub.logout = sinon.stub().rejects(new Error('offline'));
            });
            await runReady(env.adapter);

            await runUnload(env.adapter);
        });

        it('calls the callback if the adapter never set up a device', async () => {
            const env = setup(buildConfig({ host: '' }));
            await runReady(env.adapter);

            await runUnload(env.adapter);
        });
    });
});
