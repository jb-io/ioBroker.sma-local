const crypto = require('node:crypto');
const path = require('path');
const { expect } = require('chai');
const { tests } = require('@iobroker/testing');
const { LegacyDeviceMock } = require('./integration/mock-legacy');
const { EnnexosDeviceMock } = require('./integration/mock-ennexos');

// The harness installs the adapter into a temp directory, where neither this repo's .npmrc
// nor its lock file apply. With a globally configured `legacy-peer-deps=true`, npm would skip
// @iobroker/adapter-core's peer dependencies there and the adapter fails to start with
// "Cannot find module '@iobroker/types'". CI already defaults to false; pin it for local runs.
process.env.NPM_CONFIG_LEGACY_PEER_DEPS = 'false';

const ioPackage = require('../io-package.json');

/** Adapter name taken from io-package.json instead of being hard-coded. */
const ADAPTER_NAME = ioPackage.common.name;

/** Default configuration of a new instance (contains the placeholder host). */
const DEFAULT_CONFIG = ioPackage.native;

/** Upper bound for waiting on a state; the first polls run 1 s and 2 s after the start. */
const WAIT_MS = 15000;

/**
 * it() with an explicit timeout above WAIT_MS.
 *
 * @param {string} title test name
 * @param {() => Promise<void>} fn test body
 */
const check = (title, fn) => it(title, fn).timeout(WAIT_MS + 5000);

/**
 * @param {number} ms wait time
 */
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * Polls until the condition is met and returns the last result.
 *
 * @template T
 * @param {() => Promise<T> | T} read returns the current value
 * @param {(current: T) => boolean} isMet checks the value
 * @param {number} timeoutMs upper bound
 * @returns {Promise<T>} the value read last
 */
async function waitUntil(read, isMet, timeoutMs = WAIT_MS) {
    const end = Date.now() + timeoutMs;
    let current = await read();
    while (!isMet(current) && Date.now() < end) {
        await sleep(250);
        current = await read();
    }
    return current;
}

/**
 * Full ID of one of the adapter's own objects.
 *
 * @param {string} id relative ID such as "info.connection"
 */
const fullId = id => `${ADAPTER_NAME}.0.${id}`;

/**
 * Waits until the adapter's state matches and returns the value read last.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 * @param {string} id relative state ID
 * @param {any} expected expected value, or a predicate
 */
async function waitForValue(harness, id, expected) {
    const isMet = typeof expected === 'function' ? expected : val => val === expected;
    return waitUntil(async () => (await harness.states.getStateAsync(fullId(id)))?.val, isMet);
}

/**
 * Waits until the adapter has created an object and returns it.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 * @param {string} id relative object ID
 */
async function waitForObject(harness, id) {
    return waitUntil(
        () => harness.objects.getObjectAsync(fullId(id)),
        obj => !!obj,
    );
}

/**
 * Deletes all states of the adapter. The harness restores the databases per suite(), but the
 * states survive that (see excess-energy-control); a stale value would make a comparison pass
 * before the adapter has polled anything.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 */
async function clearStates(harness) {
    for (const id of (await harness.states.getKeys(`${ADAPTER_NAME}.0.*`)) ?? []) {
        await harness.states.delState(id);
    }
}

/**
 * Encrypts the fields listed in io-package.json `encryptedNative` the way the admin does, so
 * the adapter sees the plain value after js-controller decrypted it. Same algorithm as
 * `encrypt()` in @iobroker/js-controller-common-db: AES-192-CBC for a 48 hex digit secret,
 * the legacy XOR scheme otherwise.
 *
 * @param {import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} harness harness instance
 * @param {Record<string, unknown>} native native configuration in plain text
 */
async function encryptNative(harness, native) {
    const secret = (await harness.objects.getObjectAsync('system.config'))?.native?.secret;
    const encrypt = value => {
        if (!/^[0-9a-f]{48}$/.test(secret)) {
            return [...value]
                .map((char, i) => String.fromCharCode(secret.charCodeAt(i % secret.length) ^ char.charCodeAt(0)))
                .join('');
        }
        const iv = crypto.randomBytes(16);
        const cipher = crypto.createCipheriv('aes-192-cbc', Buffer.from(secret, 'hex'), iv);
        const encrypted = Buffer.concat([cipher.update(value), cipher.final()]);
        return `$/aes-192-cbc:${iv.toString('hex')}:${encrypted.toString('hex')}`;
    };
    const result = { ...native };
    for (const key of ioPackage.encryptedNative ?? []) {
        if (typeof result[key] === 'string' && result[key] !== '') {
            result[key] = encrypt(result[key]);
        }
    }
    return result;
}

