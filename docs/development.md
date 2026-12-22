# Developing Just Chat

## Build from source

On macOS, Windows, or Linux, install Node.js 22.18 or newer. On macOS, install the Xcode
Command Line Tools for the native Dock components. Run these commands from the repository
root to install dependencies and launch the app.

```sh
npm ci
npm start
```

Run `npm run package` to build for the current platform in `release/`. The macOS build uses an
ad hoc signature. Windows and Linux builds are unsigned. Set `JUST_CHAT_ARCH=x64` or
`JUST_CHAT_ARCH=arm64` to target the other Mac architecture.

## Data locations

Source runs keep data in `.local/local-data/` and exports in `.local/exports/`. To reuse another
profile, set `JUST_CHAT_PROJECT_DIR` to the directory containing its `local-data/` folder.

Installed builds use these defaults.

| Data                        | macOS and Linux                     | Windows                             |
| --------------------------- | ----------------------------------- | ----------------------------------- |
| Saved chats                 | `~/.local/share/just-chat/chats/`   | `%LOCALAPPDATA%\Just Chat\chats\`   |
| Provider sign-ins           | `~/.local/state/just-chat/browser/` | `%LOCALAPPDATA%\Just Chat\browser\` |
| Settings and setup progress | `~/.config/just-chat/app/`          | `%APPDATA%\Just Chat\app\`          |

On macOS and Linux, `XDG_DATA_HOME`, `XDG_STATE_HOME`, and `XDG_CONFIG_HOME` override the
respective base directories.

The installed Mac app saves one 256 × 256 RGBA icon in its macOS preferences so the Dock
can display it after quit. Changing the background replaces that image. Development runs
and automated checks leave the saved icon alone.

## Project layout

Shared contracts and Zod schemas live in `src/shared/`, the Electron main process in
`src/desktop/`, sandboxed preloads and injected runtimes in `src/preload/`, and the renderer in
`src/renderer/`. Build, launch, and packaging scripts live in `scripts/`. Tests and fixtures
live in `test/`.

## Refresh the landscape previews

The picker and launch screen use small previews of the landscapes. Each painting preview
comes from the animation's first frame. A transparent layer adds the same boats, plants,
and reflections to the full-size painting while motion starts or when Reduce Motion is on.

After changing a landscape or its first frame, install the WebP tool `cwebp` and run
these commands from the project root.

```sh
npm run build
npx --no-install electron design/export-landscapes.cjs
```

The exporter uses the bundled painting worker and prints a fresh directory under `.local/`.
Review the six sunrise and dusk pairs in `cards/` and the six lossless layers in
`painting/rest/`. Copy those two directories to their matching paths in `assets/stillwater/`.
Run the desktop checks to verify theme switches and motion settings.

## Refresh the app icon

On a Mac with `cwebp` and `img2webp` installed, run the following after changing the
landscapes or the logo.

```sh
npm run build
env -u ELECTRON_RUN_AS_NODE npx --no-install electron design/export-icons.cjs
```

The exporter uses the painting worker to capture short loops and the native Dock drawing
code to render the Lake icon. Review the output under `.local/`, then copy `dock/`,
`icon.png`, `icon.icns`, and `icon.ico` into `assets/`.

To check persistence, pin a packaged build to the Dock, choose another background, and
quit. The pinned tile should match the still you see with motion off. Launch it again
and check that the ripples resume with motion on. Only packaged builds include the
plug-in that displays the still after quit.

## Run the checks

- `npm run check` builds `dist/`, type-checks all project references, and runs ESLint, Prettier, and Knip.
- `npm test` runs the unit tests, including archive, storage, privacy, security, and IPC validation.
- `npm run test:desktop` runs the desktop fixtures in a hidden window with an isolated profile.
  Add `-- --show-window` to watch. Screenshots and a report go to `.local/tooling/verification/`.

### Startup and first clicks

Measure a newly packaged app's first launch separately from later launches. The operating
system and Electron can spend time starting the process before the app can draw its logo.
The launch screen goes away when the shell has its state. Decoding the full landscape
and starting the animation can finish after the controls appear.

The desktop fixtures check these transitions without relying on fixed timing thresholds.

- Select a provider and type while its private page opens. The draft stays local and Send
  stays disabled until private mode and the provider's editor are ready. Escape returns
  to the provider cards with the draft intact.
- Open History while the archive scan is pending. The empty search window can start with
  Home, but the first open triggers the scan. Closing and reopening shares that scan.
  Saving a reply leaves other rows and keyboard focus in place.
- Open History while a painting is starting. The artwork remains available as a still.
  Closing History starts the animation or resumes the existing one.

### Interactive previews

Unified Chat can show running previews in several replies at once. Each supported sandboxed
document stays in the provider guest, which is clipped to the space reserved for each preview.
The preview uses the chat theme and reports size changes. Its scripts, canvas and input stay
in the original document. Other controls and replies containing several frames use the
filtered layout.

The desktop fixtures exercise both paths across all four providers. They check that each
selection survives theme and view changes, that replacing a reply with the same or a new ID
keeps the other preview interactive, and that losing private mode closes every preview.

## Check live provider accounts

Quit Just Chat first. This command **sends test prompts to your configured accounts** in fresh
private conversations. The window stays hidden and the test transcripts go to
`.local/tooling/private-test-chats/`. The packaged app also accepts `--test-private-providers`.

```sh
npm run build
node scripts/launch.ts --test-private-providers
```

- `--provider=claude`, `--provider=chatgpt`, `--provider=mistral`, or `--provider=gemini`
  checks one provider.
- `--widget` asks the selected providers for a gesture picker and checks its selection,
  contrast and scrolling after returning to the chat.
- `--widget-pair` also asks for a second picker in the same conversation, then clicks the
  first one again and checks that the two selections are independent.
- `--provider=claude --sailfish` checks task updates, the animated logo, and the Sailfish
  result, and reports whether Claude returned an HTML file or an inline widget.
- `--provider=chatgpt --sailfish` runs the recorded Sailfish scroll regression.
  Add `--also-embedded` to request an HTML preview if the first reply uses ordinary controls.
  Use `--embedded-only` to request the preview in the first prompt or
  `--show-window --manual-scroll` to scroll by hand. To end the recording early, create an empty
  `finish` file in the recording directory printed by the app. With `--review-after-check`, the
  checked reply stays available for six minutes. Create `reveal` in the recording directory to
  show it and `finish` to close it.
- `--sailfish-matrix` runs the same prompt three times per provider, compares provider and
  unified answers, and records generation and scrolling. `--round=1`, `--round=2`, or
  `--round=3` runs one round.

## Publish a release

Push a signed `v*` tag on `main` that matches the version in `package.json`.
The [release workflow](../.github/workflows/release.yml) tests the app, builds and zips it
for Apple silicon and Intel, publishes a GitHub release, and asks
[toni-schmitt/homebrew-tap](https://github.com/toni-schmitt/homebrew-tap) to publish the cask.

The tap renders the [cask template](../packaging/just-chat.rb.tmpl), installs it on a clean
Mac, and runs the [smoke check](../packaging/just-chat.smoke) before publishing. Pre-release
tags such as `v0.2.0-rc.1` only trigger a dry run in the tap.

The release workflow needs a `TAP_TOKEN` secret. Use a fine-grained token with Actions read
and write access to the tap so it can run workflows without changing files.

## Credits

Provider icons come from the official App Store listings for
[Claude](https://apps.apple.com/us/app/claude-by-anthropic/id6473753684),
[ChatGPT](https://apps.apple.com/us/app/chatgpt/id6448311069),
[Vibe](https://apps.apple.com/us/app/vibe-by-mistral-ex-le-chat/id6740410176), and
[Gemini](https://apps.apple.com/app/google-gemini/id6477489729). Just Chat is not affiliated
with Anthropic, OpenAI, Mistral AI, or Google.

This project was completely generated by LLMs.

<a href="https://www.aihonestybadge.com"><img src="https://www.aihonestybadge.com/badges/ai-generated.svg" alt="AI Generated Badge" width="190"></a>
