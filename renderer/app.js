const icons = {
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
const button = (action, label, glyph, extra = '') => `<button class="button ${extra}" data-action="${action}">${glyph ? icon(glyph) : ''}${label}</button>`;

function toast(message, error = false) {
  if (!message) return;
  $('#toast').textContent = message;
  $('#toast').classList.toggle('error', error);
  $('#toast').hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { $('#toast').hidden = true; }, error ? 15000 : 9000);
}

async function invoke(action, payload) {
  try { return await window.justChat.invoke(action, payload); }
  catch (error) { toast(error.message.replace(/^Error invoking remote method '[^']+': Error: /, ''), true); throw error; }
}

function sidebar() {
  $('#chat-count').textContent = state.records.length;
  const records = state.records.filter(record => `${record.title} ${record.preview} ${provider(record.provider).name}`.toLowerCase().includes(search.toLowerCase()));
  $('#conversation-list').innerHTML = records.length ? records.map(record => {
    const p = provider(record.provider);
    const active = selectedRecord?.id === record.id && state.screen === 'archive' || state.current?.id === record.id && state.screen === 'provider';
    const date = new Date(record.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
    return `<button class="conversation ${active ? 'active' : ''}" data-action="read" data-id="${record.id}" title="${escape(record.title)}"><span class="chat-mark ${p.id}">${p.mark}</span><span class="chat-label"><strong>${escape(record.title)}</strong><small>${escape(p.name)} · ${date}</small></span></button>`;
  }).join('') : `<p class="empty-list">${search ? 'No conversations found.' : 'A fresh start.<br>Your conversations will appear here.'}</p>`;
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
    <div class="privacy-card appearance-card"><fieldset aria-describedby="appearance-help">
      <legend>Appearance</legend>
      <div class="appearance-options">${['System', 'Light', 'Dark'].map(label => `<label><input type="radio" name="appearance" value="${label.toLowerCase()}" ${state.appearance === label.toLowerCase() ? 'checked' : ''}><span>${label}</span></label>`).join('')}</div>
      <p id="appearance-help">System follows your device appearance. Provider websites and sign-in pages may use their own theme.</p>
    </fieldset></div>
    <div class="privacy-card privacy-important"><h3>${icon('shield')} Private mode does not mean zero provider retention.</h3><p>We look for the provider’s native Incognito or Temporary indicator and block recognized send actions and chat requests until it is detected. This is a website integration, not a provider guarantee. Website changes can break detection. A signed-in verification is required for each provider before relying on it.</p></div>
    <div class="privacy-card"><h3>${icon('drive')} A local archive you can read and move.</h3><p>Text transcripts are saved as JSON files on this computer, with owner-only file permissions. They are not encrypted by just-chat. Each provider has its own local browser profile for sign-in. Your operating system or backup software may also copy these files.</p><p><code>${escape(state.archivePath)}</code></p><button class="text-button" data-action="folder">Open conversation folder ↗</button></div>
    <div class="privacy-card"><h3>${icon('reload')} Pick up a conversation in a fresh private session.</h3><p>Resume opens a new native private chat and offers to put your archived text into its composer. You add your next message and send. This sends the saved context to that provider again; it does not reopen a permanent cloud conversation. Long histories may exceed the provider’s input limit. Attachments, generated files, and tool state are not restored.</p></div>
    ${state.providers.map(p => `<div class="privacy-card provider-policy"><span class="provider-logo ${p.id}">${p.mark}</span><div class="policy-content"><h3>${escape(p.name)} · ${p.privateName}</h3><p>${escape(p.retention)}</p></div><button class="button" data-action="policy" data-provider="${p.id}">Provider policy ${icon('arrow-up-right')}</button></div>`).join('')}
    <div class="privacy-card"><h3>OpenRouter, APIs & CLI logins</h3><p>These do not start the consumer apps’ native private modes, so this version does not present them as Incognito providers. They need a separately configured API privacy policy before they can be added.</p></div>
  </section>`;
}

function archivePage() {
  if (!selectedRecord) return '<div class="archive-empty">Select a local conversation to read it.</div>';
  const p = provider(selectedRecord.provider);
  return `<section class="archive-page"><div class="archive-meta"><span class="provider-logo ${p.id}">${p.mark}</span><span>${escape(p.name)}</span><span>·</span><span>${selectedRecord.messages.length} messages</span><span>·</span><span>Saved ${new Date(selectedRecord.updatedAt).toLocaleString()}</span></div>
    <div class="archive-note">${icon('ghost')}<span>This is your local copy. Resume starts a fresh ${p.privateName} chat. Its saved context is sent again when you send your next message.</span></div>
    ${selectedRecord.messages.map(message => `<article class="message ${message.role}"><div class="author">${icon(message.role === 'user' ? 'chat' : 'ghost')}${message.role === 'user' ? 'YOU' : escape(p.name).toUpperCase()}</div><div class="message-content">${escape(message.content)}</div></article>`).join('')}
  </section>`;
}

function render(next) {
  if (!signInForm.hidden && (next.screen !== 'provider' || next.current?.id !== state.current?.id || next.current?.verified)) closeSignIn();
  state = next;
  sidebar();
  const key = `${state.screen}:${selectedRecord?.id || ''}:${state.current?.id || ''}`;
  if (key !== lastScreenKey) {
    lastScreenKey = key;
    $('#workspace').innerHTML = state.screen === 'home' ? home() : state.screen === 'privacy' ? privacy() : state.screen === 'archive' ? archivePage() : '<div class="provider-placeholder">Opening the official provider…</div>';
    $('#workspace').scrollTop = 0;
  }
  let eyebrow = 'A CONVERSATION, WITHOUT THE CLUTTER';
  let title = 'Make yourself at home.';
  let actions = '';
  let footer = 'Your archive stays on this computer.';
  if (state.screen === 'provider' && state.current) {
    const current = state.current;
    const p = provider(current.provider);
    eyebrow = `OFFICIAL ${p.name.toUpperCase()} · ${p.privateName.toUpperCase()} MODE`;
    title = current.resumed ? 'Picking up where you left off.' : `A little time with ${p.name}.`;
    actions = `<span class="status-pill ${current.verified ? 'verified' : ''}" title="${escape(current.evidence)}"><i></i>${current.verified ? 'Private indicator detected' : 'Sending locked'}</span>`;
    if (p.id === 'claude' && !current.verified) actions += button('paste-link', 'Paste sign-in link', '');
    if (current.needsContext) actions += `<button class="button primary" data-action="prepare" ${current.verified ? '' : 'disabled'}>${icon('reload')}Prepare saved context</button>`;
    actions += `<button class="icon-button" data-action="check" title="Try enabling native private mode" aria-label="Check private mode">${icon('ghost')}</button><button class="icon-button" data-action="reload" title="Reload provider" aria-label="Reload provider">${icon('reload')}</button><button class="icon-button" data-action="session-help" title="Provider instructions" aria-label="Provider instructions">${icon('shield')}</button>`;
    footer = current.savedAt ? `Saved locally · ${new Date(current.savedAt).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })} · ${current.count} messages` : current.verified ? 'Private indicator detected. Text will be saved locally as you chat.' : p.instruction;
  } else if (state.screen === 'archive') {
    eyebrow = 'FROM YOUR LOCAL ARCHIVE'; title = selectedRecord?.title || 'Your conversations';
    if (selectedRecord) actions = `<button class="icon-button" data-action="rename" aria-label="Rename conversation" title="Rename">${icon('edit')}</button><button class="icon-button" data-action="export" aria-label="Export conversation" title="Export">${icon('download')}</button><button class="icon-button" data-action="delete" aria-label="Delete local conversation" title="Delete local copy">${icon('trash')}</button>${button('resume', 'Resume privately', 'arrow', 'primary')}`;
  } else if (state.screen === 'privacy') {
    eyebrow = 'LOCAL BY DESIGN. CLEAR ABOUT THE LIMITS.'; title = 'Privacy & providers'; actions = button('home', 'Back to conversations', 'back');
  }
  $('#toolbar-eyebrow').textContent = eyebrow;
  $('#toolbar-title').textContent = title;
  $('#toolbar-actions').innerHTML = actions;
  $('#footer-text').textContent = footer;
  const message = state.error || state.notice;
  if (!message) shownNotice = '';
  if (message && message !== shownNotice) { shownNotice = message; toast(message, Boolean(state.error)); }
}

document.addEventListener('click', async event => {
  const target = event.target.closest('[data-action]');
  if (!target || target.disabled || busy) return;
  const action = target.dataset.action;
  try {
    busy = true;
    if (action === 'read') {
      selectedRecord = await invoke('read', { id: target.dataset.id });
      lastScreenKey = '';
      render(await invoke('screen', { screen: 'archive' }));
    } else if (action === 'home' || action === 'privacy') {
      selectedRecord = null;
      render(await invoke('screen', { screen: action }));
    } else if (action === 'new') {
      selectedRecord = null;
      render(await invoke('new', { provider: target.dataset.provider }));
    } else if (action === 'resume') {
      render(await invoke('resume', { id: selectedRecord.id }));
    } else if (action === 'paste-link') {
      signInForm.hidden = false;
      $('#claude-link').focus();
    } else if (action === 'rename') {
      renameId = selectedRecord.id; $('#rename-input').value = selectedRecord.title;
      $('#rename-dialog').showModal(); $('#rename-input').select();
    } else if (action === 'delete') {
      const next = await invoke('delete', { id: selectedRecord.id });
      if (!next.records.some(record => record.id === selectedRecord.id)) { selectedRecord = null; lastScreenKey = ''; render(await invoke('screen', { screen: 'home' })); }
      else render(next);
    } else if (action === 'export') {
      render(await invoke('export', { id: selectedRecord.id }));
    } else if (action === 'session-help') {
      const p = provider(state.current.provider); toast(`${p.instruction} ${p.retention}`);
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
    lastScreenKey = ''; render(await invoke('state')); $('#rename-dialog').close();
  } catch {}
});
$('#rename-cancel').addEventListener('click', () => $('#rename-dialog').close());
$('#search').addEventListener('input', event => { search = event.target.value; sidebar(); });
$('#toast').addEventListener('click', () => { $('#toast').hidden = true; });
document.addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); $('#search').focus(); }
});
document.querySelectorAll('[data-icon]').forEach(node => { node.innerHTML = icon(node.dataset.icon); });
window.justChat.subscribe(render);
invoke('state').then(render).catch(() => {});
