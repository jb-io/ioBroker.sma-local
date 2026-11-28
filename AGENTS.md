# AGENTS.md

Guidance for coding agents and developers working on `ioBroker.sma-local`.
`CLAUDE.md` is local only (git-ignored) and contains just `@AGENTS.md`.

## 1. What this is

An ioBroker adapter (Node/TypeScript) that polls SMA solar inverters and EV chargers
**locally** (no SMA cloud) and maps the values onto ioBroker states. Two device generations
are supported, selected via `config.legacyDevice`:

- **ennexOS** (`SmaEnnexosDevice`, e.g. Sunny Tripower X, SMA EV Charger) – bearer token via
  `/api/v1/token`, live data via `/api/v1/measurements/live`, parameters via
  `/api/v1/parameters/...`. The model (`TripowerX` / `EvCharger`) is detected at runtime via
  `/webui/assets/conf/environment.json` – never hardcode it.
- **Legacy** (`SmaLegacyDevice`, e.g. Sunny Tripower Smart Energy) – `/dyn/login.json`,
  `/dyn/getAllOnlValues.json`, `/dyn/getValues.json`, session via `sid` query parameter,
  metadata from `/data/ObjectMetadata_Istl.json`.

## 2. Commands

```bash
npm ci                     # install (legacy-peer-deps=false via .npmrc)
npm run build              # compile src/ to build/ (build-adapter ts)
npm run check              # tsc --noEmit
npm run lint               # eslint (0 errors required, warnings allowed)
npm test                   # unit/wiring tests + package tests
npx mocha --config test/mocharc.custom.json --grep "<test name>"                 # filter by test name
npx mocha --require test/mocha.setup.js --require ts-node/register test/<file>.test.ts   # single file
npm run build && npm run test:integration                          # integration test (harness)
```

## 3. Tests

- All tests live in `test/` (`test/**/*.test.ts`), the structure mirrors `src/`. The glob is
  defined only in `test/mocharc.custom.json` (`sh` has no `globstar`, a `**` glob in an npm
  script silently matches one level only). mocha merges positional files with that `spec`, so
  `--config test/mocharc.custom.json <file>` still runs everything – use `--grep` or bypass the
  config as shown under Commands.
- chai 4 + chai-as-promised 7 + sinon-chai 3, set up in `test/mocha.setup.js`.
- Wiring test for `main.ts`: `utils.unit.createMocks()` / `createAsserts()` + `proxyquire`
  (`tests.unit` is deprecated).
- Mock quirks: `terminate()` throws; `*Async` stubs are separate stubs;
  `setTimeout`/`clearTimeout`/`delay`/`delObjectAsync` must be added manually.
- No real network requests: HTTP clients are stubbed with `sinon`/`proxyquire`, the
  integration test uses a local `node:http` mock under `test/integration/`.
- Shared helpers in `test/helpers/`, fixtures in `test/fixtures/`.
- Repo specifics:
  - `test/helpers/mockAdapter.ts` – mock adapter + proxyquire loader, timers are recorded and
    run explicitly (`runTimers`). `test/helpers/fakeTransport.ts` replaces
    `_client.defaults.adapter`, so the axios interceptors (401 retry) run for real.
  - Integration test: HTTPS mocks for both generations (`test/integration/mock-legacy.js`,
    `mock-ennexos.js`, `https-server.js`) with a self-signed certificate in
    `test/fixtures/tls/` (valid until 2126). `password` is `encryptedNative`; the test encrypts
    it with `system.config.native.secret`.
  - Tests blocked by known bugs are `it.skip` with a comment (see `.dev/DEVELOPMENT.md`).

## 4. Dev environment

`@iobroker/dev-server` (not a devDependency, run via `npx --yes @iobroker/dev-server <cmd>`),
state under `.dev-server/default/` (git-ignored, holds real test data – do not delete casually).

- `npx @iobroker/dev-server watch` – build, install and run with hot reload and debugger
  (`ws://127.0.0.1:9229`); admin on `http://localhost:8081`.
- `npx @iobroker/dev-server update` – updates js-controller/admin to the versions pinned in
  `.dev-server/default/package.json` (matched to the live system: js-controller 7.1.2,
  admin 7.8.29 – bump deliberately, not via `latest`).
