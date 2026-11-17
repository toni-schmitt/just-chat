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
let search = '';
let lastScreenKey = '';
let shownNotice = '';
let toastTimer;
let renameId;
let busy = false;
const signInForm = $('#claude-sign-in');
function closeSignIn() {
  signInForm.hidden = true;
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

let previousList = '';
function sidebar() {
  if ($('#history').hidden || !state) return;
  const list = $('#conversation-list');
  const records = state.records.filter(record => `${record.title} ${record.preview} ${provider(record.provider).name}`.toLowerCase().includes(search.trim().toLowerCase()));
  $('#chat-count').textContent = search.trim() ? `${records.length} of ${state.records.length}` : state.records.length;
  const selected = state.screen === 'archive' ? selectedRecord?.id : state.screen === 'provider' ? state.current?.id : null;
  const html = records.length ? records.map(record => {
    const p = provider(record.provider);
    const date = new Date(record.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `<button class="history-row" data-action="read" data-id="${escape(record.id)}" ${selected === record.id ? 'aria-current="true"' : ''} title="${escape(record.title)}"><span class="history-title">${escape(record.title)}</span><span class="history-detail">${escape(p.name)} · ${date}</span></button>`;
  }).join('') : `<p class="history-empty">${search.trim() ? 'No matching conversations.' : 'Your saved conversations will appear here.'}</p>`;
  if (html === previousList) return;
  const focused = list.contains(document.activeElement) && document.activeElement.dataset.id;
  previousList = html;
  list.innerHTML = html;
  if (focused) (list.querySelector(`[data-id="${CSS.escape(focused)}"]`) || $('#search')).focus({ preventScroll: true });
}

function setHistory(open) {
  $('#history').hidden = !open;
  $('#history-toggle').setAttribute('aria-expanded', String(open));
  sidebar();
  (open ? $('#search') : $('#history-toggle')).focus();
}

function home() {
  return `<section class="home">
    <span class="hello-pill">${icon('ghost')} A LITTLE MORE PRIVATE</span>
    <h2>Room for a thought.<br>Or <em>a thousand.</em></h2>
    <p class="intro">Your favorite AI, in its own private mode.<br>A quiet place to talk, with a history that stays yours.</p>
    <div class="choose-label"><span>WHO’S ON YOUR MIND?</span><span>Uses your existing account</span></div>
    <div class="provider-grid">${state.providers.map(p => `<button class="provider-card" data-action="new" data-provider="${p.id}"><span class="card-arrow">${icon('arrow-up-right')}</span><span class="provider-logo ${p.id}">${p.mark}</span><strong>${escape(p.name)}</strong><small>${icon('ghost')}${p.privateName} mode</small></button>`).join('')}</div>
    <div class="archive-promise"><span>${icon('drive')}</span><div><strong>Private with them. Saved with you.</strong><p>just-chat keeps a local transcript you can return to. Native private modes keep it out of the provider’s normal history and model training. Provider retention rules still apply.</p></div></div>
    <div class="home-bottom"><button class="text-button" data-action="privacy">How your privacy works ${'↗'}</button><span>No feeds. No noise. Just chat.</span></div>
  </section>`;
}

function privacy() {
  return `<section class="privacy-page"><span class="eyebrow">A CLEARER PICTURE</span><h2>Your conversations, on your terms.</h2><p class="description">just-chat displays the official provider websites. It has no backend, analytics, cloud sync, or API relay. Sign in to each provider directly.</p>
    <div class="privacy-card privacy-important"><h3>${icon('shield')} Private mode does not mean zero provider retention.</h3><p>We look for the provider’s native Incognito or Temporary indicator and block recognized send actions and chat requests until it is detected. This is a website integration, not a provider guarantee. Website changes can break detection. A signed-in verification is required for each provider before relying on it.</p></div>
    <div class="privacy-card"><h3>${icon('drive')} A local archive you can read and move.</h3><p>Text transcripts are saved as JSON files on this computer, with owner-only file permissions. They are not encrypted by just-chat. Each provider has its own local browser profile for sign-in. Your operating system or backup software may also copy these files.</p><p><code>${escape(state.archivePath)}</code></p><button class="text-button" data-action="folder">Open conversation folder ↗</button></div>
    <div class="privacy-card"><h3>${icon('reload')} Pick up a conversation in a fresh private session.</h3><p>Resume opens a new native private chat and offers to put your archived text into its composer. You add your next message and send. This sends the saved context to that provider again; it does not reopen a permanent cloud conversation. Long histories may exceed the provider’s input limit. Attachments, generated files, and tool state are not restored.</p></div>
    ${state.providers.map(p => `<div class="privacy-card provider-policy"><span class="provider-logo ${p.id}">${p.mark}</span><div class="policy-content"><h3>${escape(p.name)} · ${p.privateName}</h3><p>${escape(p.retention)}</p></div><button class="button" data-action="policy" data-provider="${p.id}">Provider policy ${icon('arrow-up-right')}</button></div>`).join('')}
    <div class="privacy-card"><h3>OpenRouter, APIs & CLI logins</h3><p>These do not start the consumer apps’ native private modes, so this version does not present them as Incognito providers. They need a separately configured API privacy policy before they can be added.</p></div>
  </section>`;
}

function archivePage() {
  if (!selectedRecord) return '<p class="history-empty">Open history to choose a conversation.</p>';
  const { title, messages, updatedAt } = selectedRecord;
  const p = provider(selectedRecord.provider);
  const saved = new Date(updatedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  return `<section class="transcript"><header class="transcript-heading">
    <div class="transcript-provider"><span aria-hidden="true">${p.mark}</span>${escape(p.name)}</div>
    <h2>${escape(title)}</h2>
    <p>Saved locally · ${saved} · ${messages.length} ${messages.length === 1 ? 'message' : 'messages'}</p>
    </header>
    <p class="transcript-note">${icon('lock')}<span>Resume opens a fresh ${p.privateName} chat. Saved text goes to ${escape(p.name)} when you prepare the context and send your next message.</span></p>
    ${messages.map(message => `<article class="transcript-turn"><h3>${message.role === 'user' ? 'You' : escape(p.name)}</h3><div class="transcript-text">${escape(message.content)}</div></article>`).join('')}
  </section>`;
}

const workspace = $('#workspace');
let lastBounds = '';
function measureProvider() {
  if (state?.screen !== 'provider' || !state.current) return;
  const { x, y, width, height } = workspace.getBoundingClientRect();
  const bounds = { x, y, width, height };
  const key = [state.current.id, x, y, width, height].join(',');
  if (key === lastBounds) return;
  lastBounds = key;
  window.justChat.setProviderBounds(state.current.id, bounds);
}
new ResizeObserver(measureProvider).observe(workspace);

function setOptions(open) {
  $('#chat-options').hidden = !open;
  for (const control of document.querySelectorAll('[data-action="options"]')) {
    control.setAttribute('aria-expanded', String(open));
  }
}

function render(next) {
  const active = next.screen === 'provider' && next.current;
  const archived = next.screen === 'archive' && selectedRecord;
  const key = [next.screen, active?.id || archived?.id || ''].join(':');
  const changed = key !== lastScreenKey;
  if (!signInForm.hidden && (changed || !active || active.verified)) closeSignIn();
  state = next;
  if (changed) {
    if ($('#rename-dialog').open && !archived) $('#rename-dialog').close();
    lastScreenKey = key;
    lastBounds = '';
    setOptions(false);
    $('#shell-notice').hidden = true;
    workspace.innerHTML = active ? '<p class="provider-loading">Opening the official provider…</p>'
      : next.screen === 'archive' ? archivePage() : next.screen === 'privacy' ? privacy() : home();
    workspace.scrollTop = 0;
  }
  sidebar();
  const p = active && provider(active.provider);
  $('#toolbar-title').textContent = active ? p.name : next.screen === 'archive' ? 'Local transcript' : next.screen === 'privacy' ? 'Privacy & settings' : 'Just Chat';
  const toolbar = $('.shell-actions');
  toolbar.querySelector('[data-action="return"]').hidden = !next.current || Boolean(active);
  toolbar.querySelector('[data-action="resume"]').hidden = !archived;
  toolbar.querySelector('[data-action="paste-link"]').hidden = !active || p.id !== 'claude' || active.verified;
  const prepare = toolbar.querySelector('[data-action="prepare"]');
  prepare.hidden = !active?.needsContext;
  prepare.disabled = !active?.verified;
  $('#session-status').hidden = !active;
  $('#archive-options').hidden = !archived;
  $('#session-options').hidden = !active;
  $('#transcript-options').hidden = !archived;
  if (active) {
    const label = active.verified ? `${p.privateName} detected` : 'Sending locked';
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
}

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled) return;
  const action = target.dataset.action;
  if (action === 'history') {
    setHistory($('#history').hidden);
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
    if (action === 'read') {
      selectedRecord = await invoke('read', { id: target.dataset.id });
      lastScreenKey = '';
      render(await invoke('screen', { screen: 'archive' }));
      workspace.focus();
    } else if (action === 'return') {
      render(await invoke('screen', { screen: 'provider' }));
      window.justChat.focusProvider();
    } else if (action === 'home' || action === 'privacy') {
      selectedRecord = null;
      render(await invoke('screen', { screen: action }));
      workspace.focus();
    } else if (action === 'new') {
      selectedRecord = null;
      render(await invoke('new', { provider: target.dataset.provider }));
      window.justChat.focusProvider();
    } else if (action === 'resume') {
      render(await invoke('resume', { id: selectedRecord.id }));
      window.justChat.focusProvider();
    } else if (action === 'paste-link') {
      setOptions(false);
      signInForm.hidden = false;
      $('#claude-link').focus();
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

signInForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || signInForm.hidden) return;
  const submit = signInForm.querySelector('[type="submit"]');
  busy = true;
  submit.disabled = true;
  $('#claude-link-error').textContent = '';
  try {
    await window.justChat.invoke('claude-sign-in', { id: state.current.id, url: $('#claude-link').value });
    closeSignIn();
  } catch (error) {
    $('#claude-link-error').textContent = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
    $('#claude-link').select();
  } finally {
    submit.disabled = false;
    busy = false;
  }
});
function cancelSignIn() {
  if (busy) return;
  closeSignIn();
  $('[data-action="paste-link"]')?.focus();
}
$('#cancel-sign-in').addEventListener('click', cancelSignIn);
signInForm.addEventListener('keydown', event => { if (event.key === 'Escape') cancelSignIn(); });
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
$('#search').addEventListener('input', event => { search = event.target.value; sidebar(); });
$('#dismiss-notice').addEventListener('click', () => {
  $('#shell-notice').hidden = true;
  $('#history-toggle').focus();
});
function shortcut(command) {
  if ($('#rename-dialog').open) return;
  if (command === 'search') setHistory(true);
  if (command === 'toolbar') $('#history-toggle').focus();
  if (command === 'new') $('#new-chat').click();
}
document.addEventListener('keydown', event => {
  if ($('#rename-dialog').open) return;
  if (event.key === 'F6' && state?.screen === 'provider') {
    event.preventDefault();
    window.justChat.focusProvider();
  } else if (event.key === 'Escape' && $('#history').contains(event.target)) {
    setHistory(false);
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
