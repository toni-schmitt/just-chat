import { answerTags, sourceURL } from '../desktop/answer-format.js';

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

const copyIconSVG = '<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const checkIconSVG = '<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg>';
const chevronIconSVG = '<svg class="chat-icon composer-chevron" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
const effortIconSVG = '<svg class="chat-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h8m4 0h4M4 17h3m4 0h9"/><circle cx="14" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg>';

function copyButton(label, value) {
  const button = element('button', 'chat-link chat-copy');
  button.type = 'button';
  button.innerHTML = copyIconSVG + '<span></span>';
  button.querySelector('span').textContent = label;
  button.onclick = async () => {
    const span = button.querySelector('span');
    try {
      await navigator.clipboard.writeText(typeof value === 'function' ? value(button) : value);
      button.firstElementChild.outerHTML = checkIconSVG;
      span.textContent = 'Copied';
    } catch {
      span.textContent = 'Select text to copy';
    }
    clearTimeout(button._copyTimer);
    button._copyTimer = setTimeout(() => {
      button.firstElementChild.outerHTML = copyIconSVG;
      span.textContent = label;
    }, 1400);
  };
  return button;
}

export function answerBody(message, invoke) {
  const root = element('div', message.format ? 'answer-body' : 'transcript-text');
  if (!message.format) { root.textContent = message.content; return root; }
  const sources = new Map();
  function append(parent, item, math = false) {
    if (typeof item === 'string') { parent.append(item); return; }
    if (!answerTags.has(item.tag)) return;
    math ||= item.tag === 'math';
    const node = math ? document.createElementNS('http://www.w3.org/1998/Math/MathML', item.tag) : element(item.tag);
    for (const child of item.children) append(node, child, math);
    for (const attr of ['start', 'colspan', 'rowspan']) if (Number.isInteger(item[attr])) node.setAttribute(attr, item[attr]);
    if (item.tag === 'a' && sourceURL(item.href)) {
      node.href = item.href;
      if (item.citation) {
        node.className = 'chat-citation';
        sources.set(item.href, node);
      }
      node.onclick = event => { event.preventDefault(); void invoke('source', { url: item.href }).catch(() => {}); };
    }
    if (item.tag === 'pre') {
      const wrap = element('div', 'chat-code');
      const head = element('div', 'chat-code-head', item.children.find(child => child.tag === 'code')?.language || 'Code');
      head.append(copyButton('Copy code', button => button.closest('.chat-code').querySelector('pre').textContent)); wrap.append(head, node); parent.append(wrap);
    } else if (item.tag === 'table') {
      const wrap = element('div', 'chat-table'); wrap.append(node); parent.append(wrap);
    } else parent.append(node);
  }
  message.format.forEach(item => append(root, item));
  if (sources.size) {
    const details = element('details', 'chat-sources');
    details.append(element('summary', '', sources.size === 1 ? '1 source' : sources.size + ' sources'));
    const list = element('ul');
    for (const [href, citation] of sources) {
      const link = element('a', '', citation.textContent.trim() + ' · ' + new URL(href).hostname);
      link.href = href; link.onclick = citation.onclick;
      const row = element('li'); row.append(link); list.append(row);
    }
    details.append(list); root.append(details);
  }
  return root;
}

// Keep the streamed paragraph, selection and disclosure controls in place.
function patchBody(current, next) {
  if (current.isEqualNode(next)) return;
  if (current.nodeType !== next.nodeType || current.nodeName !== next.nodeName) {
    current.replaceWith(next); return;
  }
  if (current.nodeType === Node.TEXT_NODE) {
    if (current.data !== next.data) current.data = next.data;
    return;
  }
  for (const name of current.getAttributeNames()) {
    if (!next.hasAttribute(name) && !(current.localName === 'details' && name === 'open')) current.removeAttribute(name);
  }
  for (const attr of next.attributes) {
    if (current.getAttribute(attr.name) !== attr.value) current.setAttribute(attr.name, attr.value);
  }
  if (current.localName === 'button') { current.replaceWith(next); return; }
  if (next.onclick) current.onclick = next.onclick;
  const children = [...next.childNodes];
  children.forEach((child, index) => {
    const existing = current.childNodes[index];
    if (existing) patchBody(existing, child); else current.append(child);
  });
  while (current.childNodes.length > children.length) current.lastChild.remove();
}

