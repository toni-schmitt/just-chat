# Just Chat

A desktop app for Claude, ChatGPT, Mistral Vibe, and Gemini. Sign in on each provider’s official
website, chat through one shared interface that only sends in the provider’s own private mode,
and keep a searchable archive of your conversations on your computer.

- **One interface for four providers.** Pick a provider on the home screen and chat in the same
  composer, with the provider’s model and effort settings next to it.
- **Private by default.** The composer unlocks only once Just Chat sees the provider’s Incognito
  or Temporary mode, so your chats don’t show up in your account’s chat history there.
- **Your archive, on your disk.** Every conversation is saved locally, searchable, and exportable
  to Markdown. You can continue an archived chat in a new private session.
- **No API keys.** Just Chat uses your existing accounts on the providers’ websites, in separate
  browser sessions per provider.

## Requirements

- macOS 13 or later, on Apple silicon or Intel. Windows and Linux builds can be made from source.
- An account with at least one of Claude, ChatGPT, Mistral Vibe, or Gemini.

## Install with Homebrew

```sh
brew install --cask toni-schmitt/tap/just-chat
```

This puts Just Chat in `/Applications`; open it like any other app. `brew upgrade` quits a
running Just Chat before replacing it. Your saved chats stay on disk.

Just Chat is ad-hoc signed rather than notarized by Apple, so the cask removes macOS’s
quarantine flag after installing. Otherwise macOS would refuse to open Just Chat until it is
approved in System Settings, and again after every upgrade.

