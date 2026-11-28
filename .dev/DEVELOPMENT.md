# Development notes – ioBroker.sma-local

Commands, tests, dev-server and release: see `../AGENTS.md`.

## Open tasks / known issues

Found while writing the tests (2026-11). `src/` was not changed in that round; the affected
tests are marked `it.skip` with a reference to the bug.

- **Legacy:** a live value for a key without object metadata throws a `TypeError`
  (`objectMetadata.Scale`) in the poll.
- The session token is written to the info log in plain text (`Authenticated with token: …`).
- `axios` / `lodash` are imported in `src/` but only listed as devDependencies.
- Lint warnings in existing code (rules set to `warn` in `eslint.config.mjs`).
- Formatting with Prettier (`npm run format`) as a separate commit.
