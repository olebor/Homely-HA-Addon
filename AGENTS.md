# AGENTS.md

A Home Assistant add-on that reads alarm and sensor states from the Homely cloud and publishes them to MQTT, using Home Assistant's MQTT discovery. It is **read-only**: Homely's API can't arm the alarm or control devices.

This repo is public, and people rely on the add-on for a home alarm. Showing an outdated "disarmed" is worse than showing "unavailable".

## Layout

- `homely-mqtt-addon/`: the add-on. `config.yaml` (options and version), `translations/en.yaml` (names and descriptions of the options), `Dockerfile`, `run.sh` (turns options into environment variables), `CHANGELOG.md`, `DOCS.md` (the user documentation, shown on the add-on's Documentation tab).
- `README.md`: the landing page on GitHub. Keep details in `DOCS.md` and link to it.
- `homely-mqtt-addon/rootfs/app/`: the TypeScript app, called "the app" below. Run all npm commands here.
  - `index.ts`: startup, reconnects and shutdown
  - `refresh.ts`: handles one poll, from response to published states
  - `homely/`: login, REST, websocket and the polling schedule
  - `entities/`: discovery payloads, state publishing, alarm panel
  - `sensors/`: one file per supported state, listed in `sensors/index.ts`
  - `utils/api-changes.ts`: warns when Homely sends something unknown
  - `documentation/api-docs.md`: Homely's API docs from 2023, possibly outdated

Left over from the upstream project and not used by the add-on: in the app, `Dockerfile`, `package-install.sh`, `workflows/` and the `*:docker` npm scripts; and `homely-mqtt-addon/build.sh`.

CI (`.github/workflows/ci.yml`) runs the build and tests on Node 24 and 26, and builds the add-on image for `amd64` and `aarch64`. Still run the checks yourself before committing: CI doesn't run ESLint or Prettier, and Home Assistant builds from `main` whatever CI says.

## Commands

Use **Node 24**, which the add-on image ships. The build and tests also work on Node 26. The tests need at least 24.5.

`npm ci` downloads a ready-made `sqlite3` that needs glibc 2.38 (Debian 13, Ubuntu 24.04) or musl. On older systems, such as the `node:24` image, `require('sqlite3')` fails with "GLIBC_2.38 not found". Build it there with `npm_config_build_from_source=true npm ci`. Use npm 11: npm 12 blocks the install script of `sqlite3`.

```sh
cd homely-mqtt-addon/rootfs/app
npm ci
npm run build                 # also the type check, but not for test/
npm test                      # type check and Vitest; needs no broker, account or database file
npx vitest run test/alarm.test.ts   # one file, without the type check
npx eslint --ext .ts .
npx prettier --check '**/*.ts'
```

ESLint already reports 11 errors and Prettier one file (`global.d.ts`). Don't add to them.

Running the app itself logs in to a real Homely account, so only do it when the maintainer asks. The tests cover most changes without it. The maintainer sets `HOMELY_USER` and `HOMELY_PASSWORD` as environment variables in their own shell. To log MQTT messages instead of sending them (the output contains private data):

```sh
NODE_CONFIG='{"mqtt":{"enabled":false}}' npm start
```

## How data flows

1. About every hour (5 minutes while the websocket is down), and each time the websocket or broker connects, the app polls each location. Homely limits these calls, so don't add more: request them through `homely/poller.ts`, and keep the jitter that stops installations from calling in step. The poll creates entities and publishes all states.
2. Between polls, websocket events update single states.
3. SQLite is only a cache of entities, and is reset on every start (`database.reset` in `config/local.yml`). Keep it that way: the reset is what announces entities again after an update.

`config/local.yml` is the configuration that ships in the image, not a personal override.

## Rules that are easy to break

**Secrets.** Never put real passwords, tokens, ids or API responses anywhere in this repo, including git-ignored files such as `.env`, tests and docs. Use made-up data, as in `exampleHome()`.

**Configuration.** Updates must work with the options users have already saved. Don't rename or remove an option in `config.yaml`, change its meaning, type or default, or add a required one without a working default. Defaults in `config/local.yml` also ship to everyone. If there is a good reason to break this, ask the maintainer first, and explain in `CHANGELOG.md` what users must do. When an option is added or its behaviour changes, update `translations/en.yaml` and the option table in `DOCS.md`.

**Entity identity.** Don't change topics, unique ids or sensor `name` / `deviceSuffix` values. Users would lose history and automations. Some look like mistakes but are deliberate, such as alarm panel states being under `homeassistant/`.

**Alarm state.**
- An unknown state makes the panel unavailable. Never guess, and never keep the old state.
- The panel is also unavailable until the first alarm state arrives, and when the bridge stops.
- Failed polls alone don't make it unavailable: Homely's home endpoint can be down for weeks while the websocket works. It turns unavailable 15 minutes after the state could last be trusted, after 2 hours without any event or poll while the websocket is connected, or after 24 hours with only other events.
- Handle the alarm state before devices, so a broken device can't block it.

**Order and outages.**
- A poll must not overwrite a newer websocket state: see `markLive` and `isOutdated`.
- Publish states with `publish()`. It drops messages while the broker is away, so old states aren't sent later.
- Measure durations with `monotonicNow()`, not `Date.now()`. The system clock can jump.

**Homely's data is untrusted.** Fields can be missing or change type at any time, whatever the types in `models/` say. One bad device or event must not stop the others or the process.

**Privacy.** Users paste logs into public issues.
- Log errors through `errorSummary()`. Raw errors can contain tokens.
- Put names from the API through `safeName()`, and report surprises with `reportApiChange()`, without values.
- Don't log user names, ids, lock event text or whole messages at `info` or above.

## Adding a sensor

1. Add a file in the matching `sensors/` folder, using a neighbour as the template, and list it in that folder's `index.ts`. A new folder also goes in `sensors/index.ts`.
2. Remove the state from `KNOWN_UNMAPPED` in `utils/api-changes.ts` if it is there.
3. Add it to `exampleHome()` in `test/helpers.ts`, and to the expected entities in `test/bridge.test.ts`.
4. Add it to the entity table in `DOCS.md`.

`publish()` turns booleans into `ON` / `OFF`. Check what `ON` means for the device class, and set `inverted` if Homely's `true` is Home Assistant's off, as for locks and their doors. Set `unknownWithoutValue` on new lock sensors, so that they don't keep an old state when Homely stops sending one: `lockStatesWithoutValue` in `entities/discover.ts` handles values that are missing from a poll, and only knows locks. The older sensors keep the last state, and changing that is up to the maintainer.

## Tests

Tests use Vitest with `node:assert/strict`, in-memory SQLite and a mock MQTT client. Each file runs in its own process, after `test/setup.ts`. Use `recordMqtt()`, `recordLog()` and `exampleHome()` from `test/helpers.ts`, and check what is published or logged rather than internals. Every bug fix gets a regression test.

For REST and the websocket, use the fake Homely in `test/fake-homely.ts`, a real server on the local machine, instead of mocking the libraries. The app's requests go to it in every test. The key in `test/tls/` was made for it. It needs `ws` itself, but only `http.test.ts` and `websocket.test.ts` depend on the app using `node-fetch` and `ws`. `broker.test.ts` runs the real MQTT client against a small fake broker.

## Dependencies

`.npmrc` blocks package versions younger than 14 days, but only npm 11.10 or newer enforces it. Commit `package-lock.json`.

`@types/node` also ends up in the image, through `sequelize`. Keep it at the Node version the image ships.

No code imports `js-yaml`: `config` loads it to read `config/local.yml`. `config` prefers the `yaml` package if that is installed, so don't add it.

## Releases

Home Assistant builds the add-on from `main`, so whatever is on `main` reaches new installs and rebuilds at once. Existing users are only offered an update when `version` changes. Every merge to `main` that changes what goes into the image is therefore a release:

- Work on a branch and merge through a pull request. `main` requires one, with CI passing.
- A pull request that changes `homely-mqtt-addon/` (other than Markdown, `test/` and `vitest.config.mts`) must raise `version` in `homely-mqtt-addon/config.yaml` and add a `## <version>` heading to `CHANGELOG.md`. The `release-check` job enforces both. To ship several changes together, collect them on a branch and open one pull request.
- Describe the changes for users in `CHANGELOG.md`, including any automations they need to update. The version in `package.json` isn't used.
- When the merge lands, `.github/workflows/release.yml` tags `v<version>` and creates a GitHub Release from that changelog section.

There is one channel: no maintenance branches, because Home Assistant only offers what is on `main`. Fixes for an older version go out as a new version.

Commits follow the conventional style: `fix:`, `feat:`, `docs:`, `build:`, `ci:`.