To install a release by hand instead, download the zip for your Mac from
[Releases](https://github.com/toni-schmitt/just-chat/releases), move `Just Chat.app` to
`/Applications`, and clear the quarantine flag yourself:

```sh
xattr -drs com.apple.quarantine "/Applications/Just Chat.app"
```

## Getting started

On first launch, sign in to the providers you want to use on their official sites, then confirm
each account. If confirmation asks for it, open the provider’s profile menu so Just Chat can
recognize its account or sign-out control. Once one account is connected, you can continue to
chats. Setup remembers your progress if you quit partway through.

## Using Just Chat

Choose a provider on the home screen. The composer unlocks once Just Chat recognizes the
provider’s Incognito or Temporary mode. Enter sends your message and Shift+Enter adds a line.
The Just Chat logo and a timer show above the composer while you wait for a reply. If private
mode can’t be verified, **Open provider setup** lets you sign in or turn it on in the same
session.

Replies keep supported headings, lists, links, code, tables, and math, and supported
interactive results run inside the reply. **Show controls** opens a result’s original controls
in the provider’s private session, and **View original answer** shows any answer as the
provider rendered it. Use **Unified** and **Original** in the toolbar to switch between the
shared interface and the provider’s own webpage. Your draft and scroll position stay where they
were.

Open **History** (⌘K on Mac, Ctrl+K on Windows or Linux) to search and read saved
conversations. The transcript actions menu renames, exports, or deletes the local copy.
**Return to chat** takes you back to your open session, and **Continue in new chat** starts a
fresh private chat: select **Add saved messages to draft**, add your next message, and send.
This sends the saved text to the provider again. Attachments and widget state aren’t part of
the archive, and an archived widget can’t be restarted.

Use **Settings → Accounts** to sign in or out. Signing out clears that provider’s browser
session and keeps your archived conversations. Choose **Light**, **Dark**, or **Use system
setting** under **Settings → Appearance**.

## Privacy and storage

Your messages go directly to the provider you choose. Just Chat has no server of its own and
uses no analytics or cloud sync. Each provider applies its own retention policy to private
chats.

Transcripts are stored as unencrypted JSON files. **History → Open saved chats folder** opens
the active archive. The installed app keeps its data in these folders:

| Data                        | macOS and Linux                     | Windows                             |
| --------------------------- | ----------------------------------- | ----------------------------------- |
| Saved chats                 | `~/.local/share/just-chat/chats/`   | `%LOCALAPPDATA%\Just Chat\chats\`   |
| Provider sign-ins           | `~/.local/state/just-chat/browser/` | `%LOCALAPPDATA%\Just Chat\browser\` |
| Settings and setup progress | `~/.config/just-chat/app/`          | `%APPDATA%\Just Chat\app\`          |

`XDG_DATA_HOME`, `XDG_STATE_HOME`, and `XDG_CONFIG_HOME` move these folders on macOS and
Linux. `brew uninstall --zap just-chat` removes all of them, including your saved chats.

Provider website changes can break private-mode detection, sending, or answer capture until
Just Chat is updated.

## Build from source

Install Node.js 22.18 or newer, then run from the repository root:

```sh
npm ci
npm start          # build and run from source
npm run package    # build the app for this platform in release/
```

On macOS, `npm run package` signs the app ad hoc; builds for other platforms are unsigned. Set
`JUST_CHAT_ARCH=x64` or `JUST_CHAT_ARCH=arm64` to build for the other Mac architecture. Source
runs keep their data in `.local/local-data/` and exports in `.local/exports/`. Set
`JUST_CHAT_PROJECT_DIR` to another directory containing `local-data/` to reuse it.

## Development

| Command                | Result                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run check`        | Build `dist/`, type-check all project references, lint with ESLint, check Prettier formatting, and find unused code with Knip.                                        |
| `npm test`             | Run archive, storage, privacy, security invariant, and IPC validation tests.                                                                                          |
| `npm run test:desktop` | Run the desktop fixtures in a hidden window with an isolated profile. Add `-- --show-window` to watch. Screenshots and a report go to `.local/tooling/verification/`. |

Shared contracts and Zod schemas live in `src/shared/`, the Electron main process in
`src/desktop/`, sandboxed preloads and injected runtimes in `src/preload/`, and the renderer in
`src/renderer/`. Build, launch, and packaging scripts live in `scripts/`, and tests and
fixtures in `test/`.

### Checking live provider accounts

`npm run build && node scripts/launch.ts --test-private-providers` sends fixed test prompts
through the composer in fresh private conversations on your configured accounts, in a hidden
window. Test transcripts go to `.local/tooling/private-test-chats/`. The packaged app accepts
the same flag. Quit any running Just Chat first. Options:

- `--provider=claude`, `--provider=chatgpt`, `--provider=mistral`, or `--provider=gemini`
  checks one provider.
- `--provider=chatgpt --widget` exercises a generated gesture picker, and `--also-embedded`
  an HTML preview when the first answer uses ordinary controls.
- `--provider=claude --sailfish` checks task updates, the animated logo, and the Sailfish
  result, and reports whether Claude returned an HTML file or an inline widget.
- `--provider=chatgpt --sailfish` runs the recorded Sailfish scroll regression. Add
  `--show-window --manual-scroll` to scroll by hand; the app prints a recording directory,
  where an empty `finish` file ends the recording early. `--review-after-check` keeps the
  checked reply available for six minutes: create `reveal` in the recording directory to show
  it and `finish` to close it.
- `--sailfish-matrix` runs the same prompt three times per provider, compares provider and
  unified answers, and records generation and scrolling. `--round=1`, `--round=2`, or
  `--round=3` runs one round.

### Releasing

Pushing a signed `v*` tag on `main` that matches the `package.json` version runs
[`.github/workflows/release.yml`](.github/workflows/release.yml). It tests the app, builds and
zips it for Apple silicon and Intel, publishes a GitHub release, and asks
[toni-schmitt/homebrew-tap](https://github.com/toni-schmitt/homebrew-tap) to publish the cask.
The tap renders it from [`packaging/just-chat.rb.tmpl`](packaging/just-chat.rb.tmpl), installs
it on a clean Mac, runs [`packaging/just-chat.smoke`](packaging/just-chat.smoke) against the
installed app, and only then publishes it. Pre-release tags such as `v0.2.0-rc.1` only get a
dry run there.

Asking the tap needs a `TAP_TOKEN` secret: a fine-grained token with Actions read and write
access to the tap, which can run its workflows but not change its files.

Provider icons come from the official App Store listings for
[Claude](https://apps.apple.com/us/app/claude-by-anthropic/id6473753684),
[ChatGPT](https://apps.apple.com/us/app/chatgpt/id6448311069),
[Vibe](https://apps.apple.com/us/app/vibe-by-mistral-ex-le-chat/id6740410176), and
[Gemini](https://apps.apple.com/app/google-gemini/id6477489729). Just Chat is not affiliated
with Anthropic, OpenAI, Mistral AI, or Google.

## License

MIT — see [LICENSE](LICENSE).

## AI Honesty

This project was completely generated by LLMs.

<a href="https://www.aihonestybadge.com" target="_blank" rel="noopener"><img src="https://www.aihonestybadge.com/badges/ai-generated.svg" alt="AI Generated Badge" style="max-width: 190px; height: auto;" /></a>
