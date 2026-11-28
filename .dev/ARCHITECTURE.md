# Architecture – ioBroker.sma-local

## Overview

The adapter polls an SMA device on the local network and writes the values to ioBroker states.
There are two device generations with completely different APIs; both are wrapped in a device
class with a common base, `src/main.ts` only orchestrates.

## Source layout

| Path | Purpose |
|---|---|
| `src/main.ts` | adapter class, lifecycle (onReady, onStateChange, onUnload), polling, object creation |
| `src/SmaDevice.ts` | base class: axios client, TLS-relaxed HTTPS agent, 401 re-auth/retry interceptor |
| `src/SmaEnnexosDevice.ts` | ennexOS API (token, live measurements, parameters, environment detection) |
| `src/SmaLegacyDevice.ts` | legacy API (`/dyn/*.json`, `sid` session, object metadata, tag translations, logout) |
| `src/serializeError.ts` | readable error summary for the log (no request config, no password) |
| `src/data/index.ts` | lookup of device definitions, meta and message translations per device model |
| `src/data/*.ts` | static per-model data (`*.device.ts`, `*.meta.{de,en}.ts`, `*.messages.{de,en}.ts`) |
| `admin/jsonConfig.json` | instance configuration (tabs "Connection" and "Advanced") |

## Data flow

1. `onReady` resets `info.connection`, validates `config.host` (placeholder host → error, no
   crash), creates `SmaLegacyDevice` or `SmaEnnexosDevice` depending on `config.legacyDevice`.
2. Authentication; with `config.storeSessionToken` the token is stored in `info.session` and
   reused after a restart.
3. `setupLegacyDevice()` / `setupEnnexosDevice()` start two intervals:
   `intervalLiveData` (live measurements) and `intervalFull` (parameters / all values).
4. For each channel the object is created lazily (memoized in `dataIdPathMapping` /
   `objectStateConfig`), then the value is written with `ack: true`.
   - ennexOS: state ID = channel ID (`Measurement.GridMs.TotW`, `Parameter.Nameplate.SerNum`),
     parent channel named after `displayGroup`. Type follows `valueType`
     (`SCALAR` → number, `TEXT` → string, `ENUM` → translated text). `"NaN"` → `null`.
   - Legacy: `Parameter.<TagHier...>.<key>`, names/units from the tag translations, scaled
     with `Scale` from the object metadata.
   - Channels with several values get one state per index.
5. Request errors set `info.connection` to `false`; the next successful response sets it back.
6. `onUnload` clears all timers and logs out of legacy devices (frees the session slot).

## Authentication and retry

The response interceptor in `SmaDevice` catches 401 responses (and the legacy `{err: 401}` in
the body of an HTTP 200), re-authenticates once for all concurrently failing requests and
replays them. The replayed request must take the `Authorization` header from
`this._client.defaults.headers.common['Authorization']`, which `authenticate()` sets fresh.
On legacy devices the `sid` query parameter must not be duplicated.

## Where `src/data/*.ts` comes from

These files are **verbatim copies of the ennexOS WebUI's own webpack chunks** – not
hand-written, not fetched at runtime. The device serves its Angular WebUI at `/webui/`; the
metadata the UI uses to label channels ships inside lazy-loaded JS chunks, each of which is a
single `module.exports = JSON.parse('…')` line. Each `src/data/tripower-x.*.ts` is that literal
with `export default` in front of it, one line, trailing newline. Re-extract with the same
shape so diffs stay readable.

How to find the chunks on a live device (all read-only GETs; a browser login is only needed to
*see* the UI, the assets themselves need no auth):

1. `curl -sk --compressed https://<host>/webui/` → lists `runtime.<hash>.js`, `main.<hash>.js`.
2. `runtime.<hash>.js` contains the chunk-id → hash map (`a.u=e=>…`), so every lazy chunk URL
   is `/webui/<chunkId>.<hash>.js`.
3. Grep the downloaded chunks:
   - **channel definitions** (`*.device.ts`) – the chunk containing `"valueType":"SCALAR"` next
     to `"displayGroup"` (webpack module `63194` on the firmware checked in 2026-09; chunk file
     `3194.*.js`).
   - **META translations** (`*.meta.{de,en}.ts`) – webpack modules `./metadata/de.json` /
     `./metadata/en.json` (chunks `3462.*.js` / `1918.*.js`).
   - **UI messages** (`*.messages.{de,en}.ts`) – `./de.json` / `./en.json`
     (chunks `2854.*.js` / `9438.*.js`).

   The chunk ids and hashes change with every firmware, so resolve them via the
   `./metadata/xx.json` → id table embedded in `main.<hash>.js` rather than hardcoding them.

The record shape mirrors the WebUI's own `MetaDataService` / value formatter:
`{unit, displayGroup, translationId, valueType: ENUM|SCALAR|TEXT, displayPrecision?, displayType?}`,
where `unit` and `translationId` are keys into `META.*` of the meta files.
`/webui/assets/i18n/metadata/tagname.json` is the only plain JSON file and maps tag names →
translation ids; the adapter does not use it.

Newer firmware ships strictly more channels – a stale copy shows up at runtime as
`Device definition for <id> not found.` warnings and states created as `type: 'mixed'` without
name or unit. Refreshing the data files fixes those; it does **not** fix value-type mismatches,
because `valueType` for existing channels is stable across firmwares.

To add a device model: add its data files and wire them into `DeviceType` and the lookup tables
in `src/data/index.ts`.

## Decisions and constraints

- TLS certificates are not verified (`rejectUnauthorized: false`), the devices use self-signed
  certificates.
- The device model is detected at runtime, not configured.
- `password` is `encryptedNative`.
- All values are read-only; `onStateChange` does nothing yet.
- Errors are reported to Sentry (`@iobroker/plugin-sentry`).
