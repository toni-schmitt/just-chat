const { ipcRenderer } = require('electron');
const provider = process.argv.find(arg => arg.startsWith('--just-chat-provider='))?.split('=')[1];
const allowed = { claude: ['claude.ai'], chatgpt: ['chatgpt.com'], mistral: ['chat.mistral.ai'] };
if (process.isMainFrame && location.protocol === 'https:' && allowed[provider]?.includes(location.hostname)) {
  const adapter = createAdapter(provider, document, window);
  let lastSnapshot = '';
  let lastState = '';
  let triedEnable = false;
  let scheduled;

  function report() {
    const state = adapter.privateState();
    const stateKey = JSON.stringify(state);
    if (lastState !== stateKey) {
      lastState = stateKey;
      ipcRenderer.send('provider:state', state);
    }
    if (!state.verified) return;
    const messages = adapter.messages();
    const snapshot = JSON.stringify(messages);
    if (snapshot.length > 2_000_000) return;
    if (messages.length && snapshot !== lastSnapshot) {
      lastSnapshot = snapshot;
      ipcRenderer.send('provider:snapshot', messages);
    }
  }

  function guard(event) {
    const state = adapter.privateState();
    if (adapter.isSaveEvent(event) || (adapter.isSendEvent(event) && !state.verified)) {
      event.preventDefault(); event.stopImmediatePropagation();
      ipcRenderer.send('provider:blocked', 'Enable the provider’s native private mode before sending. Saving a chat to provider history is disabled in just-chat.');
    } else if (adapter.isSendEvent(event)) {
      // Recheck synchronously at the gesture, before the site handles sending.
      ipcRenderer.send('provider:state', state);
    }
  }
  ['click', 'keydown', 'submit'].forEach(type => window.addEventListener(type, guard, true));
  ipcRenderer.on('provider:fill', (_event, value) => {
    try { adapter.fill(value); ipcRenderer.send('provider:filled', { ok: true }); }
    catch (error) { ipcRenderer.send('provider:filled', { ok: false, error: error.message }); }
  });
  ipcRenderer.on('provider:check', () => { lastState = ''; adapter.enablePrivate(); report(); });
  ipcRenderer.on('provider:flush', () => { report(); ipcRenderer.send('provider:flushed'); });
  window.addEventListener('DOMContentLoaded', () => {
    const observer = new MutationObserver(() => {
      clearTimeout(scheduled); scheduled = setTimeout(report, 160);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-checked', 'data-state', 'hidden'] });
    setInterval(() => {
      if (!triedEnable && adapter.composer()) { triedEnable = adapter.enablePrivate(); }
      report();
    }, 1000);
    report();
  });
}