export function chatPage() {
  return `<section class="unified-chat">
    <div class="chat-scroll"><div class="chat-thread"></div>
    <section class="live-panel" hidden><header><strong id="panel-title"></strong><button type="button" id="close-panel" class="shell-tool"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m5-5-5 5 5 5"/></svg>Back to conversation</button></header><div id="live-region"></div></section></div>
    <div class="typing-row" hidden><span class="typing-mark" aria-hidden="true">
      <svg class="typing-orb" viewBox="0 0 80 64"><circle cx="40" cy="27" r="18"/></svg>
      <svg viewBox="0 0 80 64"><ellipse cx="40" cy="36" rx="33" ry="6"/><path d="M16 46q24 8 48 0M24 54q16 4 32 0"/></svg></span>
      <span>Writing a reply</span>
      <time class="reply-timer"></time>
    </div>
    <span class="chat-sr" id="reply-state" role="status"></span>
    <div class="chat-bottom"><p id="chat-status" role="status"></p><button type="button" class="chat-link" id="edit-missing" hidden>Edit message</button><button type="button" class="chat-link" id="recover-chat" hidden>Open provider setup</button>
    <div class="composer-menu" role="menu" hidden></div>
    <form class="chat-composer"><textarea id="chat-draft" rows="2" aria-label="Message"></textarea><div class="composer-bar"><button class="send-chat" type="submit" aria-label="Send message" title="Send message">↑</button><div class="composer-controls" hidden></div></div></form></div>
    </section>`;
}

