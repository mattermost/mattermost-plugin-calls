# AGENTS.md

Mattermost Calls plugin: SIP, voice/video calling, and screen sharing, powered by LiveKit.

## Layout

- `server/` — Go plugin server (API, websocket, cluster, db migrations)
- `webapp/` — React plugin UI loaded by the Mattermost webapp
- `standalone/` — self-contained app for the Desktop call widget and the recorder
- `e2e/` — End-to-end Playwright tests
- `lt/` — load-testing tool
- `dev/` — Docker setup for a local LiveKit (dev only)
- `deploy/compose/` — Docker Compose setup for running LiveKit on a real server

## Architecture

Call media never flows through the plugin. The server issues LiveKit tokens and drives the LiveKit server through its admin API (`server/livekit_admin.go`); clients connect to LiveKit directly using `livekit-client` (`webapp/src/clients/call/`). A change to call media usually belongs in the client or in LiveKit config, not in the plugin server.

### Camera device rule

The client never moves the camera to a camera the user didn't pick, and never switches cameras on its own to recover. Another camera can point at something private, and the call may be recorded. When the camera fails, disappears or is moved, turn it off and tell the user why through `CAMERA_ERROR`:

- `CameraError.Disconnected`: the camera was unplugged, or a switch failed or landed on another camera.
- `CameraError.SwitchedBySystem`: LiveKit moved the camera to another one while the user's camera was still plugged in. The banner says the camera was turned off to protect their privacy.
- `CameraError.SavedCameraNotConnected`: the user turned the camera on, but their previously selected camera isn't connected. No other camera is turned on in its place; the banner asks them to choose one. Only with no saved camera at all does turn-on use the first camera.

Never fall back to another camera, not even one that was live a moment earlier. The user turns the camera back on themselves.

LiveKit switches cameras by itself in two places: `Room.selectDefaultDevices` follows the OS default on `devicechange`, and `LocalParticipant.handleTrackEnded` recaptures with the track's existing constraints. `CallClient.keepChosenCamera` catches both through `RoomEvent.ActiveDeviceChanged` and turns the camera off at once. Keep that guard in place when changing camera code, and test any new path that could land on a different camera.

While the browser hides device IDs (before camera permission), the browser can open a different camera from the one asked for. `CallClient.publishConfirmedCamera` captures without publishing, checks which camera opened, and publishes only the saved camera. Never publish a capture before you know which camera it is.

Recording and transcription run as separate job containers launched by `server/job_service.go`. The recorder joins a call by loading the standalone recording page in a headless browser, which is why that page authenticates from a URL token rather than a session.

## Commands

Run from the repo root:

- `make check-style` — golangci-lint, eslint, tsc, i18n and go.mod consistency checks
- `make test` — Go and Jest unit tests
- `make dist` — build the plugin bundle
- `make deploy` — build and install to a running server (see `README.md` for env setup). For Cloud instances the multi-arch bundle is usually too large to upload; use `make dist-[platform_name_goes_here]` for a single-platform slim bundle and upload it manually.
- `make test-e2e` — Playwright tests

## Testing

`make test` runs everything — the full Go suite under `-race` plus all of Jest — which is too slow for an edit-and-check loop. Narrow it while iterating, then run `make test` once before handing back:

- Go: `go test -run TestName ./server/...` (run `make apply` first on a fresh checkout)
- Jest: `npm run test -- -t "test name"` from inside `webapp/`

While editing, avoid running the full checks after every change. Run the narrow tests for the files you touched with `npm run test -- <path>` from inside `webapp/`, then `npm run lint` and `npm run check-types` once per batch of edits. Run `make check-style` and `make test` once before handing back or pushing. Leave the full CI run to the push.

Go tests sit beside the code as `*_test.go`; Jest tests as `*.test.ts(x)`, one per source file and named after it. A Redux slice in `webapp/src/state/<slice>/` therefore gets `reducer.test.ts`, `selectors.test.ts` and, where its actions hold logic, `actions.test.ts`, as in `state/connection_quality/`.

In Jest tests, write `test(...)` and `test.each(...)`, not `it(...)`.

## Local environment

Calls needs a LiveKit server. The `Makefile` has several targets because the right one depends on how clients reach your Mattermost:

