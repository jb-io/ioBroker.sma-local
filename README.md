![Logo](admin/sma-local.png)
# ioBroker.sma-local

[![NPM version](https://img.shields.io/npm/v/iobroker.sma-local.svg)](https://www.npmjs.com/package/iobroker.sma-local)
[![Downloads](https://img.shields.io/npm/dm/iobroker.sma-local.svg)](https://www.npmjs.com/package/iobroker.sma-local)
![Number of Installations](https://iobroker.live/badges/sma-local-installed.svg)
![Current version in stable repository](https://iobroker.live/badges/sma-local-stable.svg)
[![License: GPL v3](https://img.shields.io/badge/License-GPLv3-blue.svg)](https://www.gnu.org/licenses/gpl-3.0)

[![NPM](https://nodei.co/npm/iobroker.sma-local.png?downloads=true)](https://nodei.co/npm/iobroker.sma-local/)

**Tests:** ![Test and Release](https://github.com/jb-io/ioBroker.sma-local/workflows/Test%20and%20Release/badge.svg)

## sma-local adapter for ioBroker

Reads SMA inverters and EV chargers directly on the local network – no SMA cloud account
(Sunny Portal) required. Live measurements and device parameters are polled regularly and
written to ioBroker states.

## Requirements

- An SMA device reachable on the local network ([SMA products](https://www.sma.de/produkte)):
  - **ennexOS** (newer web interface): Sunny Tripower X, SMA EV Charger
  - **Legacy** (classic web interface): Sunny Tripower Smart Energy
  - Compatibility unknown: Sunny Tripower, Sunny Boy, Sunny Boy Smart Energy, SMA eCharger,
    SMA EV Charger Business
- A login for the device's web interface (role/user group "User" is enough)
- Node.js >= 22
- js-controller >= 6.0.11, admin >= 7.6.20

## Configuration

### Connection tab

#### Device type

ennexOS (newer web interface) or Legacy (classic web interface). The configuration page shows
screenshots of the login page and dashboard of both generations to help with the choice.

#### Host name or IP address

Host name or IP address of the device, e.g. `192.168.1.50` or `SMA1234567890.local` – without
`http://` and without a path. The devices use self-signed certificates, which are accepted.

#### User name

ennexOS only: user name or e-mail address of the device account.

#### Password

ennexOS: password of the device account. Legacy: password of the "User" group. The password is
stored encrypted.

### Advanced tab

#### Live data interval (seconds)

How often live measurements (power, voltage, current, ...) are read. Default `30`, range 5–3600.

#### Parameter interval (seconds)

How often rarely changing parameters and device information are read. Default `300`,
range 30–86400.

#### Store session token as data object

Keeps the login token in `info.session` and reuses it after an adapter restart. Saves one login
on the device, but the token is visible in the object tree.

## States

| State | Type | Description |
|---|---|---|
| `info.connection` | boolean | Device reachable and logged in |
| `info.session` | string | Session token (only with "Store session token") |
| `Measurement.*` | mixed | ennexOS: live measurements, IDs are the device's channel IDs, e.g. `Measurement.GridMs.TotW` |
| `Parameter.*` | mixed | ennexOS: device parameters, e.g. `Parameter.Nameplate.SerNum`; Legacy: all values below `Parameter.<tag hierarchy>.<key>` |

Channel and state names, units and types come from the device's own metadata (DE/EN).
Channels with several values (e.g. per DC input) get one state per index (`….0`, `….1`).
All values are read-only.

## Sentry error reporting

**This adapter uses Sentry libraries to automatically report exceptions and code errors to the developers.** For more details and for information how to disable the error reporting see [Sentry-Plugin Documentation](https://github.com/ioBroker/plugin-sentry#plugin-sentry)! Sentry reporting is used starting with js-controller 3.0.

### What is Sentry and what is reported to the servers of that company?

Sentry.io is a service for developers to get an overview about errors from their applications. And exactly this is implemented in this adapter.

When the adapter crashes or another Code error happens, this error message that also appears in the ioBroker log is submitted to our Sentry server. When you allowed iobroker GmbH to collect diagnostic data then also your installation ID (this is just a unique ID **without** any additional infos about you, email, name or such) is included. This allows Sentry to group errors and show how many unique users are affected by such an error. All of this helps me to provide error free adapters that basically never crash.

## Changelog
<!--
    Placeholder for the next version (at the beginning of the line):
    ### **WORK IN PROGRESS**
-->
### **WORK IN PROGRESS**
* [ENH] Write changed ennexOS parameters (ack=false) to the device
* [FIX] ennexOS ENUM parameters are now selectable and translated (common.states)
### 0.4.0 (2026-11-28)
* [TASK] Harmonize project structure, tooling and tests
* [TASK] Require js-controller >= 6.0.11 and admin >= 7.6.20
* [TASK] Test on Node.js 22.x, 24.x and 26.x, publish to npm via trusted publishing and update the Dependabot configuration
* [FIX] Log request errors readably: a legacy device reporting an expired session as `{err: 401}` in the body of an HTTP 200 was rejected as a plain object, which ended up in the log as `[object Object]`. Errors are now summarized as message, code, status, request and response body - and the full request configuration, which carried the device password in plain text, is no longer dumped
* [FIX] Re-authenticate and replay the request when a legacy device reports the expired session in the response body: that rejection carried no request configuration, so the retry interceptor silently skipped it and every poll kept failing until the next restart
* [ENH] Report crashes and code errors to Sentry (`@iobroker/plugin-sentry`), as recommended by the ioBroker adapter defaults; see the "Sentry error reporting" section in the README for what is transmitted and how to switch it off
* [ENH] Rework the instance configuration: the settings are now split into a "Connection" tab (device type, host, login) and an "Advanced" tab (polling intervals, session token), and follow the order in which they are needed - pick the device type first, then enter host and credentials
* [ENH] Show screenshots of both device generations next to the device type selection - login page and dashboard, click to enlarge - so it is obvious which type to pick: ennexOS asks for user name and password and shows a dashboard of tiles, legacy devices ask for a user group and a password and show the classic navigation bar
* [ENH] Better labels and help texts for every setting, a placeholder and a validation hint for the host name (no `http://`, no path), and sensible limits for the two polling intervals; all texts are translated into the 11 adapter languages
* [ENH] Refresh the Sunny Tripower X channel definitions and DE/EN translations from a current ennexOS firmware (3329 -> 3977 channels), so newer parameters and measurements (off-grid/backup operation, grid connection point, battery and charging channels) are no longer reported as `Device definition ... not found` and get a proper name, unit and type
* [FIX] Write values with the type the channel declares: SCALAR channels are converted to numbers on the live data path too (previously written as raw strings), and TEXT channels such as serial numbers and hardware revisions stay strings instead of being parsed into numbers. This removes the `State value to set for ... has to be type ...` messages
* [FIX] Treat the `"NaN"` a device reports for a channel it currently has no value for as an empty state instead of writing it to a numeric state
* [FIX] Re-authenticate and retry per request instead of once per client: when the token expired, only the first of the concurrently running polls was retried, the others failed with a logged `401` until the next poll. Concurrent requests now share a single re-authentication and are all replayed
* [TASK] Fix the findings of the ioBroker adapter checker: require js-controller >= 5.0.19, shrink the adapter logo to 512x512, update `@iobroker/adapter-core` to 3.4.x, add device related keywords (plus `ioBroker` in `package.json` only, as `common.keywords` must not repeat it), encrypt the configured password (`encryptedNative`) and drop the deprecated `common.main` from `io-package.json`
* [TASK] Remove `src/script.ts`, a fully commented-out prototype scratchpad from the initial commit that was never imported and still carried a device password in plain text

### 0.3.0 (2026-09-05)
* [TASK] Require Node.js >= 22 and run the CI tests on Node 22.x and 24.x
* [TASK] Migrate ESLint to the flat `eslint.config.js` format so `npm run lint` works again with ESLint 9
* [FIX] Don't crash on startup when the configured host is not a valid host name (e.g. the unchanged `SMA[serial number].local` default); log a configuration error instead
* [FIX] Report authentication and device setup failures as adapter errors instead of terminating the instance with an unhandled promise rejection

### 0.2.0 (2026-09-05)
* [FIX] Re-apply Authorization header when retrying requests after re-authentication
* [ENH] Detect Ennexos device environment (TripowerX/EV-Charger) instead of hardcoding TripowerX
* [FIX] Resolve the cache-busted filename of the legacy device's tag translation file (e.g. `data/l10n/de-DE.<hash>.json`) instead of the plain, non-existent `data/l10n/de-DE.json`, which some firmware versions reject with HTTP 400; also don't crash the adapter if translations still can't be fetched, falling back to raw tag ids instead
* [FIX] Fix duplicate `sid` query parameter on legacy devices when retrying a request after re-authentication, which caused the retried request to fail with HTTP 400
* [ENH] Log out of legacy devices (`POST /dyn/logout.json`) when the adapter unloads, freeing the session slot on the device
* [FIX] Await the creation of the `info.session` object before writing the session token, avoiding the "State ... has no existing object" warning
* [FIX] Don't crash the adapter when logging a request error whose object contains circular references (`JSON.stringify` threw `Converting circular structure to JSON`), falling back to the error message instead

### 0.1.0 (2024-10-09)
* [TASK] initial release

## License

[Licensed under GPLv3](LICENSE) Copyright (c) 2024-2026 jb-io