- All internal ports derive from `adminPort` in `.dev-server/default/package.json`. When
  changing it, also update `objects.port` / `states.port` in
  `.dev-server/default/iobroker-data/iobroker.json` and `native.port` of
  `system.adapter.admin.0` in `iobroker-data/objects.jsonl`, otherwise js-controller hangs.
- Node 22 (`.nvmrc`).

## 5. Architecture

- `src/main.ts` – generation-agnostic glue: picks the device class, authenticates (optionally
  reusing `info.session`), then `setupLegacyDevice()` / `setupEnnexosDevice()` start the
  polling intervals (`intervalLiveData`, `intervalFull`), create channels/states lazily and
  write values. All timers live in `adapterIntervals` / `adapterTimeouts` and are cleared in
  `onUnload`.
- `src/SmaDevice.ts` – shared base: axios client, TLS-relaxed HTTPS agent, interceptor that
  re-authenticates and replays on 401. The retried request must read the fresh
  `Authorization` header from `this._client.defaults.headers.common`.
- `src/data/*.ts` – static channel definitions and DE/EN translations per device model,
  accessed only via `src/data/index.ts`. Verbatim copies of the ennexOS WebUI chunks.
- Admin UI: JSON config in `admin/jsonConfig.json` (tabs "Connection", "Advanced").

Details, including how to re-extract `src/data/*.ts`: `.dev/ARCHITECTURE.md`.

## 6. Changelog and release

- New entries only below `### **WORK IN PROGRESS**` in `README.md`, tags `[FIX]`, `[ENH]`,
  `[TASK]`, one bullet per change. Do not rewrite existing entries (they must match
  `io-package.json` → `common.news`).
- Pushing a `v*` tag runs the `deploy` job: publish to npm via trusted publishing (OIDC, no
  `NPM_TOKEN`) and create a GitHub release. The package must list this repository and
  `test-and-release.yml` as trusted publisher on npmjs.com. The Sentry options in the deploy job are prepared but commented out.
- `npm run release` (release-script with plugins `iobroker`, `license`, `manual-review`) sets
  the version, `news` and builds before committing. Check the machine translations in
  `common.news` during the manual review step.
- Repo specifics:
  - Always dry-run first: `npm run release -- minor --dry --all`, then
    `npm run release -- minor --all -y`. `--all` is needed because `build/` is versioned.
  - `-y` does not answer the `manual-review` prompt. In a non-TTY shell the run aborts after
    rewriting `package.json` / `io-package.json` / `README.md` and building, but before
    commit, tag and push. Review the diff, then finish by hand: commit
    `chore: release vX.Y.Z`, `git tag -a vX.Y.Z -m vX.Y.Z`, push branch and tag.
  - The translations regularly mangle the tags (`[DEH]`, `[FRH]`, `[PT-BR]`, `[CORREÇÃO]`) –
    grep the `news` block and fix them.
  - The `license` plugin fails on an outdated copyright year in `LICENSE` or `README.md`.

## 7. Toolchain pitfalls

- `legacy-peer-deps` must be `false` (`.npmrc`), otherwise peer deps of
  `@iobroker/eslint-config` / `@iobroker/adapter-core` are missing from the lock file.
- Stay on chai 4 / chai-as-promised 7 / sinon-chai 3 (newer versions are ESM-only).
- ESLint stays on 9 (required by `@iobroker/eslint-config`); Prettier is configured but not
  enforced by lint yet. Rules with findings in existing code are set to `warn` in
  `eslint.config.mjs`.
- The integration test runs against `build/` – always build first.
- `build/` is versioned; the release script rebuilds it before committing.
- `axios` and `lodash` are imported in `src/` but only listed as devDependencies (they come in
  transitively via js-controller) – to be moved to `dependencies` in a later round.

## 8. CI troubleshooting

See `../CI-TROUBLESHOOTING.md`. Recurring root cause: `~/.npmrc` sets
`legacy-peer-deps=true`, so local installs differ from CI. Verify with
`npm ci --legacy-peer-deps=false` and
`NPM_CONFIG_LEGACY_PEER_DEPS=false npm run test:integration`.

## 9. Commits

- English commit messages with a `[FIX]` / `[ENH]` / `[TASK]` prefix.
- No AI attribution (no `Co-Authored-By` trailer, no "Generated with" lines).