- `make livekit-docker-start` — plaintext `ws://`, for local dev on `http://localhost`
- `make livekit-tls-docker-start` — adds a Caddy TLS proxy for `wss://`, needed when other machines on the LAN connect over HTTPS. Requires `LIVEKIT_TLS_CERT` and `LIVEKIT_TLS_KEY`
- `make livekit-sip-docker-start` — adds Redis and the SIP bridge for outbound SIP
- `make livekit-sip-sink-docker-start` — the SIP stack plus a bundled Asterisk auto-answer sink for media testing

Stop them with `livekit-docker-stop`, `livekit-tls-docker-stop` or, for both SIP targets, `livekit-sip-docker-stop`. Their config lives in `dev/` and uses the public dev credentials (API key `devkey`, secret in `dev/livekit.yaml`), which each start target prints. `deploy/compose/` is the setup for real servers; never copy dev config there.

## Toolchain

Go and Node versions are pinned in `.go-version` and `.nvmrc`; read them rather than assuming a version. `goenv install` and `nvm use` in the repo root pick up the right ones.

Bumping Go means updating `.go-version` and the `go` directive in all four modules (`go.mod`, `build/go.mod`, `lt/go.mod`, `server/public/go.mod`) together, plus the `FIPS_IMAGE` tag in `build/fips.mk`. Check that the image exists first, using the tag-listing recipe in `build/fips.mk`: `cgr.dev/mattermost.com/go-openssl-fips` lags behind upstream Go, and the FIPS build fails instead of falling back when the image's Go is older than `go.mod`. Set the new tag without a digest, let the `build-fips` CI job pull it, then pin the digest CI resolves. A newer Go can also need a newer golangci-lint, which is pinned twice in `.github/workflows/ci.yml`.

## Conventions

- Every new Go and TypeScript source file starts with the license header:

  ```
  // Copyright (c) 2020-present Mattermost, Inc. All Rights Reserved.
  // See LICENSE.txt for license information.
  ```

  Generated files such as `server/mocks/**` are exempt, as are non-source files like SCSS, JSON and YAML.
- Run `make apply` before the first build, lint or test command in a session, and again after editing `plugin.json`. It generates the gitignored `server/manifest.go` and `webapp/src/manifest.ts` from `plugin.json`; without them a direct `go build` or npm script fails on an unresolved `manifest` symbol. The `check-style`, `test`, `dist` and `watch` targets already run it.
- Regenerate derived files after the change that invalidates them: user-facing strings need `make i18n-extract`, a changed interface in `server/interfaces` needs `make server-mocks`, and a new db migration needs `make migrations-extract`. See Boundaries.
- Style new webapp and standalone components with SCSS files imported into the component, not `styled-components`. See `.cursor/rules/webapp-frontend.mdc`.
- System Console labels and section titles use sentence case, and say "direct messages" and "group messages" in full, never "DM" or "GM". Before adding or renaming a setting in `plugin.json` or `webapp/src/components/admin_console_settings/`, read `.cursor/rules/admin-settings.mdc`.
- Prefer self-explanatory code over comments; comment only where intent isn't obvious from the code.
- Use the `npm run` script defined in the package's `package.json` when one exists; fall back to `npx` only when there is no script for the tool.

## Licensed features

Several features are gated behind a licence. `server/enterprise/license.go` exposes the checks — `RecordingsAllowed`, `TranscriptionsAllowed`, `HostControlsAllowed`, `GroupCallsAllowed` — backed by the SKU helpers in `server/license/license.go`. When adding to a gated area, keep the check in place and mirror it on the client so the UI doesn't offer something the server will refuse. A server with `EnableDeveloper` and `EnableTesting` set passes these checks without any licence, so a feature working on your dev server doesn't mean it is ungated.

## Boundaries

Never hand-edit generated files; run the command that produces them instead:

| File | Regenerate with |
| --- | --- |
| `server/manifest.go`, `webapp/src/manifest.ts` | `make apply` |
| `server/mocks/**` | `make server-mocks` |
| `server/db/migrations/migrations.list` | `make migrations-extract` |
| `i18n/en.json` | `make i18n-extract` |

Translation files other than `en.json` come from translation sync and are never edited here, by hand or otherwise.

Ask before adding a Go or npm dependency, making a cross-cutting refactor, or changing anything under `server/db/migrations` that has already shipped.

## Git

Leave changes uncommitted in the working tree for the engineer to review. Do not run `git commit` or `git push` unless explicitly asked to. Read-only commands such as `git status`, `git diff`, `git log`, etc. are fine.