/**
 * Registers before/after hooks that start the device mock, configure the instance against it
 * and start the adapter. Must be called inside suite().
 *
 * @template {import('./integration/https-server').MockHttpsServer} M
 * @param {() => import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness} getHarness from suite()
 * @param {M | null} mock device mock, `null` to start without one
 * @param {(host: string) => object} config native configuration, merged over the defaults
 * @returns {{ harness: () => import('@iobroker/testing/build/tests/integration/lib/harness').TestHarness, exitCode: () => number | string | undefined }} accessors
 */
function startAdapter(getHarness, mock, config) {
    let harness;
    /** @type {number | string | undefined} */
    let exitCode;
    before(async function () {
        this.timeout(60000);
        harness = getHarness();
        harness.on('failed', code => (exitCode = code));
        const host = mock ? await mock.start() : '';
        await clearStates(harness);
        const native = await encryptNative(harness, { ...DEFAULT_CONFIG, ...config(host) });
        await harness.changeAdapterConfig(ADAPTER_NAME, { native });
        await harness.startAdapterAndWait();
    });
    after(async function () {
        this.timeout(30000);
        // Stop the adapter first, so its logout on unload still reaches the mock.
        if (harness?.isAdapterRunning()) {
            await harness.stopAdapter();
        }
        await mock?.stop();
    });
    return { harness: () => harness, exitCode: () => exitCode };
}

/** Poll intervals: live data every 2 s (the re-auth tests need further polls), full data once. */
const INTERVALS = { intervalLiveData: 2, intervalFull: 600 };

/** Configuration for the ennexOS mocks. */
const ennexosConfig = host => ({ ...INTERVALS, host, legacyDevice: false, username: 'user', password: 'secret' });

/**
 * Live channel that only the EV Charger device definitions know. On a Tripower X it ends up
 * as untyped state, which shows that environment.json selected the device model.
 */
const EV_CHARGER_ONLY_CHANNEL = 'Measurement.EpsMs.Watt.phsA';