// Drafts belong to the active provider session, including trips to Settings or History.
export function createChat(invoke) {
  let draft = '', prepared = false, currentId, sessionId, pending = false, chat, provider, mounted;
  let rendered = [], timer, lastTurn = '', quietAt = 0, waitingAt = 0, composerMissingAt = 0, wasGenerating = false;
  let restored = '', failedText = '', editedMissing = '', writing = false;
  let echo, echoIndex;
  const activities = new Map();
  let activeActivity, replyClock;
  let openMenu = null, controlBusy = false, menuSeq = 0, controlsSig = '', pendingControlFocus = '';
  const optionsCache = new Map();

  function stopReplyClock() {
    clearInterval(replyClock);
    replyClock = undefined;
  }

  function updateReplyClock(clock, busy) {
    if (!busy) {
      stopReplyClock();
      if (clock.textContent) clock.textContent = '';
    } else if (replyClock === undefined) {
      const started = performance.now();
      const tick = () => {
        const seconds = Math.floor((performance.now() - started) / 1000);
        clock.textContent = Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
      };
      tick();
      replyClock = setInterval(tick, 1000);
    }
  }

  function stopActivity(keep) {
    if (!activeActivity) return;
    const { promptIndex, row, label, tasks } = activeActivity;
    if (keep && (provider.id === 'claude' || tasks.children.length > 0)) {
      label.textContent = 'Reply complete';
      label.removeAttribute('title');
      row.classList.remove('active');
    } else {
      row.remove();
      activities.delete(promptIndex);
    }
    activeActivity = undefined;
  }
  function updateActivity(thread, turns, displayed, busy) {
    const promptIndex = displayed.findLastIndex(message => message.role === 'user');
    if (activeActivity && (activeActivity.promptIndex !== promptIndex || !busy)) {
      stopActivity(displayed[activeActivity.promptIndex + 1]?.role === 'assistant');
    }
    const wantsRow = provider.id === 'claude' ? (promptIndex >= 0 || chat.generating) : Boolean(chat.activity);
    if (busy && !activeActivity && wantsRow) {
      activeActivity = activities.get(promptIndex);
      if (activeActivity) {
        const { label, tasks } = activeActivity;
        label.textContent = tasks.lastElementChild?.textContent || '';
      } else {
        const row = element('details', 'reply-activity');
        const summary = element('summary');
        const label = element('span', 'current-task');
        const indicator = element('span', 'activity-indicator');
        indicator.setAttribute('aria-hidden', 'true');
        const chevron = element('i');
        indicator.append(chevron);
        const tasks = element('ul');
        summary.setAttribute('aria-disabled', 'true');
        summary.tabIndex = -1;
        summary.onclick = event => { if (!tasks.children.length) event.preventDefault(); };
        summary.append(label, indicator);
        row.append(summary, tasks);
        activeActivity = { promptIndex, row, label, tasks };
        activities.set(promptIndex, activeActivity);
      }
      activeActivity.row.classList.add('active');
    }
    if (activeActivity && chat.activity) {
      const { label, tasks } = activeActivity;
      if (label.textContent !== chat.activity) {
        label.textContent = label.title = chat.activity;
        tasks.append(element('li', '', chat.activity));
        if (tasks.children.length > 8) tasks.firstElementChild.remove();
        tasks.previousElementSibling.removeAttribute('aria-disabled');
        tasks.previousElementSibling.removeAttribute('tabindex');
      }
    }
    for (const [index, { row }] of activities) {
      const next = turns[index + 1] || null;
      if (row.parentElement !== thread || row.nextElementSibling !== next) thread.insertBefore(row, next);
    }
    return activeActivity?.row || null;
  }
  function restore(text) {
    draft = text;
    if (mounted?.isConnected) {
      const input = mounted.querySelector('textarea');
      input.value = draft; input.focus(); syncSend();
    }
  }
  async function panel(mode, key) {
    closeControlMenu();
    try {
      await invoke('panel', { id: currentId, mode, key });
      if (mode) mounted.querySelector('#close-panel').focus();
      else mounted.querySelector('textarea').focus();
    } catch {}
  }

  function closeControlMenu(restoreFocus = false) {
    if (!openMenu) return;
    const trigger = openMenu.button;
    openMenu = null;
    const menu = mounted?.querySelector('.composer-menu');
    if (menu) { menu.hidden = true; menu.replaceChildren(); }
    if (trigger?.isConnected) {
      trigger.setAttribute('aria-expanded', 'false');
      if (restoreFocus) trigger.focus();
    }
  }
  function positionControlMenu(menu, button) {
    const bottom = mounted?.querySelector('.chat-bottom');
    if (!bottom || !button?.isConnected) return;
    const bRect = bottom.getBoundingClientRect();
    const tRect = button.getBoundingClientRect();
    const maxLeft = Math.max(0, bRect.width - 260);
    const left = Math.min(maxLeft, Math.max(0, tRect.left - bRect.left));
    menu.style.left = left + 'px';
    menu.style.bottom = Math.max(48, Math.round(bRect.bottom - tRect.top + 8)) + 'px';
  }
  function paintMenuOptions(menu, kind, options, loading = false) {
    const activeEl = menu.contains(document.activeElement) ? document.activeElement.closest('.composer-option') : null;
    const focusedLabel = activeEl?.dataset.optionLabel || '';
    menu.replaceChildren();
    if (loading && !options.length) {
      menu.append(element('div', 'composer-menu-empty', 'Loading options…'));
      return;
    }
    if (!options.length) {
      menu.append(element('div', 'composer-menu-empty', 'No other options available'));
      return;
    }
    let restoreTarget = null;
    for (const option of options) {
      const btn = element('button', 'composer-option');
      btn.type = 'button';
      btn.dataset.optionLabel = option.label;
      btn.setAttribute('role', 'menuitemradio');
      btn.setAttribute('aria-checked', String(Boolean(option.selected)));
      btn.disabled = Boolean(option.disabled);
      const copy = element('span', 'composer-option-copy');
      copy.append(element('span', 'composer-option-label', option.label));
      if (option.description) copy.append(element('span', 'composer-option-desc', option.description));
      btn.append(copy);
      if (option.selected) {
        const check = element('span', 'composer-option-check');
        check.setAttribute('aria-hidden', 'true');
        check.innerHTML = checkIconSVG;
        btn.append(check);
      }
      btn.onclick = () => { void chooseControl(kind, option.label, true); };
      if (focusedLabel && option.label === focusedLabel && !btn.disabled) restoreTarget = btn;
      menu.append(btn);
    }
    if (focusedLabel) (restoreTarget || menu.querySelector('.composer-option:not(:disabled)'))?.focus();
  }
  async function chooseControl(kind, label, restoreTriggerFocus = false) {
    const id = currentId, session = sessionId;
    if (restoreTriggerFocus) pendingControlFocus = kind;
    closeControlMenu();
    controlBusy = true;
    controlsSig = '';
    if (chat && provider) renderControls(mounted, Boolean(chat.panel && ['recovery','result','file'].includes(chat.panel)));
    try {
      await invoke('control-select', { id, kind, label });
      if (session === sessionId) optionsCache.clear();
    } catch {} finally {
      if (session === sessionId) {
        controlBusy = false;
        controlsSig = '';
        if (chat && provider) update(chat, provider);
        if (pendingControlFocus === kind) {
          pendingControlFocus = '';
          mounted?.querySelector(`.composer-pill[data-control-kind="${kind}"]:not(:disabled)`)?.focus();
        }
      }
    }
  }
  async function toggleControlMenu(kind, button) {
    if (openMenu?.kind === kind) { closeControlMenu(); return; }
    closeControlMenu();
    const menu = mounted?.querySelector('.composer-menu');
    if (!menu) return;
    const seq = ++menuSeq;
    const id = currentId, session = sessionId;
    openMenu = { kind, button, seq };
    button.setAttribute('aria-expanded', 'true');
    menu.setAttribute('aria-label', kind === 'model' ? 'Choose model' : 'Choose thinking effort');
    const cached = optionsCache.get(kind) || [];
    paintMenuOptions(menu, kind, cached, true);
    menu.hidden = false;
    positionControlMenu(menu, button);
    try {
      const result = await invoke('control-options', { id, kind });
      if (session !== sessionId || openMenu?.seq !== seq) return;
      const options = Array.isArray(result?.options) ? result.options : [];
      optionsCache.set(kind, options);
      paintMenuOptions(menu, kind, options, false);
      positionControlMenu(menu, button);
    } catch {
      if (session === sessionId && openMenu?.seq === seq) closeControlMenu();
    }
  }
  function renderControls(root, separate) {
    const host = root.querySelector('.composer-controls');
    if (!host) return;
    const list = Array.isArray(chat.controls) && chat.verified && !separate ? chat.controls : [];
    const locked = pending || writing || chat.sending || chat.generating || !chat.verified || controlBusy || separate;
    if (locked || !list.some(item => item.kind === openMenu?.kind)) closeControlMenu();
    const sig = JSON.stringify([list, locked, openMenu?.kind || '', controlBusy]);
    if (sig === controlsSig) return;
    controlsSig = sig;
    host.hidden = !list.length;
    host.replaceChildren();
    for (const control of list) {
      const btn = element('button', 'composer-pill');
      btn.type = 'button';
      btn.dataset.controlKind = control.kind;
      btn.disabled = locked || Boolean(control.disabled);
      const labelPrefix = control.kind === 'model' ? 'Model' : 'Thinking';
      btn.setAttribute('aria-label', `${labelPrefix}: ${control.label}`);
      btn.title = `${labelPrefix}: ${control.label}`;
      if (control.kind === 'effort') {
        const ico = element('span', 'composer-pill-icon');
        ico.setAttribute('aria-hidden', 'true');
        ico.innerHTML = effortIconSVG;
        btn.append(ico);
      }
      btn.append(element('span', 'composer-pill-label', control.label));
      if (control.controlType === 'toggle') {
        btn.setAttribute('aria-pressed', String(Boolean(control.active)));
        btn.onclick = () => { void chooseControl(control.kind, control.label); };
      } else {
        btn.setAttribute('aria-haspopup', 'menu');
        const isOpen = openMenu?.kind === control.kind;
        btn.setAttribute('aria-expanded', String(isOpen));
        if (isOpen) openMenu.button = btn;
        const chev = element('span', 'composer-pill-icon');
        chev.setAttribute('aria-hidden', 'true');
        chev.innerHTML = chevronIconSVG;
        btn.append(chev);
        btn.onclick = () => { void toggleControlMenu(control.kind, btn); };
      }
      host.append(btn);
    }
  }

  function update(chatState, currentProvider) {
    chat = chatState; provider = currentProvider;
    const root = document.querySelector('.unified-chat');
    if (!root) return;
    const input = root.querySelector('textarea'), form = root.querySelector('form'), scroll = root.querySelector('.chat-scroll');
    if (sessionId !== chat.sessionId) {
      root.querySelector('.chat-thread').replaceChildren(); rendered = []; scroll.scrollTop = 0;
      sessionId = chat.sessionId; currentId = chat.id; draft = ''; pending = false; prepared = false;
      lastTurn = ''; quietAt = waitingAt = composerMissingAt = 0; wasGenerating = false; echo=null; editedMissing = restored = failedText = '';
      closeControlMenu(); optionsCache.clear(); controlBusy = false; controlsSig = ''; pendingControlFocus = '';
      stopReplyClock();
      stopActivity(false);
      activities.clear();
    }
    if (chat.preparedPrefix && !prepared) { draft = chat.preparedPrefix + draft; prepared = true; }
    if (root !== mounted) {
      stopReplyClock();
      mounted = root; rendered = []; controlsSig = '';
      document.addEventListener('pointerdown', event => {
        if (!openMenu || !mounted?.isConnected) return;
        const target = event.target;
        if (mounted.querySelector('.composer-menu')?.contains(target) || target?.closest?.('.composer-pill')) return;
        closeControlMenu();
      });
      document.addEventListener('keydown', event => {
        if (!openMenu || !mounted?.isConnected) return;
        const menu = mounted.querySelector('.composer-menu');
        if (event.key === 'Escape') { event.preventDefault(); closeControlMenu(true); return; }
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          if (!menu?.contains(document.activeElement) && document.activeElement !== openMenu.button) return;
          const items = [...(menu?.querySelectorAll('.composer-option:not(:disabled)') || [])];
          if (!items.length) return;
          event.preventDefault();
          const idx = items.indexOf(document.activeElement);
          const next = idx < 0 ? (event.key === 'ArrowDown' ? 0 : items.length - 1)
            : (idx + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
          items[next].focus();
        }
      });
      input.oninput = () => { draft = input.value; restored = ''; syncSend(); };
      input.onkeydown = event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); form.requestSubmit(); }
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (form.querySelector('button').disabled) return;
        closeControlMenu();
        const sent = draft, id = currentId, session = sessionId;
        echoIndex=chat.messages.length;
        echo=!(chat.missingMessage===sent && chat.messages.at(-1)?.content===sent) && {role:'user',content:sent};
        pending = true; input.value = draft = ''; editedMissing = restored = failedText = '';
        input.focus({ preventScroll: true });
        update(chat, provider);
        try { await window.justChat.invoke('send', { id, text: sent }); }
        catch (error) {
          if (session === sessionId) {
            echo=null;
            if (draft) failedText = sent;
            else restore(sent);
            restored = error.message.replace(/^Error invoking remote method '[^']+': Error: /, '');
          }
        } finally {
          if (session === sessionId) { pending = false; update(chat, provider); }
        }
      };
      root.querySelector('#edit-missing').onclick = async event => {
        const value = failedText || chat.missingMessage;
        if (!value) return;
        if (draft) {
          try { await navigator.clipboard.writeText(value); event.target.textContent = 'Copied'; }
          catch { event.target.textContent = 'Copy failed. Try again'; }
        } else {
          editedMissing = chat.missingMessage; failedText = '';
          restore(value); update(chat, provider);
        }
      };
      root.querySelector('#recover-chat').onclick = () => panel('recovery');
      root.querySelector('#close-panel').onclick = () => panel('');
    }
    const previousCount = rendered.length;
    const atBottom=scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<2;
    let newestPrompt, contentChanged = false;
    const thread = root.querySelector('.chat-thread');
    const turns = [...thread.children].filter(node => node.classList.contains('chat-turn'));
    if(chat.messages.length>echoIndex || chat.missingMessage || chat.deliveryIssue) echo=null;
    const displayed=echo ? [...chat.messages,echo] : chat.messages;
    if (!displayed.length) {
      if (!thread.querySelector('.chat-empty')) {
        turns.length = 0;
        const empty = element('div', 'chat-empty');
        const mark = element('img'); mark.src = '../assets/stillpoint.svg'; mark.alt = '';
        empty.append(mark, element('h2', '', 'Chat with ' + provider.name)); thread.replaceChildren(empty); rendered = [];
      }
    } else {
      thread.querySelector('.chat-empty')?.remove();
      displayed.forEach((message, i) => {
        const key = chat.liveKeys?.[i];
        const signature = JSON.stringify([message, key]);
        if (rendered[i] === signature) return;
        contentChanged = true;
        const turn = element('article', 'chat-turn ' + message.role);
        turn.setAttribute('aria-label', message.role === 'user' ? 'You' : 'Reply');
        const body = answerBody(message, invoke);
        const actions = element('div', 'answer-actions');
        if (message.hasLiveResult && key) {
          const slot = element('div', 'inline-result');
          slot.dataset.key = key;
          slot.tabIndex = 0;
          slot.setAttribute('role', 'group');
          slot.setAttribute('aria-label', 'Interactive result');
          slot.onkeydown = event => {
            if (event.target === slot && (event.key === 'Enter' || event.key === ' ')) {
              event.preventDefault(); slot.dispatchEvent(new Event('activate-result', { bubbles: true }));
            }
          };
          const activate = element('button', 'chat-link', 'Show controls');
          activate.onclick = () => slot.dispatchEvent(new Event('activate-result', { bubbles: true }));
          slot.append(body, activate); turn.append(slot);
        } else {
          turn.append(body);
          if (message.hasLiveResult && i<chat.baselineCount) actions.append(element('span', 'chat-link', 'Interactive controls are unavailable in this saved reply.'));
        }
        if (key && message.role === 'assistant') {
          const original = element('button', 'chat-link', 'View original answer');
          original.classList.toggle('partial-original',Boolean(message.hasLiveResult));
          original.onclick = () => panel('result', key); actions.append(original);
        }
        if (message.role === 'assistant') {
          actions.append(copyButton('Copy answer', message.content)); turn.append(actions);
        }
        const previous = turns[i];
        if (previous && previous.className === turn.className) {
          const oldSlot = previous.querySelector('.inline-result'), newSlot = turn.querySelector('.inline-result');
          const oldBody = previous.querySelector('.answer-body,.transcript-text');
          // The provider may replace the streaming node with a new final node.
          // Keep the displayed card in this turn until that node supplies its layout.
          const hasWidget = Boolean(chat.verified && oldSlot?.querySelector('.widget-content'));
          const awaitingSource = hasWidget && !newSlot && message.role === 'assistant' && !oldSlot.expiredLayout;
          if (awaitingSource && !oldSlot.rebindTimer && !chat.generating && key && !message.hasLiveResult) {
            oldSlot.rebindTimer = setTimeout(() => {
              if (oldSlot.isConnected && !chat.messages[i]?.hasLiveResult) {
                oldSlot.expiredLayout = true;
                rendered[i] = null; update(chat,provider);
              }
            },1500);
          } else if (hasWidget && newSlot) {
            clearTimeout(oldSlot.rebindTimer); oldSlot.rebindTimer = null;
          }
          if ((!oldSlot && !newSlot) || (oldSlot && newSlot && (hasWidget || oldSlot.dataset.key === key)) || awaitingSource) {
            if (newSlot && oldSlot.dataset.key !== key) oldSlot.dataset.key = key;
            patchBody(oldBody, body);
            const existing = previous.querySelector('.answer-actions');
            if (existing) existing.replaceWith(actions);
          } else previous.replaceChildren(...turn.childNodes);
        } else {
          if (previous) previous.replaceWith(turn);
          else thread.append(turn);
          turns[i] = turn;
        }
        if (i >= previousCount && message.role === 'user') newestPrompt = turns[i];
        rendered[i] = signature;
      });
      for (const turn of turns.splice(displayed.length)) turn.remove();
      rendered.length = displayed.length;
    }
    const separate = ['recovery','result','file'].includes(chat.panel);
    root.querySelector('.chat-bottom').hidden = separate;
    thread.hidden = separate;
    scroll.classList.toggle('panel-open', separate);
    root.querySelector('.live-panel').hidden = !separate;
    root.querySelector('#panel-title').textContent = chat.panel === 'recovery' ? provider.name + ' setup' : chat.fileTitle || 'Original answer';
    const checkingSend=!chat.verified && (pending || chat.sending || chat.checkingAfterSend) && !chat.deliveryIssue && !chat.missingMessage;
    const empty = thread.querySelector('.chat-empty');
    if (empty) empty.hidden = Boolean(pending || chat.sending || chat.missingMessage);
    const last = chat.messages.at(-1);
    const signature = JSON.stringify([chat.count, last?.content]);
    const now = Date.now();
    if (signature !== lastTurn) {
      const streaming = chat.generating || pending || chat.sending || waitingAt || now < quietAt;
      if (provider.id !== 'claude') quietAt = lastTurn && last?.role === 'assistant' && streaming ? now + 1800 : 0;
      lastTurn = signature;
      waitingAt = last?.role === 'user' ? now : 0;
    }
    if (provider.id === 'claude' && chat.generating) quietAt = 0;
    if (wasGenerating && !chat.generating) quietAt = provider.id === 'claude' && activeActivity ? now + 400 : 0;
    wasGenerating = chat.generating;
    // A saved user turn can be the last item before a resumed chat sends its first message.
    const limited = Boolean(chat.usageLimit) && !chat.generating;
    if (limited) { waitingAt = 0; quietAt = 0; }
    const waiting = !limited && waitingAt && (!chat.resumed || chat.contextReady && !chat.preparedPrefix);
    const stalled = waiting && !chat.generating && !chat.sending && !pending && now >= waitingAt + 90000;
    const busy = (chat.verified || checkingSend) && !chat.deliveryIssue && !chat.missingMessage && !restored && !limited
      && (pending || chat.sending || chat.generating || (waiting && !stalled) || now < quietAt);
    const missingComposerIdle = chat.verified && !chat.composerReady && !chat.loading && !busy && !checkingSend;
    if (missingComposerIdle) composerMissingAt ||= now;
    else composerMissingAt = 0;
    const composerLost = Boolean(composerMissingAt && now >= composerMissingAt + 1500);
    root.querySelector('#recover-chat').hidden = chat.loading || checkingSend || separate || (chat.verified && !composerLost);
    const typing = !separate && busy;
    const activity = updateActivity(thread, turns, displayed, busy);
    const dots = root.querySelector('.typing-row');
    const announcement = root.querySelector('#reply-state');
    dots.hidden = !typing;
    updateReplyClock(dots.querySelector('.reply-timer'), busy);
    const label = typing ? 'Writing a reply' : chat.verified && !chat.deliveryIssue && last?.role === 'assistant' ? 'Reply complete' : '';
    if (announcement.textContent !== label) announcement.textContent = label;
    writing = Boolean(typing);
    thread.classList.toggle('writing', writing);
    clearTimeout(timer);
    const deadlines = [waiting && !stalled ? waitingAt + 90000 : 0, quietAt, composerMissingAt && !composerLost ? composerMissingAt + 1500 : 0].filter(d => d > now);
    if (deadlines.length) timer = setTimeout(() => { if (mounted.isConnected) update(chat, provider); }, Math.min(...deadlines) - now + 1);
    const missing = chat.missingMessage && chat.missingMessage !== editedMissing;
    root.querySelector('#edit-missing').hidden = !missing && !failedText;
    const statusText = chat.deliveryIssue || restored || (chat.usageLimit ? chat.usageLimit
      : missing ? 'Your message hasn’t appeared in this chat yet.'
      : chat.loading ? 'Opening private chat…' : !chat.verified && !checkingSend ? 'Turn on private mode to send a message.'
      : composerLost ? 'Just Chat couldn’t find the message box. Open provider setup to check.'
      : chat.needsContext ? 'Add your saved messages to continue.' : !chat.composerReady && !displayed.length ? 'Opening the message box…'
      : stalled ? 'No reply yet.' : '');
    const statusEl = root.querySelector('#chat-status');
    statusEl.textContent = statusText;
    statusEl.dataset.tone = chat.usageLimit && (statusText === chat.usageLimit || statusText === chat.deliveryIssue) ? 'limit' : '';
    input.placeholder = 'Message ' + provider.name + '…';
    if (input.value !== draft) input.value = draft;
    renderControls(root, separate);
    syncSend();
    if (newestPrompt && !separate && !root.closest('[hidden]')) {
      const distance = (activity || newestPrompt).getBoundingClientRect().bottom - scroll.getBoundingClientRect().bottom;
      if (distance > 0) scroll.scrollTop += distance + 16;
    } else if(atBottom && !separate && !root.closest('[hidden]') &&
      (provider.id !== 'claude' || contentChanged && !turns.at(-1)?.querySelector('.inline-result')) &&
      (chat.generating || writing || quietAt>now)) scroll.scrollTop=scroll.scrollHeight;
  }
  function syncSend() {
    if (!mounted) return;
    mounted.querySelector('#edit-missing').textContent = draft ? 'Copy message' : 'Edit message';
    mounted.querySelector('.send-chat').disabled = pending || writing || chat.sending || chat.generating || !chat.verified || !chat.composerReady || chat.needsContext || !draft.trim() || ['result','recovery','file'].includes(chat.panel);
  }
  return { update };
}
