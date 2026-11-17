# Just Chat

Just Chat is an Electron desktop app for Claude, ChatGPT, and Mistral Vibe. Sign in on each provider’s official website, use its native private chat mode, and keep a searchable text archive on your computer.

## Run from source

Install Node.js 22.12 or newer. From the repository root, run:

```sh
npm ci
npm start
```

Choose a provider and enable its Incognito or Temporary mode. Just Chat looks for the provider’s private-mode indicator before allowing recognized send actions. For Claude email sign-in, request the email inside Just Chat, then use **Paste sign-in link** in the toolbar.

Select a saved conversation in the sidebar to read or export it. **Resume privately** opens a fresh chat. Once the private indicator appears, select **Prepare saved context**, add your next message, and send. This sends the saved text back to the provider. Attachments and tool state stay outside the transcript.

## Privacy and storage

This is a prototype. The automated tests use fixture pages. Signed-in private-mode detection and transcript capture still need verification against live accounts. Provider website changes can break both features, and each provider applies its own retention policy.

Just Chat stores transcripts as unencrypted JSON files. Open **Privacy → Open conversation folder** to find the active archive. Source runs keep transcripts in `.local/local-data/chats/`, provider profiles in `.local/local-data/browser/`, and Markdown exports in `.local/exports/` by default. To reuse an existing development data directory, set `JUST_CHAT_PROJECT_DIR` to the directory containing `local-data/` before starting the app.

Packaged builds use per-user storage. On macOS and Linux the archive defaults to `~/.local/share/just-chat/chats/` and respects `XDG_DATA_HOME`. On Windows it defaults to `%LOCALAPPDATA%\Just Chat\chats\`.

## Development

| Command | Result |
| --- | --- |
| `npm run check` | Check JavaScript syntax. |
| `npm test` | Run archive, storage, and privacy tests. |
| `npm run test:desktop` | Exercise the app against provider fixtures in an isolated profile. Screenshots and a report appear under `.local/tooling/verification/` by default. |
| `npm run package` | Build an unsigned app for the current platform and architecture in `release/`. The packager downloads Electron when needed. |

The Electron main process and provider adapters live in `desktop/`. The local archive interface lives in `renderer/`. The test fixtures and assertions live in `test/`.
