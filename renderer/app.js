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
      <div class="appearance-options">${['System', 'Light', 'Dark'].map(label => `<label><input type="radio" name="appearance" value="${label.toLowerCase()}" ${state.appearance === label.toLowerCase() ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
      <p id="appearance-help">System follows your device appearance. Provider websites and sign-in pages may use their own theme.</p>
    </fieldset></div>
    <section id="settings-providers" aria-labelledby="settings-providers-title">
      <h3 class="settings-group-title" id="settings-providers-title" tabindex="-1">Providers</h3>
      ${renderProviderList(state.providers, state.setup.confirmed, { escape, icon }, true)}
    </section>
    <h3 class="settings-group-title">Privacy and storage</h3>
    <div class="privacy-details">
      <details><summary>Private mode and provider retention</summary>
        <p>Sign in directly on the official provider website. Just Chat blocks recognized sends until it detects the provider’s Incognito or Temporary indicator. Website changes can break detection. Check the indicator in your signed-in session.</p>
        <p>Each provider sets its own retention policy. Just Chat runs locally without analytics, cloud sync or an API relay.</p>
        ${state.providers.map(p => `<div class="provider-retention"><strong>${escape(p.name)}</strong><p>${escape(p.retention)}</p><button class="text-button" data-action="policy" data-provider="${escape(p.id)}">Read ${escape(p.name)} policy ↗</button></div>`).join('')}
        <p>OpenRouter, API and CLI logins use different privacy policies and cannot start these consumer apps’ native private modes.</p>
      </details>
      <details><summary>Local transcripts and archive folder</summary>
        <p>Just Chat saves unencrypted JSON transcripts on this computer with owner-only file permissions. Your operating system or backups may copy them. Each provider keeps its sign-in in a separate local browser profile.</p>
        <p><code>${escape(state.archivePath)}</code></p>
        <button class="text-button" data-action="folder">Open conversation folder ↗</button>
      </details>
      <details><summary>Resuming a saved conversation</summary>
        <p>Resume starts a fresh private chat. Choose Prepare saved context to place the transcript in the composer. Sending your next message sends that text to the provider again.</p>
        <p>Long conversations may exceed the provider’s input limit. The archive restores text only. Attachments, generated files and tool state stay outside the transcript.</p>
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
    <p class="transcript-note">${icon('lock')}<span>Resume opens a fresh ${p.privateName} chat. Saved text goes to ${escape(p.name)} when you prepare the context and send your next message.</span></p>
    ${messages.map(message => `<article class="transcript-turn"><h3>${message.role === 'user' ? 'You' : escape(p.name)}</h3><div class="transcript-text">${escape(message.content)}</div></article>`).join('')}
  </section>`;
}

const workspace = $('#workspace');
let lastBounds = '';
let authRegion = null;
function measureProvider() {
  const auth = state?.auth;
  const view = auth || (state?.screen === 'provider' && state.current);
  const region = auth ? authRegion : workspace;
  if (!view || !region) return;
  const { x, y, width, height } = region.getBoundingClientRect();
  const bounds = { x, y, width, height: signInDialog.open ? 0 : height };
  const key = [view.id, x, y, width, bounds.height].join(',');
  if (key === lastBounds) return;
  lastBounds = key;
  window.justChat.setProviderBounds(view.id, bounds);
}
const boundsObserver = new ResizeObserver(measureProvider);
boundsObserver.observe(workspace);
window.addEventListener('resize', measureProvider);

function setOptions(open) {
  $('#chat-options').hidden = !open;
  for (const control of document.querySelectorAll('[data-action="options"]')) {
    control.setAttribute('aria-expanded', String(open));
  }
}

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
    if (inSetup) {
      workspace.innerHTML = renderOnboarding({ ...next.setup, providers: next.providers, auth }, { escape, icon });
    } else {
      workspace.innerHTML = active ? '<p class="provider-loading">Opening the official provider…</p>'
        : next.screen === 'archive' ? archivePage() : next.screen === 'privacy' ? privacy() : home();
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

window.justChat.onHistoryVisibility(open => {
  historyOpen = open;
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
      window.justChat.focusProvider();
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
      window.justChat.focusProvider();
    } else if (action === 'resume') {
      render(await invoke('resume', { id: selectedRecord.id }));
      window.justChat.focusProvider();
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
    window.justChat.focusProvider();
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
