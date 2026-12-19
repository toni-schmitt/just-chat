<h1 align="center">
  <img src="assets/icon.png" width="48" height="48" align="middle" alt="">
  Just Chat
</h1>

<p align="center">
  <strong>Temporary chats you can find again.</strong><br>
  One desktop app for Claude, ChatGPT, Mistral Vibe, and Gemini.<br>
  Keep a searchable history on your computer.
</p>

<p align="center">
  <a href="#install-on-macos">Install with Homebrew</a> ·
  <a href="docs/development.md#build-from-source">Windows and Linux</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/chat-dark.png">
  <img src="docs/images/chat-light.png" alt="A sample Claude chat in Just Chat. Incognito mode is active, and the reply shows six colors for a Lisbon travel poster.">
</picture>

## What gets saved?

Just Chat waits for **Incognito** or **Temporary** mode before you can send. Messages go
directly to the service you choose. The chat stays out of your account history, but the
service may still keep a copy.

Just Chat saves **unencrypted transcripts on your computer**. Anyone with access to those files
can read them. Just Chat has no server, analytics, or cloud sync.

## Install on macOS

On macOS 13 or later, open Terminal and run this [Homebrew](https://brew.sh/) command.

```sh
brew install --cask toni-schmitt/tap/just-chat
```

Open **Just Chat** from **Applications**.

Apple hasn’t notarized Just Chat. The [Homebrew cask](packaging/just-chat.rb.tmpl) removes
the download’s quarantine flag, so macOS won’t ask you to approve the app.

<details>
<summary>Install manually without Homebrew</summary>

1. [Download the latest release](https://github.com/toni-schmitt/just-chat/releases/latest).
   Pick the file ending in `arm64.zip` for Apple silicon or `x64.zip` for Intel.
2. Unzip the file, drag **Just Chat** into **Applications**, and open it.
3. If macOS can’t verify the developer, review [Apple’s guidance](https://support.apple.com/en-us/102445)
   before approving the app in **System Settings → Privacy & Security**.

</details>

## Start your first chat

One account is enough. You don’t need an API key.

1. Choose **Set up accounts**, pick a service, and sign in on its website.
2. Open your account menu and click **I’ve signed in**.
3. Choose **Continue to chats**. Pick a card to open the message box.

Before you send your first message, click the service name in the message box or press
**Esc** to pick another card. Your draft comes with you.

Choose **Background** to try Lake, Meadow, or Coast. **Normal** keeps the original landscape.
Choose **Painting** for a moving scene. Try clicking the water or brushing through the
flowers. Turn off **Animate paintings** to keep the painting still. Just Chat also follows
your system’s Reduce Motion setting.

Switch between Sunrise, Dusk, and your system theme, or adjust how much of the background
shows through in chats. If you choose a photo, Just Chat keeps a resized copy on this device.

**Unified** gives you the same layout across all four services. Choose **Original** to use
the website’s own controls without losing your draft or your place in the chat.

## Find a saved chat

Choose **Search History** or press **⌘K** on Mac or **Ctrl+K** on Windows and Linux. Filter by
service or search titles and messages. Here, “Lisbon” finds both the poster
colors from Claude and a photo walk from ChatGPT.

<p align="center">
  <a href="docs/images/history.png"><img src="docs/images/history.png" width="212" alt="History shows five sample chats matching Lisbon across all four services."></a>
  <a href="docs/images/transcript.png"><img src="docs/images/transcript.png" width="486" alt="The saved ChatGPT conversation about a Lisbon photo walk, with Continue in new chat in the toolbar."></a>
</p>

Open a chat and click **…** to rename it, export it as Markdown, or delete the local copy.

Choose **Continue in new chat** to start an empty chat with the same service. By default,
only your new message goes to the service. To share part or all of the saved conversation,
choose how many messages to include above the message box. Review the text before you send.
Lists, tables and code blocks use Markdown in the shared text. Files and interactive controls
stay out of the new message.

## Common questions

<details>
<summary>Why can’t I send a message?</summary>

Choose **Open website**. Check that you’re signed in and that **Incognito** or
**Temporary** is on. For Gemini, use a personal Google Account. Changes to a service’s website
can also stop Just Chat from recognizing private mode.

</details>

<details>
<summary>What happens to my chats if I sign out or uninstall?</summary>

Choose **Search History → Open saved chats folder** to see the JSON files. In **Settings → Accounts**,
choose **Sign out** and confirm. This clears the sign-in for that service in Just Chat and
keeps your saved chats.

A Homebrew upgrade closes Just Chat and keeps your files. Back up your chats before running
`brew uninstall --zap just-chat`, which **deletes your saved chats** along with the app.

</details>

---

[Developer guide](docs/development.md) · [MIT license](LICENSE) · [Credits and AI disclosure](docs/development.md#credits)

Just Chat is independent of Anthropic, OpenAI, Mistral AI, and Google.
