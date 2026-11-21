import { answerTags } from './answer-format.js';
import { readAnswer } from './provider-answer.js';
// This function is bundled into a sandboxed preload. Keep it self-contained.
// A launch URL is a hint, never proof of private mode.
export function createAdapter(provider, doc, win) {
  const baseMessages = '[data-message-author-role], [data-message-role], [data-testid="user-message"], [data-testid="assistant-message"], .font-user-message, .font-claude-message, [data-testid="user-message-content"], [data-testid="assistant-message-content"], [data-message-author="assistant"], [data-message-author="user"]';
  const chatgptTurns = '[data-user-message-bubble], [data-response-body], [data-dil-response], [data-markdown-text-style], .thread-scroll-container .bg-user-message, .thread-scroll-container [data-turn="assistant"], .thread-scroll-container .markdown, [data-turn="user"], [data-turn="assistant"]';
  const messageSelector = provider === 'chatgpt' ? baseMessages + ', ' + chatgptTurns : baseMessages;
  const text = node => (node.innerText ?? node.textContent ?? '').trim();
  const visible = node => {
    if (node.closest('[hidden], [aria-hidden="true"]')) return false;
    if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
    const style = win.getComputedStyle?.(node);
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  };
  const chrome = node => !node.closest(`${messageSelector}, article[data-testid^="conversation-turn"], [contenteditable="true"], textarea, [role="dialog"]`);
  const all = selector => [...doc.querySelectorAll(selector)].filter(visible);
  const composer = () => all(provider === 'chatgpt'
    ? '#prompt-textarea, textarea[data-testid="prompt-textarea"], textarea#pending-home-input, form .ProseMirror[contenteditable="true"]'
    : provider === 'claude'
      ? '[contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"], [data-testid="chat-input"][contenteditable="true"], fieldset textarea[placeholder]'
      : 'textarea[placeholder], [contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"]')[0];

  const deferredAnnouncements = new WeakSet();
  function announcementButton() {
    if (provider !== 'mistral' || !['/work/temporary-chat','/incognito'].includes(win.location?.pathname.replace(/\/$/,''))) return;
    for (const dialog of all('dialog[open],[role="dialog"],[aria-modal="true"]')) {
      if (dialog.closest(messageSelector) || !text(dialog).includes('New Connectors, powered by MCP')) continue;
      const buttons=[...dialog.querySelectorAll('button')].filter(visible);
      if (buttons.some(button=>text(button)==='View Connectors')) {
        const later=buttons.find(button=>text(button)==='Later');
        if (later) return later;
      }
    }
  }
  function deferAnnouncement() {
    const later=announcementButton();
    if (later && !later.disabled && !deferredAnnouncements.has(later)) {
      deferredAnnouncements.add(later);
      later.click();
    }
  }
  function privateState() {
    if (provider === 'mistral') {
      // Vibe renders a native exit link only while its Temporary Chat is active.
      const route = win.location?.pathname.replace(/\/$/, '');
      const onTemporaryRoute = route === '/work/temporary-chat' || route === '/incognito';
      const exit = onTemporaryRoute && all('a[href][aria-label]').find(link =>
        chrome(link) && !link.closest('[role="menu"], [role="menuitem"]')
        && /^exit (?:temporary chat|incognito(?: chat)?)$/i.test(link.getAttribute('aria-label')));
      return exit && !announcementButton()
        ? { verified: true, evidence: exit.getAttribute('aria-label') }
        : { verified: false, evidence: 'Waiting for Mistral’s Temporary Chat controls' };
    }
    const privateWord = provider === 'claude' ? 'incognito' : 'temporary';
    const exactLabel = provider === 'claude' ? /^incognito chat$/i : /^temporary chat$/i;
    const controls = all('button, [role="switch"], [role="checkbox"]').filter(chrome);
    for (const control of controls) {
      const label = `${control.getAttribute('aria-label') || ''} ${control.getAttribute('title') || ''} ${text(control)}`.trim();
      if (!new RegExp(`\\b${privateWord}\\b`, 'i').test(label)) continue;
      if (control.getAttribute('aria-pressed') === 'true' || control.getAttribute('aria-checked') === 'true' || control.getAttribute('data-state') === 'on') {
        return { verified: true, evidence: `${privateWord} control is enabled` };
      }
      if (new RegExp(`^(turn off|disable|exit) ${privateWord}( chat| mode)?$`, 'i').test(control.getAttribute('aria-label') || '')) {
        return { verified: true, evidence: `Native ${privateWord} mode control` };
      }
    }
    // Restrict label detection to UI landmarks, outside the conversation, so a
    // user/model message containing "Incognito chat" cannot unlock sending.
    const labels = all('header *, nav *, [role="banner"] *, h1, [data-testid="incognito-chat-label"], [data-testid="temporary-chat-label"]');
    for (const label of labels) {
      if (chrome(label) && exactLabel.test(text(label)) && !label.closest('button, [role="menu"], [role="menuitem"]')) {
        return { verified: true, evidence: text(label) };
      }
    }
    return { verified: false, evidence: 'Waiting for a native private-mode indicator' };
  }

  function enablePrivate() {
    deferAnnouncement();
    if (privateState().verified) return true;
    if (announcementButton()) return false;
    const word = provider === 'claude' ? 'incognito' : 'temporary';
    const controls = all('button, [role="switch"], [role="menuitem"]').filter(chrome);
    const target = controls.find(control => {
      const label = (control.getAttribute('aria-label') || control.getAttribute('title') || text(control)).trim();
      return new RegExp(`^(start|enable|turn on|new|toggle) (an? )?${word}( chat| mode)?$`, 'i').test(label)
        || (new RegExp(`^${word}( chat)?$`, 'i').test(label) && (control.getAttribute('aria-pressed') === 'false' || control.getAttribute('aria-checked') === 'false'));
    });
    target?.click();
    return Boolean(target);
  }

  const keys = new WeakMap();
  let sequence = 0;
  let liveNodes = new Map();
  const documentKey = win.crypto?.randomUUID?.() || String(Math.random());
  function nodeKey(node) {
    if (!keys.has(node)) keys.set(node, documentKey + '-' + ++sequence);
    return keys.get(node);
  }
  function turnKey(node, role) {
    const message = node.closest('[data-message-id]') || node.querySelector('[data-message-author-role][data-message-id]');
    const turn = node.closest('[data-turn-id],article[data-testid^="conversation-turn-"]');
    const turnId = turn?.getAttribute('data-turn-id') ||
      turn?.getAttribute('data-testid')?.match(/^conversation-turn-[0-9]+$/)?.[0];
    const native = provider === 'chatgpt' && turnId || message?.getAttribute('data-message-id') || turnId;
    return native ? documentKey + '/' + role + '/' + native : nodeKey(node);
  }
  const widgetSelector = 'iframe,canvas,video,audio,img,form,input,select,[role="tablist"],[role="switch"],[data-testid*="artifact" i]';
  const fileSelector='[data-testid*="file-card"],[data-testid*="artifact"],a[href],button,[role="button"],[tabindex],[class*="cursor-pointer"]';
  const proseSelector='.markdown,.prose,.standard-markdown,.progressive-markdown,[data-markdown-text-style],[data-testid="message-content"]';
  const claudeStatusSelector=provider==='claude' ? '[data-cds="TurnStatus"]' : '';
  const puaGlyph=/^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]$/u;
  const replyActionPattern=/^(?:copy (?:answer|response|message|text|markdown|to clipboard)|read aloud|listen|retry|regenerate|rewrite|try again|switch model|change model|good response|bad response|thumbs? (?:up|down)|give (?:positive|negative) feedback|(?:not )?helpful|like|dislike|report(?: issue)?|share(?: message| link)?|more (?:actions|options)|edit(?: message)?|branch(?: in new chat)?|continue generating)\b/i;
  const progressPattern=/^(?:thinking\b|thought for \d+|reasoned for \d+|reasoning\b|searching\b|searched \d+|analyzing\b|analyzed\b|(?:read|created|used|ran|running|creating|reading|publishing|writing|browsing|checking|viewing) (?:a |an |\d+ |the )?.*(?:file|tool|command|artifact|source|site|page|web|code))|\b\d+\s*(?:m(?:\s*\d+s)?|s)\s*[⌄⌃]?$/i;
  const diagramControlPattern=/^(?:code view|preview|expand preview|full\s?screen|zoom)/i;
  function claudeStatus() {
    if (!claudeStatusSelector) return;
    const userSelector='[data-message-author-role="user"],[data-message-role="user"],[data-message-author="user"],[data-testid^="user-message"],.font-user-message';
    const messages=all(messageSelector).filter(node=>!node.parentElement?.closest(messageSelector));
    for (const node of messages.reverse()) {
      if (node.matches(userSelector)) break;
      const groups=node.querySelectorAll(claudeStatusSelector+'[data-state="busy"]');
      if (groups.length) return groups[groups.length-1];
    }
  }
  function claudeActivity(group=claudeStatus()) {
    if (!group) return '';
    const title=group.querySelector(':scope > [data-cds-row-title]')?.getAttribute('data-cds-row-title')?.trim();
    const spoken=group.querySelector(':scope > [role="status"]')?.textContent.trim();
    return title || spoken || '';
  }
  function cleanActivityLabel(raw) {
    let label=(raw || '').replace(/\s+/g,' ').trim();
    if (!label) return '';
    const half=Math.floor(label.length/2);
    if (label.length%2===0 && half>=4 && label.slice(0,half)===label.slice(half)) label=label.slice(0,half);
    label=label.replace(/\s+\d+\s*(?:m(?:\s*\d+s)?|s)\s*[⌄⌃›»]?$/i,'').replace(/\s*[⌄⌃›»]$/,'').trim();
    return label.slice(0,160);
  }
  function currentActivity(group=claudeStatus()) {
    if (provider==='claude') return claudeActivity(group);
    const userSelector='[data-message-author-role="user"],[data-message-role="user"],[data-message-author="user"],[data-testid^="user-message"],[data-user-message-bubble],.bg-user-message,.font-user-message';
    const messages=all(messageSelector).filter(node=>!node.parentElement?.closest(messageSelector));
    const latest=messages.at(-1);
    if (!latest || latest.matches(userSelector)) return '';
    const turn=latest.closest('article[data-testid^="conversation-turn"],[data-turn="assistant"],[data-turn-id]') || latest;
    const statusNodes=[...turn.querySelectorAll('[data-testid*="thinking" i],[data-testid*="reasoning" i],[data-testid*="thought" i],[data-testid*="tool-use" i],[data-testid*="tool-call" i],[data-testid*="search-status" i],[data-testid*="web-search-status" i],button,[role="button"],summary')].filter(el=>
      visible(el) && !el.closest(proseSelector+',pre,code,iframe'));
    for (const el of statusNodes.reverse()) {
      const raw=(el.getAttribute('aria-label') || text(el)).replace(/\s+/g,' ').trim();
      if (!raw || raw.length>180 || diagramControlPattern.test(raw) || replyActionPattern.test(raw)) continue;
      if (/^(?:thinking\b|thought for \d+|reasoned for \d+|reasoning\b|searching\b|searched \d+|analyzing\b|analyzed\b|(?:running|creating|reading|writing|browsing|checking|using) )/i.test(raw)) {
        const cleaned=cleanActivityLabel(raw);
        if (cleaned) return cleaned;
      }
    }
    return '';
  }
  function isDiagramContainer(el) {
    const scope=el.closest('section,article,figure,div');
    if (!scope) return false;
    const buttons=[...scope.querySelectorAll('button,[role="button"]')];
    return buttons.some(b=>diagramControlPattern.test((b.getAttribute('aria-label') || b.title || text(b)).trim()));
  }
  function isCodeHeaderCopy(button) {
    const parent=button.parentElement;
    if (!parent) return false;
    if (parent.parentElement?.querySelector('pre')) return true;
    return Boolean(parent.nextElementSibling?.matches?.('pre') || parent.nextElementSibling?.querySelector?.('pre'));
  }
  function activityRoots(root) {
    const omit=new Set(claudeStatusSelector ? root.querySelectorAll(claudeStatusSelector) : []);
    for(const el of root.querySelectorAll('[data-testid*="thinking" i],[data-testid*="reasoning" i],[data-testid*="thought" i],[data-testid*="tool-use" i],[data-testid*="tool-call" i],[data-testid*="tool-activity" i],[data-testid*="search-status" i],[data-testid*="web-search-status" i],[data-testid*="message-actions" i],[data-testid*="response-actions" i],[data-testid*="action-bar" i],[data-testid*="turn-action" i],[data-testid*="feedback" i],[data-testid="copy-turn-action-button"],[data-testid="good-response-turn-action-button"],[data-testid="bad-response-turn-action-button"],[data-testid="voice-play-turn-action-button"]')) {
      if (!el.closest('pre,code')) omit.add(el);
    }
    for (const button of root.querySelectorAll('button,[role="button"],summary,[aria-expanded],[aria-controls]')) {
      if(button.closest(proseSelector+',pre,code')) continue;
      const aria=(button.getAttribute('aria-label') || button.getAttribute('title') || '').trim();
      const rawText=text(button);
      const label=[aria, rawText].filter(Boolean).join(' ').replace(/\s+/g,' ');
      if (diagramControlPattern.test(aria) || diagramControlPattern.test(rawText)) continue;
      const progress=progressPattern.test(label);
      const bareCopy=/^copy$/i.test(label) && !isDiagramContainer(button) && !isCodeHeaderCopy(button);
      const replyAction=replyActionPattern.test(label) || bareCopy;
      if (!progress && !replyAction) continue;
      omit.add(button.closest('details') || button);
      if (progress) {
        const body=button.getAttribute('aria-controls') && doc.getElementById(button.getAttribute('aria-controls'));
        if (body && root.contains(body)) omit.add(body);
        const sibling=button.nextElementSibling;
        if(sibling && (sibling.matches('[role="region"],[data-state="open"]') || /^(?:thought|reasoned) for \d+/i.test(label) && sibling.textContent.trim().startsWith(label))) omit.add(sibling);
      }
    }
    // Omit trailing icon-only provider action bars (e.g., Claude's PUA-glyph
    // copy/feedback row) without touching authored widgets or diagram toolbars.
    for (const group of root.querySelectorAll('div,footer,nav')) {
      if (omit.has(group) || group.closest(proseSelector+',pre,code,table,form,svg')) continue;
      const buttons=[...group.children].filter(el=>el.matches('button,[role="button"]'));
      if (buttons.length<2 || buttons.length!==group.children.length) continue;
      const allActionChrome=buttons.every(b=>{
        if (omit.has(b)) return true;
        const aria=(b.getAttribute('aria-label') || b.getAttribute('title') || '').trim();
        const t=text(b);
        if (diagramControlPattern.test(aria) || diagramControlPattern.test(t)) return false;
        if (replyActionPattern.test(aria) || replyActionPattern.test(t) || /^copy$/i.test(aria || t)) return true;
        return (!t || puaGlyph.test(t)) && !aria && b.getBoundingClientRect?.().width<=44;
      });
      if (allActionChrome) omit.add(group);
    }
    // Omit standalone provider timestamps (e.g. Mistral's trailing "10:51pm").
    if (provider==='mistral') {
      for (const el of root.querySelectorAll('time,span,div,p')) {
        if (omit.has(el) || el.childElementCount || el.closest(proseSelector+',pre,code,table,svg')) continue;
        if (/^\d{1,2}:\d{2}\s*[ap]m$/i.test(text(el))) omit.add(el);
      }
    }
    return omit;
  }
  function fileCardInfo(node) {
    if (!['chatgpt','claude','mistral'].includes(provider) || !node.matches(fileSelector)) return null;
    if (node.localName==='a' && /^https?:/i.test(node.href) && new URL(node.href).origin!==win.location.origin) return null;
    const label = text(node);
    const metadata = [label,node.getAttribute('aria-label'),node.title,node.getAttribute('download')].filter(Boolean).join(' ');
    const sandboxFile = node.matches('a[href^="sandbox:"]') && /\.(?:html?|svg)(?:[?#]|$)/i.test(node.getAttribute('href'));
    const downloadLink = node.matches('a[download]') && /\.(?:html?|svg)\b/i.test(metadata);
    const providerCard = (provider==='claude' || node.matches('[data-testid*="file"],[data-testid*="artifact"]')) &&
      metadata.length<450 && /\b(?:code|interactive|artifact)\s*[·•]?\s*(?:html|svg|react|jsx|tsx)\b|\.(?:html?|svg)\b/i.test(metadata);
    if (!sandboxFile && !downloadLink && !providerCard) return null;
    const lines = label.split('\n').map(l => l.trim()).filter(Boolean);
    const rawTitle = (lines.find(line => /[\p{L}\d]/u.test(line) && !/^(?:code|interactive|artifact)\s*[·•]?\s*(?:html|svg|react|jsx|tsx)$/i.test(line)) ||
      node.getAttribute('aria-label') || node.getAttribute('download') || node.title)?.trim();
    const title = rawTitle?.replace(/\s+(?:code|interactive|artifact)\s*[·•]\s*(?:html|svg|react|jsx|tsx)$/i, '').trim().slice(0,180);
    if (!title) return null;
    const subtitle = /\breact|jsx|tsx\b/i.test(metadata) ? 'Interactive preview'
      : /\.svg\b|\bsvg\b/i.test(metadata) ? 'SVG preview'
      : /\bcode\s*[·•]?\s*html\b/i.test(metadata) ? 'HTML preview'
      : (sandboxFile || downloadLink) ? 'Interactive HTML' : 'HTML';
    return { title, subtitle };
  }
  function fileCard(node) {
    return fileCardInfo(node)?.title;
  }
  function containsWidget(root, turn, omit) {
    const candidates = (scope, selector) => [...scope.querySelectorAll(selector)].filter(node => {
      if (!omit.size) return true;
      for (let owner=node; owner; owner=owner.parentElement) {
        if (omit.has(owner)) return false;
        if (owner===turn) break;
      }
      return true;
    });
    const extra='iframe,canvas,[data-testid*="artifact" i]';
    if (omit.size ? candidates(root,widgetSelector).length || candidates(turn,extra).length
      : root.querySelector(widgetSelector) || turn.querySelector(extra)) return true;
    if (['chatgpt','claude','mistral'].includes(provider) && candidates(turn,fileSelector).some(fileCard)) return true;
    const diagrams = candidates(root,'svg').some(svg => svg.getBoundingClientRect?.().width >= 80);
    return diagrams || candidates(root,'button, [role="button"]').some(button => {
      const label = (button.getAttribute('aria-label') || button.title || text(button)).trim();
      return label && !/^(copy|read aloud|good response|bad response|retry|regenerate|rewrite|more actions|more options|share|edit|thumbs? (?:up|down)|give (?:positive|negative) feedback|switch model)\b/i.test(label);
    });
  }
  function messages(withKeys = false) {
    const nextNodes = new Map();
    const nodes = all(messageSelector).filter(node => !node.parentElement?.closest(messageSelector));
    const groups = new Set();
    const result = nodes.map(node => {
      const author = node.getAttribute('data-message-author-role') || node.getAttribute('data-message-role') || node.getAttribute('data-message-author') || node.getAttribute('data-turn');
      const role = author === 'user' || node.matches('[data-testid="user-message"], [data-testid="user-message-content"], [data-user-message-bubble], .bg-user-message, .font-user-message') ? 'user' : 'assistant';
      if (author && !['user', 'assistant'].includes(author)) return null;
      if (role === 'user') {
        const content = text(node.querySelector('[data-testid="message-content"], .whitespace-pre-wrap, .rich-text-editor[contenteditable="false"]') || node);
        return content ? (withKeys ? { role, content, turnKey:turnKey(node, role) } : { role, content }) : null;
      }
      const turn = node.closest('article[data-testid^="conversation-turn"], [data-turn="assistant"], [data-turn-id], [data-talvt-turn-state]');
      // Some layouts group the prompt and response in one turn. Keep the
      // answer itself unless its provider mounted a separate widget beside it.
      const extraWidget = turn?.querySelector('iframe,canvas,[data-testid*="artifact" i]');
      const assistantTurn = turn && !turn.querySelector('[data-user-message-bubble],[data-message-author-role="user"],[data-message-role="user"]');
      const grouped = provider==='chatgpt' && assistantTurn && turn.matches('[data-turn="assistant"],[data-turn-id],article[data-testid^="conversation-turn"]');
      const key=grouped ? turnKey(turn,role) : turnKey(node,role);
      if (grouped && groups.has(key)) return null;
      if (grouped) groups.add(key);
      const liveRoot = (grouped || assistantTurn && extraWidget && !node.contains(extraWidget)) ? turn : node;
      const parts = [...liveRoot.querySelectorAll(proseSelector)];
      // Some replies place a named visual between two Markdown blocks.
      // Keep its provider-supplied title in the transcript and exported text.
      const omit=activityRoots(liveRoot);
      const hasLiveResult = containsWidget(node, liveRoot, omit);
      const candidates = (parts.length ? [...liveRoot.querySelectorAll(proseSelector+',iframe[title]')].filter(visible) : [liveRoot])
        .filter(el=>![...omit].some(hidden=>hidden.contains(el)));
      const roots = candidates.filter(part => !candidates.some(other => other !== part && other.contains(part)));
      const readable = root => root.localName === 'iframe' ? root.title.trim() : text(root);
      const formats = roots.map(root => readAnswer(root.localName === 'iframe' ? {childNodes:[root]} : root, answerTags,omit));
      function plain(item) {return typeof item==='string' ? item : item.children.map(plain).join('')+(/^(p|li|tr|pre|h[1-6]|br)$/.test(item.tag)?'\n':'');}
      const content = roots.map((root,i)=>omit.size && [...omit].some(hidden=>root.contains(hidden)) ? (formats[i] || []).map(plain).join('').trim() : readable(root)).filter(Boolean).join('\n\n') || (hasLiveResult ? 'Interactive result' : '');
      if (!content) return null;
      const message = { role, content };
      if (formats.some(Boolean)) message.format = formats.flatMap((part, i) => part || [text(roots[i])]);
      if (hasLiveResult) message.hasLiveResult = true;
      if (withKeys) {
        message.turnKey = key;
        message.liveKey = message.turnKey;
        if (grouped) message.completeTurn = true;
        nextNodes.set(message.liveKey, liveRoot);
      }
      return message;
    }).filter(Boolean);
    if (withKeys) liveNodes = nextNodes;
    return result;
  }

  let opened;
  function closeResult() {
    if (!opened) return;
    const { node, popover } = opened;
    opened = null;
    if (node.matches(':popover-open')) node.hidePopover();
    if (popover === null) node.removeAttribute('popover'); else node.setAttribute('popover', popover);
    node.removeAttribute('data-just-chat-result');
  }

  function showResult(key, inline) {
    closeResult();
    const node = liveNodes.get(key);
    if (!privateState().verified || !node?.isConnected) throw new Error('This live answer is no longer available.');
    opened = { node, popover: node.getAttribute('popover') };
    node.setAttribute('data-just-chat-result', inline ? 'inline' : 'original');
    node.setAttribute('popover', 'manual');
    try { node.showPopover(); } catch (error) { closeResult(); throw error; }
    return node;
  }

  function resultOpen() { return Boolean(opened?.node.isConnected && opened.node.matches(':popover-open')); }

  function accountChanged() {
    return provider === 'chatgpt' && all('[role="alert"]').some(node =>
      !node.closest('.markdown, .prose, [data-just-chat-result], [data-message-author-role="user"]') && /^your account changed[.!]?\s*send your message again[.!]?(?:\s+retry)?$/i.test(text(node)));
  }

  function generating(status=claudeStatus()) {
    return Boolean(status) || all('[data-is-streaming="true"]').some(node=>node.closest(messageSelector)) ||
      all('button,[role="button"]').some(node => chrome(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
      [node.getAttribute('data-testid'), node.getAttribute('aria-label'), node.title, text(node)]
        .some(label => /^(stop generating|stop response|stop streaming|stop-button|stop generation|stop)$/i.test(label)));
  }

  async function send(value, expiresAt) {
    if (generating()) throw new Error('Wait for the current reply to finish.');
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    fill(value);
    // Allow controlled editors to commit the input and replace their voice/send controls.
    await new Promise(resolve => setTimeout(resolve, 50));
    const normalized = string => string.replace(/\s+/g, ' ').trim();
    const controls = () => all('button').filter(button => chrome(button) && isSendEvent({ target: button }) && !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    let button, input;
    for (let attempt = 0; attempt < 20; attempt++) {
      input = composer();
      const candidates = controls();
      button = candidates.find(candidate => input?.closest('form')?.contains(candidate)) || (candidates.length === 1 && candidates[0]);
      if (button && input && normalized(input.value ?? text(input)) === normalized(value)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    if (!button || !privateState().verified || generating() || !input || input !== composer() || normalized(input.value ?? text(input)) !== normalized(value)) throw new Error('The private chat isn’t ready. Try sending again.');
    if (Date.now() >= expiresAt) throw new Error('The message wasn’t sent. Try again.');
    button.click();
  }

  function fill(value) {
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    const input = composer();
    if (!input) throw new Error('Just Chat couldn’t find the message box.');
    input.focus({ preventScroll: true });
    if (input.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    } else {
      const selection = win.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(input);
      selection.removeAllRanges(); selection.addRange(range);
      if (!doc.execCommand('insertText', false, value)) throw new Error('The provider could not accept this draft.');
    }
    return true;
  }

  function isSendEvent(event) {
    const target = event.target;
    if (!target?.closest) return false;
    const input = event.type === 'keydown' || event.type === 'submit' ? composer() : null;
    if (event.type === 'keydown') return event.key === 'Enter' && !event.shiftKey && !event.isComposing && input && (target === input || input.contains(target));
    if (event.type === 'submit') return input && target.contains(input);
    const button = target.closest('button');
    if (!button) return false;
    const label = button.getAttribute('aria-label') || button.getAttribute('data-testid') || button.getAttribute('title') || text(button);
    return /^(send( message| prompt|-button)?|submit( message)?|send message to .+)$/i.test(label) || button.getAttribute('data-testid') === 'send-button';
  }

  function isSaveEvent(event) {
    const button = event.target?.closest?.('button, [role="menuitem"]');
    if (!button) return false;
    const label = button.getAttribute('aria-label') || text(button);
    return /^(save( chat| conversation)?( to history)?|keep( this)? chat|convert to real chat|turn off (temporary|incognito)( chat| mode)?)$/i.test(label);
  }
  return { privateState, enablePrivate, deferAnnouncement, messages, fill, send, generating, accountChanged, showResult, closeResult, resultOpen, composer, fileCard, fileCardInfo, activityRoots, claudeStatus, claudeActivity, currentActivity, claudeStatusSelector, isSendEvent, isSaveEvent };
}
