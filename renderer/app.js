import { paintWidget } from './widget.js';
import { answerBody, chatPage, createChat } from './chat.js';
import { renderHome } from './home.js';
import { renderOnboarding, renderProviderList, updateAuthStatus } from './onboarding.js';

const icons = {
  history: '<rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/>',
  settings: '<path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  chevron: '<path d="m7 10 5 5 5-5"/>',
  more: '<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>',
  close: '<path d="m6 6 12 12M6 18 18 6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/>',
  drive: '<rect x="3" y="5" width="18" height="14" rx="3"/><path d="M3 13h18M16 16h1M7 16h3"/>',
  'arrow-up-right': '<path d="M7 17 17 7M7 7h10v10"/>',
  arrow: '<path d="M5 12h14m-5-5 5 5-5 5"/>',
  shield: '<path d="m12 3 8 3v6c0 5-8 9-8 9s-8-4-8-9V6l8-3Z"/><path d="m8 12 3 3 5-6"/>',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3M12 14v3"/>',
  ghost: '<path d="M5 21V10a7 7 0 0 1 14 0v11l-3-2-4 2-4-2-3 2Z"/><path d="M9 10v2m6-2v2"/>',
  reload: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.3 6.3A8 8 0 0 1 20 12M4 12a8 8 0 0 0 13.7 5.7"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h5l2 3h7a2 2 0 0 1 2 2v9H3V7Z"/>',
  download: '<path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/>',
  edit: '<path d="m15 4 5 5M4 20l5-1L21 7l-5-5L4 14v6Z"/>',
  trash: '<path d="M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  back: '<path d="M19 12H5m5-5-5 5 5 5"/>',
};
const icon = name => `<svg viewBox="0 0 24 24" aria-hidden="true">${icons[name] || icons.ghost}</svg>`;
const escape = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
const $ = selector => document.querySelector(selector);
let state;
let selectedRecord;
let lastScreenKey = '';
let shownNotice = '';
let toastTimer;
let renameId;
let busy = false;
let historyOpen = false;
const signInDialog = $('#claude-link-dialog');
const signInForm = $('#claude-sign-in');
function closeSignIn() {
  signInDialog.close();
  signInForm.reset();
  $('#claude-link-error').textContent = '';
}
const provider = id => state.providers.find(value => value.id === id);

function toast(message, error = false) {
  if (!message) return;
  $('#notice-text').textContent = message;
  $('#shell-notice').classList.toggle('error', error);
  $('#shell-notice').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#shell-notice').hidden = true; }, error ? 15000 : 9000);
}

async function invoke(action, payload) {
  try { return await window.justChat.invoke(action, payload); }
  catch (error) { toast(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''), true); throw error; }
}

function setHistory(open) {
  window.justChat.toggleHistory(open, $('.shell-bar').getBoundingClientRect().bottom);
}

function home() {
  return renderHome(state.providers.filter(provider => state.setup.confirmed.includes(provider.id)));
}

function focusProviders(id) {
  const rowAction = id && workspace.querySelector(`#settings-providers button[data-provider="${CSS.escape(id)}"]`);
  (rowAction || $('#settings-providers-title'))?.focus();
}