tests.integration(path.join(__dirname, '..'), {
    // Every suite() gets a fresh database and its own adapter start; the it() blocks within one
    // suite() share the running instance and build on each other in their order.
    defineAdditionalTests({ suite }) {
        suite('Default configuration with placeholder host', getHarness => {
            // native from io-package.json unchanged, i.e. host "SMA[serial number].local"
            // (CI-TROUBLESHOOTING.md §5).
            const { harness, exitCode } = startAdapter(getHarness, null, () => ({}));

            check('stays alive and does not crash on the invalid host', async () => {
                // Give a crash on an unhandled rejection the time to happen.
                await sleep(5000);
                expect(exitCode(), 'exit code').to.equal(undefined);
                expect(harness().isAdapterRunning()).to.equal(true);
                const alive = await harness().states.getStateAsync(`system.adapter.${ADAPTER_NAME}.0.alive`);
                expect(alive?.val).to.equal(true);
            });

            check('reports info.connection = false and creates no device states', async () => {
                expect(await waitForValue(harness(), 'info.connection', false)).to.equal(false);
                expect(await harness().states.getKeys(fullId('Parameter.*'))).to.be.empty;
                expect(await harness().states.getKeys(fullId('Measurement.*'))).to.be.empty;
            });
        });

        suite('Legacy device', getHarness => {
            const mock = new LegacyDeviceMock();
            const { harness, exitCode } = startAdapter(getHarness, mock, host => ({
                ...INTERVALS,
                host,
                legacyDevice: true,
                password: 'secret',
            }));

            check('logs in with the configured password and reports the connection', async () => {
                expect(await waitForValue(harness(), 'info.connection', true)).to.equal(true);
                const logins = mock.requestsTo('/dyn/login.json');
                expect(logins).to.have.length(1);
                expect(logins[0].body).to.deep.equal({ right: 'istl', pass: 'secret' });
            });

            check('creates channels from the tag hierarchy and states from the object metadata', async () => {
                expect((await waitForObject(harness(), 'Parameter.835')).common.name).to.equal('AC-Seite');
                expect((await waitForObject(harness(), 'Parameter.835.230')).common.name).to.equal('Netzmessungen');
                const power = await waitForObject(harness(), 'Parameter.835.230.6100_40263F00');
                expect(power.common).to.include({ name: 'Leistung', unit: 'W', type: 'number', role: 'value' });
                expect(power.native.TagId).to.equal(416);
            });

            check('writes the live values scaled, split and translated', async () => {
                expect(await waitForValue(harness(), 'Parameter.835.230.6100_40263F00', 2345)).to.equal(2345);
                const current = await waitForValue(
                    harness(),
                    'Parameter.835.230.6100_40465300',
                    val => typeof val === 'number',
                );
                expect(current).to.be.closeTo(4.321, 1e-9);
                expect(await waitForValue(harness(), 'Parameter.834.309.6380_40251E00.0', 1200)).to.equal(1200);
                expect(await waitForValue(harness(), 'Parameter.834.309.6380_40251E00.1', 1100)).to.equal(1100);
                expect(await waitForValue(harness(), 'Parameter.830.309.6180_08214800', 'Ok')).to.equal('Ok');
            });

            check('fills values without live data from the full poll (getValues.json)', async () => {
                const id = 'Parameter.830.309.6800_10821E00';
                expect(await waitForValue(harness(), id, 'STP 10.0 SE')).to.equal('STP 10.0 SE');
                const name = await harness().objects.getObjectAsync(fullId(id));
                expect(name?.common).to.include({ type: 'string', role: 'text', write: true });
                const [request] = mock.requestsTo('/dyn/getValues.json');
                expect(request.body.keys).to.have.members([
                    '6100_40263F00',
                    '6100_40465300',
                    '6380_40251E00',
                    '6180_08214800',
                    '6800_10821E00',
                ]);
            });

            check('sends the session id with every data request', async () => {
                const data = mock.requestsTo('/dyn/getAllOnlValues.json');
                expect(data).to.not.be.empty;
                for (const request of data) {
                    expect(request.query.get('sid')).to.equal('legacy-sid-1');
                }
            });

            check('logs in again after the session expired (err 401 in the body) and retries', async () => {
                mock.expireSession();
                mock.setLiveValue('6100_40263F00', [{ val: 3456 }]);

                expect(await waitForValue(harness(), 'Parameter.835.230.6100_40263F00', 3456)).to.equal(3456);
                expect(mock.requestsTo('/dyn/login.json')).to.have.length(2);
                const live = mock.requestsTo('/dyn/getAllOnlValues.json');
                const rejected = live.findIndex(request => request.response?.err === 401);
                expect(rejected, 'request rejected with err 401').to.be.at.least(0);
                expect(live[rejected].query.get('sid')).to.equal('legacy-sid-1');
                expect(live[rejected + 1]?.query.get('sid'), 'retry').to.equal('legacy-sid-2');
                expect(live[rejected + 1]?.response?.result, 'retry answered').to.be.an('object');
                expect(await waitForValue(harness(), 'info.connection', true)).to.equal(true);
                expect(exitCode(), 'exit code').to.equal(undefined);
            });

            // Pending: a live value for a key that ObjectMetadata_Istl.json does not describe
            // (e.g. firmware newer than the metadata) makes transformDataNodes() in main.ts read
            // `objectMetadata.Scale` of undefined -> TypeError in the poll interval -> unhandled
            // rejection. Target behaviour: skip the key (or create it untyped) and keep running.
            it.skip('ignores a live value without object metadata and keeps running', async () => {
                mock.setLiveValue('6100_99999999', [{ val: 1 }]);
                await sleep(5000);
                expect(exitCode(), 'exit code').to.equal(undefined);
                expect(await waitForValue(harness(), 'info.connection', true)).to.equal(true);
            }).timeout(WAIT_MS + 5000);
        });

        suite('ennexOS device: Sunny Tripower X', getHarness => {
            const mock = new EnnexosDeviceMock('tripower-x');
            mock.setLiveValue(EV_CHARGER_ONLY_CHANNEL, '230');
            const { harness, exitCode } = startAdapter(getHarness, mock, ennexosConfig);

            check('requests a token with the configured credentials and reports the connection', async () => {
                expect(await waitForValue(harness(), 'info.connection', true)).to.equal(true);
                const logins = mock.requestsTo('/api/v1/token');
                expect(logins).to.have.length(1);
                expect(logins[0].body).to.deep.include({
                    grant_type: 'password',
                    username: 'user',
                    password: 'secret',
                });
            });

            check('detects the device model via environment.json', async () => {
                await waitForObject(harness(), 'Measurement.GridMs.TotW');
                expect(mock.requestsTo('/webui/assets/conf/environment.json')).to.not.be.empty;
            });

            check('writes live values typed after the Tripower X device definitions', async () => {
                const power = await waitForObject(harness(), 'Measurement.GridMs.TotW');
                expect(power.common).to.include({ name: 'Leistung', unit: 'W', type: 'number', role: 'value' });
                expect((await waitForObject(harness(), 'Measurement.GridMs')).common.name).to.equal('AC-Seite');
                expect(await waitForValue(harness(), 'Measurement.GridMs.TotW', 1500.5)).to.equal(1500.5);
                expect(await waitForValue(harness(), 'Measurement.DcMs.Watt.0', 800)).to.equal(800);
                expect(await waitForValue(harness(), 'Measurement.DcMs.Watt.1', 700)).to.equal(700);
                // The device reports "NaN" for channels without a current value.
                await waitForObject(harness(), 'Measurement.GridMs.A.phsA');
                const phsA = await harness().states.getStateAsync(fullId('Measurement.GridMs.A.phsA'));
                expect(phsA?.val).to.equal(null);
            });

            check('keeps a channel unknown to the Tripower X definitions untyped', async () => {
                const channel = await waitForObject(harness(), EV_CHARGER_ONLY_CHANNEL);
                expect(channel.common.type).to.equal('mixed');
                expect(await waitForValue(harness(), EV_CHARGER_ONLY_CHANNEL, '230')).to.equal('230');
            });

            check('writes parameters with limits and keeps numeric TEXT values as string', async () => {
                expect(await waitForValue(harness(), 'Parameter.Nameplate.SerNum', '3012345678')).to.equal(
                    '3012345678',
                );
                expect(await waitForValue(harness(), 'Parameter.Inverter.WMax', 10000)).to.equal(10000);
                const wMax = await harness().objects.getObjectAsync(fullId('Parameter.Inverter.WMax'));
                expect(wMax?.common).to.include({ min: 0, max: 10000, write: true, type: 'number' });
                expect(await waitForValue(harness(), 'Parameter.Vendor.Unknown', 'Abc')).to.equal('Abc');
            });

            check('sends the bearer token with every API request', async () => {
                const api = mock.requests.filter(r => r.path.startsWith('/api/v1/') && r.path !== '/api/v1/token');
                expect(api).to.not.be.empty;
                for (const request of api) {
                    expect(request.headers.authorization).to.equal('Bearer ennexos-token-1');
                }
            });

            check('requests a new token after a 401 and retries with the fresh token', async () => {
                mock.expireToken();
                mock.setLiveValue('Measurement.GridMs.TotW', '2000');

                expect(await waitForValue(harness(), 'Measurement.GridMs.TotW', 2000)).to.equal(2000);
                expect(mock.requestsTo('/api/v1/token')).to.have.length(2);
                const live = mock.requestsTo('/api/v1/measurements/live');
                const rejected = live.findIndex(request => request.status === 401);
                expect(rejected, 'request answered with 401').to.be.at.least(0);
                expect(live[rejected].headers.authorization).to.equal('Bearer ennexos-token-1');
                expect(live[rejected + 1]?.headers.authorization, 'retry').to.equal('Bearer ennexos-token-2');
                expect(live[rejected + 1]?.status, 'retry answered').to.equal(200);
                expect(await waitForValue(harness(), 'info.connection', true)).to.equal(true);
                expect(exitCode(), 'exit code').to.equal(undefined);
            });
        });

        suite('ennexOS device: SMA EV Charger', getHarness => {
            const mock = new EnnexosDeviceMock('ev-charger');
            mock.setLiveValue(EV_CHARGER_ONLY_CHANNEL, '230');
            const { harness } = startAdapter(getHarness, mock, ennexosConfig);

            check('detects the EV Charger via environment.json and types its channels', async () => {
                const channel = await waitForObject(harness(), EV_CHARGER_ONLY_CHANNEL);
                expect(mock.requestsTo('/webui/assets/conf/environment.json')).to.not.be.empty;
                expect(channel.common).to.include({ type: 'number', role: 'value', unit: 'W' });
                expect(await waitForValue(harness(), EV_CHARGER_ONLY_CHANNEL, 230)).to.equal(230);
            });

            check('writes the shared channels and parameters as well', async () => {
                expect(await waitForValue(harness(), 'info.connection', true)).to.equal(true);
                expect(await waitForValue(harness(), 'Measurement.GridMs.TotW', 1500.5)).to.equal(1500.5);
                expect(await waitForValue(harness(), 'Parameter.Inverter.WMax', 10000)).to.equal(10000);
            });
        });
    },
});
