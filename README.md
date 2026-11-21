# Just Chat

Just Chat is an Electron desktop app for Claude, ChatGPT, Mistral Vibe, and Gemini. Sign in on each provider’s official website, chat through one shared interface backed by its native private mode, and keep a searchable archive on your computer.

## Run from source

Install Node.js 22.12 or newer. From the repository root, run:

```sh
npm ci
npm start
```

On first launch, sign in to any providers you want to use from their official sites, then confirm each account. If confirmation asks for it, open the provider’s profile menu so Just Chat can recognize its account or sign-out control. Once one account is connected, you can continue to chats. Setup remembers your progress if you quit partway through.

Choose a provider on the Stillpoint home screen. The shared composer unlocks once Just Chat recognizes the provider’s Incognito or Temporary mode. Enter sends your message and Shift+Enter adds a line. The message box clears when you send. The Just Chat logo appears while you wait for a reply. If verification is missing, **Open provider setup** lets you sign in or enable private mode in the same session.

Replies preserve supported headings, lists, links, code, tables, and math. Just Chat draws supported interactive results inside the reply. For an unsupported preview, the transcript keeps the available text and preview title. **Show controls** opens the original answer. Their controls run in the original private session and keep their state while the provider keeps the result mounted. Archived conversations retain the captured text and formatting. Reopening an archive cannot restart a widget. **View original answer** also opens an ordinary provider answer for comparison.

Open **History** (⌘K on Mac, Ctrl+K on Windows or Linux) to search and read saved conversations. Use the transcript actions menu to rename, export, or delete a local copy. **Return to chat** takes you back to your open provider session. **Continue in new chat** opens a fresh chat. Once private mode is verified, select **Add saved messages to draft**, add your next message, and send. This sends the saved text back to the provider. Attachments and tool state stay outside the transcript.

Use **Settings → Accounts** to sign in or sign out. Signing out here clears that provider’s local browser session and keeps your archived conversations. Each provider reuses its own browser session for setup and chats. Choose **Light**, **Dark**, or **Use system setting** under **Settings → Appearance**. Inline replies use the chat palette. Artwork and third-party embeds can keep their own colors.

## Privacy and storage

The desktop smoke tests use fixture pages. The packaged executable also accepts `--test-private-providers`. Quit the running app first. The check opens a hidden window, sends fixed prompts through the composer in fresh private conversations, and puts its transcripts in a separate temporary directory. Provider website changes can affect private-mode detection, submission, answer capture, and live results. Each provider applies its own retention policy.

Use `--test-private-providers --provider=claude --sailfish` on the packaged executable to verify task updates, the animated logo, and the actual Sailfish result. The check exercises whichever result Claude returns, an HTML file or an inline widget, and reports that result type.

Just Chat stores transcripts as unencrypted JSON files. Open **History → Open saved chats folder** to find the active archive. Source runs keep transcripts in `.local/local-data/chats/`, provider profiles in `.local/local-data/browser/`, and Markdown exports in `.local/exports/` by default. To reuse an existing development data directory, set `JUST_CHAT_PROJECT_DIR` to the directory containing `local-data/` before starting the app.

Packaged builds use per-user storage. On macOS and Linux the archive defaults to `~/.local/share/just-chat/chats/` and respects `XDG_DATA_HOME`. On Windows it defaults to `%LOCALAPPDATA%\Just Chat\chats\`.

## Development

| Command | Result |
| --- | --- |
| `npm run check` | Check JavaScript syntax. |
| `npm test` | Run archive, storage, and privacy tests. |
| `npm run test:desktop` | Run the desktop fixtures in a hidden window with an isolated profile. Add `-- --show-window` to watch. Screenshots and a report appear under `.local/tooling/verification/` by default. |
| `npm run build && node scripts/launch.js --test-private-providers` | Verify two turns against configured live accounts. This sends fixed test prompts in verified private sessions. Test transcripts go in `.local/tooling/private-test-chats/`. Add `--provider=claude`, `--provider=chatgpt`, `--provider=mistral`, or `--provider=gemini` to select one. Add `--provider=chatgpt --widget` to exercise a generated gesture picker. Use `--provider=chatgpt --sailfish` for the recorded Sailfish scroll regression. Adding `--show-window --manual-scroll` opens the test conversation for physical input and disables automated scrolling. The app prints the temporary recording directory. Creating an empty `finish` file there ends the manual recording early. Add `--also-embedded` to exercise an HTML preview if the first answer uses ordinary controls. With `--review-after-check`, the test keeps the checked reply available for six minutes. Create `reveal` in the recording directory to show it for manual scrolling and `finish` to close it. The `--sailfish-matrix` option runs the same prompt three times per provider, compares the provider and unified answers, and records the hidden window during generation and scrolling. Add `--round=1`, `--round=2`, or `--round=3` to run one round. Close the installed Just Chat app first. |
| `npm run package` | Build an unsigned app for the current platform and architecture in `release/`. The packager downloads Electron when needed. |

The Electron main process and provider adapters live in `desktop/`. The local archive interface lives in `renderer/`. The test fixtures and assertions live in `test/`.

Provider icons come from the official App Store listings for [Claude](https://apps.apple.com/us/app/claude-by-anthropic/id6473753684), [ChatGPT](https://apps.apple.com/us/app/chatgpt/id6448311069), [Vibe](https://apps.apple.com/us/app/vibe-by-mistral-ex-le-chat/id6740410176), and [Gemini](https://apps.apple.com/app/google-gemini/id6477489729).