function privacy() {
  return `<section class="privacy-page">
    <h2>Settings</h2>
    <div class="privacy-card appearance-card"><fieldset aria-describedby="appearance-help">
      <legend>Appearance</legend>
      <div class="appearance-options">${Object.entries({ system: 'Use system setting', light: 'Light', dark: 'Dark' }).map(([mode, label]) => `<label><input type="radio" name="appearance" value="${mode}" ${state.appearance === mode ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
      <p id="appearance-help">Live results and sign-in pages may use the provider’s theme.</p>
    </fieldset></div>
    <section id="settings-providers" aria-labelledby="settings-providers-title">
      <h3 class="settings-group-title" id="settings-providers-title" tabindex="-1">Accounts</h3>
      ${renderProviderList(state.providers, state.setup.confirmed, { escape, icon }, true)}
      <p class="accounts-help">Just Chat stores each account’s sign-in separately on this computer.</p>
    </section>
    <h3 class="settings-group-title">Privacy and storage</h3>
    <div class="privacy-details">
      <details><summary>Private chats and what each service keeps</summary>
        <p>Just Chat checks the provider’s Incognito or Temporary indicator before sending. If the indicator is missing, open provider setup to check the session.</p>
        <p>Your messages go directly to the service you choose. Just Chat saves your history on this computer and uses no analytics or cloud sync.</p>
        ${state.providers.map(p => `<div class="provider-retention"><strong>${escape(p.name)}</strong><p>${escape(p.retention)}</p><button class="text-button" data-action="policy" data-provider="${escape(p.id)}">Read ${escape(p.name)} policy ↗</button></div>`).join('')}
      </details>
      <details><summary>Saved chats</summary>
        <p>Just Chat saves chats as unencrypted files on this computer. Anyone with access to the files can read them. Your backups may include copies.</p>
        <p><code>${escape(state.archivePath)}</code></p>
        <button class="text-button" data-action="folder">Open saved chats folder</button>
      </details>
      <details><summary>Continue a saved chat</summary>
        <p>Open a new private chat, then choose <strong>Add saved messages to draft</strong>. When you send the draft, the service receives those messages again.</p>
        <p>Only message text carries over. Attachments, generated files and work done by tools stay behind. A long chat may be too large to send in one message.</p>
      </details>
    </div>
  </section>`;
}

function archivePage() {
  if (!selectedRecord) return '<p class="history-empty">Open history to choose a conversation.</p>';
  const { title, messages, updatedAt } = selectedRecord;
  const p = provider(selectedRecord.provider);
  const saved = new Date(updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `<section class="transcript"><header class="transcript-heading">
    <div class="transcript-provider"><img class="provider-icon" src="../assets/providers/${escape(p.id)}.png" alt="" width="18" height="18">${escape(p.name)}</div>
    <h2>${escape(title)}</h2>
    <p>Saved locally · ${saved} · ${messages.length} ${messages.length === 1 ? 'message' : 'messages'}</p>
    </header>
    <p class="transcript-note">${icon('lock')}<span>This opens a new ${escape(p.privateName)} chat. ${escape(p.name)} receives your saved messages when you send the draft.</span></p>
    ${messages.map(message => `<article class="transcript-turn"><h3 class="${message.role === 'assistant' ? 'chat-sr' : ''}">${message.role === 'user' ? 'You' : 'Reply'}</h3><div class="transcript-text">${escape(message.content)}</div></article>`).join('')}
  </section>`;
}

const chatUI = createChat(invoke);
const workspace = $('#workspace');
const chatWorkspace = $('#chat-workspace');
chatWorkspace.innerHTML = chatPage();
const chatScroll = chatWorkspace.querySelector('.chat-scroll');
// The provider lives in the same layout box throughout a scroll gesture.
const guestHost = document.createElement('div');
guestHost.className = 'provider-surface';
chatScroll.append(guestHost);
let guest, lastBounds = '', authRegion = null;
let measuredSession, switching = false, preferredKey = '', focusKey = '', newestKey = '';
let parkedVersion = -1, preferredAt = 0;
const unavailable = new Set(), observed = new Set();

const widgetLayouts = new Map();
window.justChat.onWidgetLayout(packet => {
  if (!state?.current || packet.sessionId !== state.current.sessionId) return;
  let layout;
  try { layout = JSON.parse(packet.layout); } catch { return; }
  widgetLayouts.set(packet.key, {layout:layout?.originalOnly ? null : layout,originalOnly:layout?.originalOnly===true,version:packet.version});
  measureProvider();
});
function updateWidget(slot, view) {
  const key = slot.dataset.key;
  const packet = widgetLayouts.get(key);
  let host = slot.querySelector('.widget-content');
  // A provider rebind can report its parked viewport before the chat column
  // has a size. Never replace a correctly wrapped card with that first layout.
  if (view.verified && (!packet || (!packet.layout && !packet.originalOnly && host) || (packet.layout && Math.abs(packet.layout.width - slot.clientWidth)>2))) {
    return Boolean(host);
  }
  if (packet?.layout && view.verified) {
    if (!host) { host = document.createElement('div'); host.className = 'widget-content'; slot.append(host); }
    host.toggleAttribute('data-opening-file',view.openingFile===key);
    if (host.layoutPacket !== packet) {
      try {
        paintWidget(host, packet.layout, async (control,value,element) => {
          if (state.current?.sessionId !== view.sessionId) return;
          // A remounted result gets fresh control handles; wait for its own layout.
          let live = state.current;
          if (live.panel !== 'inline' || live.resultKey !== key || live.panelVersion !== packet.version) {
            const label = element.textContent, deadline = Date.now()+3500;
            const mounted = await window.justChat.invoke('panel',{ id:live.id, mode:'inline',key });
            live = mounted.current;
            if (live?.sessionId !== view.sessionId || live.resultKey !== key) return;
            while (host.layoutPacket?.version !== live.panelVersion && host.isConnected && Date.now() < deadline) {
              await new Promise(resolve=>setTimeout(resolve,24));
            }
            if (host.layoutPacket?.version !== live.panelVersion || element.textContent !== label) return;
            control = host.controlHandles?.get(element);
            if (!control) return;
          }
          await window.justChat.invoke('widget-control',{sessionId:view.sessionId,version:live.panelVersion,key,control,value});
        });
        host.layoutPacket = packet;
      } catch { packet.layout = null; host.remove(); return false; }
    }
    return true;
  }
  host?.remove();
  return false;
}
const visibility = new IntersectionObserver(measureProvider, { root: chatScroll, threshold: [0, .5, 1] });

function parkGuest() {
  guestHost.removeAttribute('data-mounted');
  guestHost.removeAttribute('data-layout-source');
  guest?.removeAttribute('data-mounted');
  if (guest) guest.inert = true;
}
window.justChat.onMountProvider(({ src, partition }) => {
  guest?.remove();
  guest = document.createElement('webview');
  guest.className = 'provider-guest';
  guest.inert = true;
  guest.setAttribute('partition', partition);
  guest.setAttribute('allowpopups', '');
  guest.setAttribute('src', src);
  guest.addEventListener('did-start-navigation', event => { if (event.isMainFrame) parkGuest(); });
  guestHost.append(guest);
});
window.justChat.onUnmountProvider(() => { parkGuest(); guest?.remove(); guest = null; });
window.justChat.onParkProvider(({ sessionId, version }) => {
  if (sessionId === measuredSession) parkedVersion = version;
  parkGuest();
});

function measureProvider() {
  const auth = state?.auth;
  const covered = signInDialog.open || historyOpen || !$('#chat-options').hidden;
  const previewId = state?.screen === 'provider' && state.current?.filePreviewId;
  const nativeView = auth?.id || previewId;
  const nativeRegion = auth ? authRegion : previewId && $('#live-region');
  if (nativeView && nativeRegion) {
    const { x, y, width, height } = nativeRegion.getBoundingClientRect();
    const bounds = { x, y, width, height: covered ? 0 : height };
    const signature = JSON.stringify([nativeView, bounds]);
    if (lastBounds !== signature) { lastBounds = signature; window.justChat.setProviderBounds(nativeView, bounds); }
  }
  if (state?.screen !== 'provider' && state?.current?.panel === 'inline') return;
  const view = state?.screen === 'provider' && state.current;
  if (!view || !guest) { parkGuest(); return; }
  if (measuredSession !== view.sessionId) {
    measuredSession = view.sessionId; preferredKey = focusKey = newestKey = '';
    parkedVersion = -1; widgetLayouts.clear(); unavailable.clear();
    guestHost.style.removeProperty('--inline-width');
  }
  const slots = [...chatScroll.querySelectorAll('.inline-result')];
  const columnWidth = slots.find(slot=>slot.clientWidth)?.clientWidth;
  if (columnWidth && guestHost.style.getPropertyValue('--inline-width') !== columnWidth+'px') {
    guestHost.style.setProperty('--inline-width',columnWidth+'px');
  }
  for (const slot of observed) if (!slot.isConnected) { visibility.unobserve(slot); observed.delete(slot); }
  const separate = ['recovery','result','file'].includes(view.panel);
  let target = separate ? $('#live-region') : null;
  const clip = chatScroll.getBoundingClientRect();
  let best, score = 0, resizedEarlierTurn = false, grewLatest = false;
  const latest = slots.at(-1)?.dataset.key;
  const atEnd = chatScroll.scrollHeight > chatScroll.clientHeight && chatScroll.scrollHeight-chatScroll.clientHeight-chatScroll.scrollTop < 3;
  const followGrowth = atEnd && view.provider !== 'claude';
  if (latest && latest !== newestKey) { newestKey = latest; preferredKey = latest; preferredAt = chatScroll.scrollTop; }
  for (const slot of slots) {
    const key = slot.dataset.key;
    if (!observed.has(slot)) { observed.add(slot); visibility.observe(slot); }
    const oldHeight = followGrowth ? slot.offsetHeight : 0;
    const projected = updateWidget(slot,view);
    slot.toggleAttribute('data-projected',projected);
    slot.toggleAttribute('data-partial',projected && slot.querySelector('.widget-content')?.layoutPacket?.layout?.partial===true);
    if (followGrowth && key!==latest && slot.offsetHeight!==oldHeight) resizedEarlierTurn=true;
    if (followGrowth && key===latest && slot.offsetHeight>oldHeight && view.generating) grewLatest=true;
    const active = view.panel === 'inline' && view.resultKey === key && view.verified;
    if (active) target = slot;
    slot.toggleAttribute('data-live', active && !covered && view.panelVersion >= parkedVersion);
    // A projected turn can scroll and paint independently. Only rebind its
    // source for interaction, or when there is no active result after a remount.
    if (separate || covered || unavailable.has(key) || (projected && view.resultKey && key!==view.resultKey && key!==focusKey)) continue;
    const rect = slot.getBoundingClientRect();
    const pixels = Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top);
    if (pixels <= 0) continue;
    const fraction = pixels / Math.max(1, Math.min(rect.height, clip.height));
    const preferred = key === preferredKey && (key === focusKey || Math.abs(chatScroll.scrollTop - preferredAt) < 16);
    // Keep the active document mounted across partial visibility at a boundary.
    const rank = key===focusKey ? 4 : atEnd && key===latest ? 3 : preferred ? 2 : fraction+(active ? .15 : 0);
    if (rank >= score) { best = key; score = rank; }
  }
  const readingEarlier=preferredKey && preferredKey!==latest && (focusKey===preferredKey || view.resultKey===preferredKey);
  if (!focusKey && !readingEarlier && !separate && !covered && latest && !unavailable.has(latest) && !widgetLayouts.has(latest)) best=latest;
  if (readingEarlier && !separate && !covered) best=preferredKey;
  if ((resizedEarlierTurn || grewLatest) && !readingEarlier) {
    chatScroll.scrollTop=chatScroll.scrollHeight-chatScroll.clientHeight;
    if (latest && !focusKey && !separate && !covered) best=latest;
  }
  if (best && view.verified && !switching && best !== view.resultKey && Object.values(view.liveKeys).includes(best)) {
    switching = true;
    window.justChat.invoke('panel', { id:view.id, mode:'inline', key:best })
      .catch(() => { if (measuredSession === view.sessionId) unavailable.add(best); })
      .finally(() => { switching = false; setTimeout(measureProvider, 0); });
  }
  $('#live-region').toggleAttribute('data-guest-target', separate);
  if (!target || previewId || covered || view.panelVersion < parkedVersion || (!view.verified && !['recovery','file'].includes(view.panel))) {
    parkGuest(); return;
  }
  const localLayout = !separate;
  const sourceMinimum = localLayout && view.provider==='claude' ? chatScroll.clientHeight : 40;
  guestHost.style.setProperty('--source-height',Math.max(sourceMinimum,view.resultHeight || target.clientHeight)+'px');
  guestHost.toggleAttribute('data-layout-source',localLayout);
  guest.inert = localLayout;
  guest.setAttribute('data-mounted', view.panel);
  guestHost.setAttribute('data-mounted', view.panel);
  if (focusKey && view.resultKey === focusKey && target.hasAttribute('data-projected')) {
    preferredAt = chatScroll.scrollTop; focusKey = '';
    if (!localLayout) guest.focus({preventScroll:true});
  }
}
const boundsObserver = new ResizeObserver(measureProvider);
boundsObserver.observe(workspace);
boundsObserver.observe(chatScroll);
chatScroll.addEventListener('scrollend', measureProvider);
chatScroll.addEventListener('activate-result', event => {
  const key=event.target.dataset.key;
  if(widgetLayouts.get(key)?.originalOnly && state?.current?.verified) {
    void invoke('panel',{id:state.current.id,mode:'result',key}).catch(()=>{}); return;
  }
  focusKey = preferredKey = key; preferredAt = chatScroll.scrollTop;
  unavailable.delete(preferredKey); measureProvider();
});
window.addEventListener('resize', measureProvider);

function setOptions(open) {
  $('#chat-options').hidden = !open;
  measureProvider();
  for (const control of document.querySelectorAll('[data-action="options"]')) {
    control.setAttribute('aria-expanded', String(open));
  }
}

let returnPosition;
function render(next) {
  const active = next.screen === 'provider' && next.current;
  const archived = next.screen === 'archive' && selectedRecord;
  const setup = next.screen === 'setup';
  const auth = next.auth;
  const previousAuth = state?.auth;
  const inSetup = setup || Boolean(auth);
  const leavingSetup = state?.screen === 'setup' && !setup;
  const key = auth ? auth.id : [next.screen, active?.id || archived?.id, next.setup.step, ...next.setup.confirmed].join(':');
  const changed = key !== lastScreenKey;
  if (signInDialog.open && (changed || (!auth && active?.verified))) closeSignIn();
  if (state?.screen === 'provider' && next.screen !== 'provider') {
    returnPosition = { session:state.current?.sessionId, top:chatScroll.scrollTop };
  }
  state = next;
  if (changed) {
    document.body.classList.toggle('in-setup', inSetup);
    $('.shell-bar').hidden = inSetup;
    $('.setup-titlebar').hidden = !inSetup;
    workspace.setAttribute('aria-labelledby', inSetup ? 'setup-title' : 'toolbar-title');
    if ($('#rename-dialog').open && !archived) $('#rename-dialog').close();
    lastScreenKey = key;
    lastBounds = '';
    setOptions(false);
    $('#shell-notice').hidden = true;
    if (authRegion) boundsObserver.unobserve(authRegion);
    workspace.hidden = Boolean(active);
    chatWorkspace.hidden = !active && !next.current;
    chatWorkspace.toggleAttribute('data-background',!active);
    chatWorkspace.inert = !active;
    if (inSetup) {
      workspace.innerHTML = renderOnboarding({ ...next.setup, providers: next.providers, auth }, { escape, icon });
    } else {
      workspace.innerHTML = active ? ''
        : next.screen === 'archive' ? archivePage() : next.screen === 'privacy' ? privacy() : home();
    }
    if (archived) {
      workspace.querySelectorAll('.transcript-turn').forEach((turn, index) => {
        const message = selectedRecord.messages[index];
        if (message.format) turn.lastElementChild.replaceWith(answerBody(message, invoke));
        if (message.hasLiveResult) {
          const note = document.createElement('p'); note.className = 'chat-link';
          note.textContent = 'Interactive result from the original session'; turn.append(note);
        }
      });
    }
    workspace.scrollTop = 0;
    authRegion = auth ? $('#setup-auth-view') : null;
    if (authRegion) boundsObserver.observe(authRegion);
    if (inSetup) {
      const finish = previousAuth && !auth && workspace.querySelector('[data-action="setup-finish"]:enabled');
      (finish || $('#setup-title') || workspace).focus({ preventScroll: true });
    } else if (previousAuth && next.screen === 'privacy') {
      focusProviders(previousAuth.provider);
    } else if (leavingSetup) {
      (workspace.querySelector('[data-action="new"]') || workspace).focus();
    }
  }
  if (auth) updateAuthStatus(workspace, auth);
  const p = active && provider(active.provider);
  $('#toolbar-title').textContent = active ? p.name : next.screen === 'archive' ? 'Local transcript' : 'Just Chat';
  $('#new-chat').hidden = next.screen === 'home';
  const toolbar = $('.shell-actions');
  toolbar.querySelector('[data-action="privacy"]').hidden = next.screen === 'privacy';
  toolbar.querySelector('[data-action="return"]').hidden = !next.current || Boolean(active);
  toolbar.querySelector('[data-action="resume"]').hidden = !archived || !next.setup.confirmed.includes(selectedRecord?.provider);
  toolbar.querySelector('[data-action="providers"]').hidden = !archived || next.setup.confirmed.includes(selectedRecord?.provider);
  toolbar.querySelector('[data-action="paste-link"]').hidden = !active || p.id !== 'claude' || active.verified;
  const prepare = toolbar.querySelector('[data-action="prepare"]');
  prepare.hidden = !active?.needsContext;
  prepare.disabled = !active?.verified;
  $('#session-status').hidden = !active;
  $('#archive-options').hidden = !archived;
  $('#session-options').hidden = !active;
  $('#transcript-options').hidden = !archived;
  if (active) {
    chatUI.update(active, p);
    if (!active.panel) lastBounds = '';
    const waitingFor = p.privateName === 'Temporary' ? 'Temporary Chat' : p.privateName;
    const label = active.verified ? `${p.privateName} detected` : active.checkingAfterSend ? 'Checking native private mode' : `Waiting for ${waitingFor}`;
    if ($('#status-label').textContent !== label) {
      $('#status-label').textContent = label;
      $('#status-icon').innerHTML = icon(active.verified ? 'shield' : 'lock');
    }
    $('#session-status').classList.toggle('verified', active.verified);
    $('#session-status').title = `${active.evidence} · Session details and controls`;
    $('#provider-instruction').textContent = p.instruction;
    $('#provider-retention').textContent = p.retention;
    $('#save-status').textContent = active.savedAt
      ? `Saved locally at ${new Date(active.savedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${active.count} ${active.count === 1 ? 'message' : 'messages'}`
      : 'Text is saved on this computer as you chat.';
  }
  const message = next.error || next.notice;
  if (!message) shownNotice = '';
  if (message && message !== shownNotice) { shownNotice = message; toast(message, Boolean(next.error)); }
  measureProvider();
  if (changed && active && returnPosition?.session === active.sessionId) {
    chatScroll.scrollTop = returnPosition.top;
    returnPosition = null;
  }
}

window.justChat.onHistoryVisibility(open => {
  historyOpen = open;
  measureProvider();
  $('#history-toggle').setAttribute('aria-expanded', String(open));
});
window.justChat.onHistorySelect(async id => {
  try {
    selectedRecord = await invoke('read', { id });
    render(await invoke('screen', { screen: 'archive' }));
    workspace.focus();
  } catch {}
});

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]');
  if (historyOpen && target?.dataset.action !== 'history') setHistory(false);
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === 'history') {
    setHistory(!historyOpen);
    return;
  }
  if (action === 'options') {
    closeSignIn();
    const open = $('#chat-options').hidden;
    setOptions(open);
    if (open) $('#chat-options > div:not([hidden]) button').focus();
    return;
  }
  if (busy) return;
  try {
    busy = true;
    if (action === 'return') {
      render(await invoke('screen', { screen: 'provider' }));
      $('#chat-draft')?.focus();
    } else if (['setup-connect', 'provider-sign-out'].includes(action)) {
      render(await invoke(action, { provider: target.dataset.provider }));
      if (action === 'provider-sign-out') focusProviders(target.dataset.provider);
    } else if (['home', 'privacy', 'providers'].includes(action)) {
      selectedRecord = null;
      render(await invoke('screen', { screen: action === 'providers' ? 'privacy' : action }));
      if (action === 'providers') focusProviders();
      else workspace.focus();
    } else if (action === 'new') {
      selectedRecord = null;
      render(await invoke('new', { provider: target.dataset.provider }));
      $('#chat-draft')?.focus();
    } else if (action === 'resume') {
      render(await invoke('resume', { id: selectedRecord.id }));
      $('#chat-draft')?.focus();
    } else if (action === 'paste-link' || action === 'setup-paste-link') {
      setOptions(false);
      signInDialog.showModal();
      measureProvider();
    } else if (action === 'rename') {
      renameId = selectedRecord.id;
      $('#rename-input').value = selectedRecord.title;
      $('#rename-error').textContent = '';
      $('#rename-dialog').showModal(); $('#rename-input').select();
    } else if (action === 'delete') {
      const next = await invoke('delete', { id: selectedRecord.id });
      if (!next.records.some(record => record.id === selectedRecord.id)) { selectedRecord = null; lastScreenKey = ''; render(await invoke('screen', { screen: 'home' })); }
      else render(next);
    } else if (action === 'export') {
      render(await invoke('export', { id: selectedRecord.id }));
    } else if (action === 'policy') {
      await invoke('policy', { provider: target.dataset.provider });
    } else render(await invoke(action));
  } catch {} finally { busy = false; }
});

document.addEventListener('change', async event => {
  if (!event.target.matches('input[name="appearance"]')) return;
  try {
    await invoke('appearance', { mode: event.target.value });
  } catch {
    const saved = document.querySelector(`input[name="appearance"][value="${state.appearance}"]`);
    if (saved) saved.checked = true;
  }
});

signInForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !signInDialog.open) return;
  const submit = signInForm.querySelector('[type="submit"]');
  busy = true;
  submit.disabled = true;
  $('#claude-link-error').textContent = '';
  try {
    const setup = Boolean(state.auth);
    const next = await window.justChat.invoke(setup ? 'setup-link' : 'claude-sign-in', {
      id: setup ? state.auth.id : state.current.id, url: $('#claude-link').value,
    });
    if (setup && next?.screen) render(next);
    closeSignIn();
    measureProvider();
  } catch (error) {
    $('#claude-link-error').textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    $('#claude-link').select();
  } finally {
    submit.disabled = false;
    busy = false;
  }
});
$('#cancel-sign-in').addEventListener('click', () => { if (!busy) closeSignIn(); });
signInDialog.addEventListener('cancel', event => {
  event.preventDefault();
  if (!busy) closeSignIn();
});
signInDialog.addEventListener('close', measureProvider);
workspace.addEventListener('focusin', event => {
  if (event.target === authRegion) window.justChat.focusProvider();
});
$('#rename-form').addEventListener('submit', async event => {
  event.preventDefault();
  try {
    await invoke('rename', { id: renameId, title: $('#rename-input').value });
    selectedRecord = await invoke('read', { id: renameId });
    render(await invoke('state'));
    $('.transcript-heading h2').textContent = selectedRecord.title;
    $('#rename-dialog').close();
  } catch (error) {
    $('#rename-error').textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    $('#rename-input').focus();
  }
});
$('#rename-cancel').addEventListener('click', () => $('#rename-dialog').close());
$('#dismiss-notice').addEventListener('click', () => {
  $('#shell-notice').hidden = true;
  ($('#setup-title') || $('#history-toggle')).focus();
});
function shortcut(command) {
  if ($('dialog:modal')) return;
  if (state?.screen === 'setup' || state?.auth) {
    if (command === 'toolbar') (workspace.querySelector('[data-action="setup-close"]') || $('#setup-title')).focus();
    return;
  }
  if (command === 'search') setHistory(true);
  if (command === 'toolbar') $('#history-toggle').focus();
  if (command === 'new') {
    if (state?.screen === 'home') $('.launcher-choice')?.focus();
    else $('#new-chat').click();
  }
}
document.addEventListener('keydown', event => {
  if (event.defaultPrevented || $('dialog:modal')) return;
  if (event.key === 'F6' && (state?.screen === 'provider' || state?.auth)) {
    event.preventDefault();
    if (state.auth || state.current?.panel && (state.current.panel !== 'inline' || document.activeElement !== $('#chat-draft'))) window.justChat.focusProvider();
    else if (document.activeElement === $('#chat-draft')) $('#history-toggle').focus();
    else $('#chat-draft')?.focus();
  } else if (event.key === 'Escape' && (state?.screen === 'setup' || state?.auth)) {
    const back = workspace.querySelector('.setup-back');
    if (back) { event.preventDefault(); back.click(); }
  } else if (event.key === 'Escape' && !$('#chat-options').hidden) {
    setOptions(false);
    $('[data-action="options"]:not([hidden])').focus();
  }
});
const mac = window.justChat.platform === 'darwin';
document.documentElement.dataset.platform = window.justChat.platform;
$('#search-shortcut').textContent = mac ? '⌘ K' : 'Ctrl K';
$('#history-toggle').title = `Search history (${mac ? '⌘' : 'Ctrl+'}K) · F6 to switch chat focus`;
$('#new-chat').title = `New conversation (${mac ? '⌘' : 'Ctrl+'}N)`;
document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });
window.justChat.onShortcut(shortcut);
window.justChat.subscribe(render);
invoke('state').then(render).catch(() => {});
