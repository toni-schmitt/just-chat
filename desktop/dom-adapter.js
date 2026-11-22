import { answerTags } from './answer-format.js';
import { readAnswer } from './provider-answer.js';
// This function is bundled into a sandboxed preload. Keep it self-contained.
// A launch URL is a hint, never proof of private mode.
export function createAdapter(provider, doc, win) {
  const baseMessages = '[data-message-author-role], [data-message-role], [data-testid="user-message"], [data-testid="assistant-message"], .font-user-message, .font-claude-message, [data-testid="user-message-content"], [data-testid="assistant-message-content"], [data-message-author="assistant"], [data-message-author="user"]';
  const chatgptTurns = '[data-user-message-bubble], [data-response-body], [data-dil-response], [data-markdown-text-style], .thread-scroll-container .bg-user-message, .thread-scroll-container [data-turn="assistant"], .thread-scroll-container .markdown, [data-turn="user"], [data-turn="assistant"]';
  const geminiMessages = 'user-query, model-response, [data-test-id="user-query"], [data-test-id="model-response"]';
  const messageSelector = provider === 'chatgpt' ? baseMessages + ', ' + chatgptTurns
    : provider === 'gemini' ? baseMessages + ', ' + geminiMessages
      : baseMessages;
  const text = node => (node.innerText ?? node.textContent ?? '').trim();
  const visible = node => {
    if (node.closest('[hidden], [aria-hidden="true"]')) return false;
    if (node.checkVisibility) return node.checkVisibility({ visibilityProperty: true });
    const style = win.getComputedStyle?.(node);
    return !style || (style.display !== 'none' && style.visibility !== 'hidden');
  };
  const chrome = node => !node.closest(`${messageSelector}, article[data-testid^="conversation-turn"], [contenteditable="true"], textarea, dialog, [role="dialog"], [aria-modal="true"], [data-just-chat-result]`);
  const all = selector => [...doc.querySelectorAll(selector)].filter(visible);
  const firstMatching = selectors => {
    for (const selector of selectors) {
      const match = all(selector).find(node => !node.closest(`${messageSelector}, dialog, [role="dialog"], [aria-modal="true"], [data-just-chat-result]`));
      if (match) return match;
    }
  };
  const composer = () => provider === 'gemini'
    ? firstMatching([
      'input-area-v2 rich-textarea .ql-editor[contenteditable="true"]',
      'input-area-v2 rich-textarea [contenteditable="true"]',
      'rich-textarea .ql-editor[contenteditable="true"]',
      'rich-textarea [contenteditable="true"][role="textbox"]',
      'rich-textarea [contenteditable="true"]',
      '.ql-editor[contenteditable="true"][role="textbox"]',
      '[contenteditable="true"][role="textbox"]',
    ])
    : all(provider === 'chatgpt'
      ? '#prompt-textarea, textarea[data-testid="prompt-textarea"], textarea#pending-home-input, form .ProseMirror[contenteditable="true"]'
      : provider === 'claude'
        ? '[contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"], [data-testid="chat-input"][contenteditable="true"], fieldset textarea[placeholder]'
        : 'textarea[placeholder], [contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"]')[0];

  const deferredAnnouncements = new WeakSet();
  const openedGeminiMenus = new WeakSet();
  const collapsedSidebarAt = new WeakMap();
  function dismissSidebar(force = false) {
    if (provider !== 'gemini') return false;
    const closeBtn = all('button[aria-label="Close sidebar"], [data-test-id="side-nav-menu-button"][aria-expanded="true"], [data-testid="side-nav-menu-button"][aria-expanded="true"]')
      .find(btn => chrome(btn) && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true');
    if (!closeBtn) return false;
    const now = Date.now();
    if (now - (collapsedSidebarAt.get(closeBtn) || 0) < 400) return false;
    let shouldClose = Boolean(force);
    if (!shouldClose) {
      // Once Temporary Chat is active (via its in-thread header, or verified while
      // an overlay drawer hides bard-sidenav-content), collapse Gemini's open sidebar
      // so narrow inline layout widths cannot trap main content behind aria-hidden.
      const overlayHidden = Boolean(doc.querySelector('bard-sidenav-content[aria-hidden="true"]'));
      const activeHeader = [...doc.querySelectorAll('[data-test-id="chat-history-container"] > .temporary-chat-header, .temporary-chat-header')]
        .find(el => chrome(el) && /^temporary chat$/i.test(text(el)) && !el.closest('[hidden]') && (!el.checkVisibility || el.checkVisibility({ visibilityProperty: true })));
      if (activeHeader) {
        shouldClose = visible(activeHeader) || Boolean(activeHeader.closest('bard-sidenav-content[aria-hidden="true"]'));
      } else if (overlayHidden) {
        shouldClose = privateState().verified || [...doc.querySelectorAll('bard-sidenav-content[aria-hidden="true"] button[aria-label]')]
          .some(btn => chrome(btn) && !btn.closest('[hidden]') && /^(?:turn off|disable|exit|leave|close) temporary(?: chat| mode)?$/i.test((btn.getAttribute('aria-label') || '').trim()));
      }
    }
    if (!shouldClose) return false;
    collapsedSidebarAt.set(closeBtn, now);
    closeBtn.click();
    return true;
  }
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
    if (provider === 'gemini') {
      const geminiTempControlLabel = /^(?:(?:turn on|turn off|start|enable|disable|exit|leave|close|toggle|new)\s+(?:a\s+)?)?temporary(?:\s+chat|\s+mode)?$/i;
      const isOffControl = el => el.getAttribute('aria-pressed') === 'false'
        || el.getAttribute('aria-checked') === 'false'
        || el.getAttribute('aria-selected') === 'false'
        || el.getAttribute('data-state') === 'off'
        || el.getAttribute('data-active') === 'false';
      const controls = all('button, [role="switch"], [role="checkbox"], [role="button"]').filter(control =>
        chrome(control) && !control.closest('a[href], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]'));
      let explicitOff = false;
      let sidebarExplicitOff = false;
      for (const control of controls) {
        const aria = (control.getAttribute('aria-label') || '').trim();
        const title = (control.getAttribute('title') || '').trim();
        const txt = text(control);
        const isTempControl = control.matches('[data-test-id="temp-chat-button"], [data-testid="temp-chat-button"]')
          || [aria, title, txt].some(label => label && geminiTempControlLabel.test(label));
        if (!isTempControl) continue;
        if (isOffControl(control)) {
          if (control.closest('bard-sidenav, side-navigation-content, nav, [role="navigation"]')) sidebarExplicitOff = true;
          else explicitOff = true;
          continue;
        }
        if (control.getAttribute('aria-pressed') === 'true'
          || control.getAttribute('aria-checked') === 'true'
          || control.getAttribute('aria-selected') === 'true'
          || ['true', 'page'].includes(control.getAttribute('aria-current'))
          || control.getAttribute('data-state') === 'on'
          || control.getAttribute('data-active') === 'true') {
          return { verified: true, evidence: 'temporary control is enabled' };
        }
        if (/^(?:turn off|disable|exit|leave|close) temporary(?: chat| mode)?$/i.test(aria)) {
          return { verified: true, evidence: 'Native temporary mode control' };
        }
      }
      if (explicitOff) return { verified: false, evidence: 'Temporary chat toggle is off' };
      // Dedicated active-only top-bar indicators remain visible during an active
      // Temporary Chat even after the sidebar "Temporary chat" launcher becomes unpressed.
      const activeTopBarLabels = all('top-bar-actions *, [data-test-id="chat-history-container"] > .temporary-chat-header, .temporary-chat-header, [data-test-id="temporary-chat-label"], [data-testid="temporary-chat-label"], [data-test-id="temp-chat-indicator"], [data-test-id="temp-chat-header"], temp-chat-header, temporary-chat-indicator');
      for (const label of activeTopBarLabels) {
        if (!chrome(label) || !/^temporary chat$/i.test(text(label))) continue;
        if (label.closest('a[href], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]')) continue;
        const interactive = label.closest('button, [role="button"], [role="switch"], [role="checkbox"]');
        if (interactive) {
          if (!label.closest('top-bar-actions .center-section') || isOffControl(interactive)) continue;
        }
        return { verified: true, evidence: text(label) };
      }
      if (sidebarExplicitOff) return { verified: false, evidence: 'Temporary chat toggle is off' };
      const labels = all('header *, [role="banner"] *');
      for (const label of labels) {
        if (chrome(label) && /^temporary chat$/i.test(text(label)) && !label.closest('button, a, [role="button"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]')) {
          return { verified: true, evidence: text(label) };
        }
      }
      const banners = all('[data-test-id="temp-chat-banner"], [data-test-id="temporary-chat-banner"], temp-chat-banner, temporary-chat-banner');
      for (const banner of banners) {
        if (chrome(banner) && /\btemporary chat/i.test(text(banner)) && !banner.closest('button, a, [role="button"], [role="menu"], [role="menuitem"], [role="listbox"], [role="option"]')) {
          return { verified: true, evidence: 'Temporary chat' };
        }
      }
      return { verified: false, evidence: 'Waiting for Gemini’s Temporary chat indicator' };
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
    if (provider === 'gemini') {
      const signedOut = all('button, a, [role="button"]').some(control =>
        chrome(control) && /^(?:sign in|log in|anmelden|einloggen|se connecter|iniciar sesión)$/i.test((control.getAttribute('aria-label') || text(control)).trim()));
      if (signedOut) return false;
      const controls = all('button, [role="switch"], [role="menuitem"], [role="button"]').filter(control =>
        chrome(control) && !control.closest('a[href]'));
      const target = controls.find(control => {
        if (control.disabled || control.getAttribute('aria-disabled') === 'true') return false;
        const label = (control.getAttribute('aria-label') || control.getAttribute('title') || text(control)).trim();
        const inactive = control.getAttribute('aria-pressed') !== 'true'
          && control.getAttribute('aria-checked') !== 'true'
          && control.getAttribute('aria-selected') !== 'true'
          && !['true', 'page'].includes(control.getAttribute('aria-current'));
        if (!inactive) return false;
        return control.matches('[data-test-id="temp-chat-button"], [data-testid="temp-chat-button"]')
          || /^(?:start|enable|turn on|new|toggle|open) (?:a )?temporary(?: chat| mode)?$/i.test(label)
          || /^temporary(?: chat)?$/i.test(label);
      });
      if (target) { target.click(); return true; }
      const sidebarOpen = all('button[aria-label="Close sidebar"], [aria-label="Close sidebar"]').some(chrome);
      const menu = !sidebarOpen && controls.find(control =>
        !control.disabled && control.getAttribute('aria-disabled') !== 'true' && !openedGeminiMenus.has(control) && (
          control.matches('[data-test-id="side-nav-menu-button"][aria-expanded="false"], [data-testid="side-nav-menu-button"][aria-expanded="false"], [data-test-id="side-nav-sparkle-button"], side-nav-sparkle-button button')
          || (/^(?:main menu|expand menu|open menu|open navigation|open sidebar)$/i.test((control.getAttribute('aria-label') || control.getAttribute('title') || '').trim())
            && control.getAttribute('aria-expanded') !== 'true')
        ));
      if (menu) { openedGeminiMenus.add(menu); menu.click(); }
      return false;
    }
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
    const message = node.closest('[data-message-id], [data-response-id]') || node.querySelector('[data-message-author-role][data-message-id]');
    const turn = node.closest('[data-turn-id],article[data-testid^="conversation-turn-"]');
    const turnId = turn?.getAttribute('data-turn-id') ||
      turn?.getAttribute('data-testid')?.match(/^conversation-turn-[0-9]+$/)?.[0];
    const native = provider === 'chatgpt' && turnId || message?.getAttribute('data-message-id') || message?.getAttribute('data-response-id') || turnId;
    return native ? documentKey + '/' + role + '/' + native : nodeKey(node);
  }
  const widgetSelector = 'iframe,canvas,video,audio,img,form,input,select,[role="tablist"],[role="switch"],[data-testid*="artifact" i],[data-test-id*="artifact" i],immersive-entry-chip';
  const fileSelector='[data-testid*="file-card"],[data-testid*="artifact"],[data-test-id*="immersive"],[data-test-id*="canvas"],[data-test-id*="artifact"],immersive-entry-chip,a[href],button,[role="button"],[tabindex],[class*="cursor-pointer"]';
  const proseSelector='.markdown,.markdown-main-panel,.prose,.standard-markdown,.progressive-markdown,[data-markdown-text-style],[data-testid="message-content"],message-content';
  const claudeStatusSelector=provider==='claude' ? '[data-cds="TurnStatus"]' : '';
  const puaGlyph=/^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]$/u;
  const replyActionPattern=/^(?:(?:copy (?:answer|response|message|text|markdown|to clipboard)|download code|read aloud|retry|regenerate|rewrite|try again|switch model|change model|good response|bad response|thumbs? (?:up|down)|give (?:positive|negative) feedback|(?:not )?helpful|like|dislike|report(?: issue)?|share(?:\s*&\s*export| message| link)?|(?:show )?more (?:actions|options|menu)|edit(?: message| prompt)?|branch(?: in new chat)?|continue generating)\b|(?:listen|redo(?: response)?|modify response|double-check response|export to docs|draft in gmail|show drafts|view other drafts)$)/i;
  const progressPattern=/^(?:(?:show|hide) (?:thinking|thoughts?)\b|thinking\b|thought for \d+|reasoned for \d+|reasoning\b|searching\b|searched \d+|analyzing\b|analyzed\b|(?:read|created|used|ran|running|creating|reading|publishing|writing|browsing|checking|viewing) (?:a |an |\d+ |the )?.*(?:file|tool|command|artifact|source|site|page|web|code))|\b\d+\s*(?:m(?:\s*\d+s)?|s)\s*[⌄⌃]?$/i;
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
    const userSelector='[data-message-author-role="user"],[data-message-role="user"],[data-message-author="user"],[data-testid^="user-message"],[data-user-message-bubble],.bg-user-message,.font-user-message,user-query,[data-test-id="user-query"]';
    const messages=all(messageSelector).filter(node=>!node.parentElement?.closest(messageSelector));
    const latest=messages.at(-1);
    if (!latest || latest.matches(userSelector)) return '';
    const turn=latest.closest('article[data-testid^="conversation-turn"],[data-turn="assistant"],[data-turn-id]') || latest;
    const statusNodes=[...turn.querySelectorAll('[data-testid*="thinking" i],[data-testid*="reasoning" i],[data-testid*="thought" i],[data-testid*="tool-use" i],[data-testid*="tool-call" i],[data-testid*="search-status" i],[data-testid*="web-search-status" i],[data-test-id*="thinking" i],[data-test-id*="reasoning" i],[data-test-id*="thought-header" i],[data-test-id*="tool-use" i],[data-test-id*="tool-call" i],[data-test-id*="search-status" i],model-thoughts button,model-thoughts [role="status"],button,[role="button"],summary')].filter(el=>
      visible(el) && !el.closest(proseSelector+',pre,code,iframe'));
    for (const el of statusNodes.reverse()) {
      const raw=(el.getAttribute('aria-label') || text(el)).replace(/\s+/g,' ').trim();
      if (!raw || raw.length>180 || diagramControlPattern.test(raw) || replyActionPattern.test(raw)) continue;
      if (/^(?:show|hide)\s+(?:thinking|thoughts?)$/i.test(raw)) return 'Thinking';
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
    for(const el of root.querySelectorAll('[data-testid*="thinking" i],[data-testid*="reasoning" i],[data-testid*="thought" i],[data-testid*="tool-use" i],[data-testid*="tool-call" i],[data-testid*="tool-activity" i],[data-testid*="search-status" i],[data-testid*="web-search-status" i],[data-testid*="message-actions" i],[data-testid*="response-actions" i],[data-testid*="action-bar" i],[data-testid*="turn-action" i],[data-testid*="feedback" i],[data-testid="copy-turn-action-button"],[data-testid="good-response-turn-action-button"],[data-testid="bad-response-turn-action-button"],[data-testid="voice-play-turn-action-button"],model-thoughts,message-actions,response-actions,tts-control,feedback-buttons,thumb-up-button,thumb-down-button,[data-test-id*="thought" i],[data-test-id*="thinking" i],[data-test-id*="tool-use" i],[data-test-id*="tool-call" i],[data-test-id*="message-actions" i],[data-test-id*="response-actions" i],[data-test-id*="feedback" i],[data-test-id*="copy-button" i],[data-test-id*="more-menu" i],[data-test-id*="share" i]')) {
      if (!el.closest('pre,code')) omit.add(el);
    }
    if (provider==='gemini') {
      for (const el of root.querySelectorAll('.cdk-visually-hidden, animate-button, download-generated-image-button, generated-image copy-button, generated-image mat-menu, election-info-disclaimer, finance-info-disclaimer, sensitive-memories-banner, freemium-rag-disclaimer')) {
        if (!el.closest('pre,code')) omit.add(el);
      }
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
    if (!['chatgpt','claude','mistral','gemini'].includes(provider) || !node.matches(fileSelector)) return null;
    if (node.localName==='a' && /^https?:/i.test(node.href) && new URL(node.href).origin!==win.location.origin) return null;
    if (provider==='gemini' && node.matches('immersive-entry-chip') && node.querySelector('button,[role="button"],a[href]')) return null;
    const label = text(node);
    const metadata = [label,node.getAttribute('aria-label'),node.title,node.getAttribute('download')].filter(Boolean).join(' ');
    const sandboxFile = node.matches('a[href^="sandbox:"]') && /\.(?:html?|svg)(?:[?#]|$)/i.test(node.getAttribute('href'));
    const downloadLink = node.matches('a[download]') && /\.(?:html?|svg)\b/i.test(metadata);
    const geminiCanvas = provider==='gemini' &&
      (node.matches('immersive-entry-chip,[data-test-id*="immersive"],[data-test-id*="canvas"],[data-test-id*="artifact"]') || Boolean(node.closest('immersive-entry-chip'))) &&
      metadata.length<450 && /\b(?:code|interactive|artifact|canvas|preview|open)\b|\.(?:html?|svg|jsx|tsx)\b/i.test(metadata);
    const providerCard = ((provider==='claude' || provider==='gemini' || node.matches('[data-testid*="file"],[data-testid*="artifact"],[data-test-id*="file"],[data-test-id*="artifact"]')) &&
      metadata.length<450 && /\b(?:code|interactive|artifact|canvas)\s*[·•]?\s*(?:html|svg|react|jsx|tsx)\b|\.(?:html?|svg)\b/i.test(metadata)) || geminiCanvas;
    if (!sandboxFile && !downloadLink && !providerCard) return null;
    const lines = label.split('\n').map(l => l.trim()).filter(Boolean);
    const rawTitle = (lines.find(line => /[\p{L}\d]/u.test(line) && !/^(?:code|interactive|artifact|canvas)\s*[·•]?\s*(?:html|svg|react|jsx|tsx|preview|interactive)?$/i.test(line)) ||
      node.getAttribute('aria-label') || node.getAttribute('download') || node.title)?.trim();
    const title = rawTitle?.replace(/\s+(?:code|interactive|artifact|canvas)\s*[·•]\s*(?:html|svg|react|jsx|tsx|preview|interactive)$/i, '').trim().slice(0,180);
    if (!title) return null;
    const subtitle = /\breact|jsx|tsx\b/i.test(metadata) ? 'Interactive preview'
      : /\.svg\b|\bsvg\b/i.test(metadata) ? 'SVG preview'
      : /\bcode\s*[·•]?\s*html\b/i.test(metadata) ? 'HTML preview'
      : /\bcanvas\b/i.test(metadata) ? 'Interactive preview'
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
    const extra='iframe,canvas,[data-testid*="artifact" i],[data-test-id*="artifact" i],immersive-entry-chip';
    if (omit.size ? candidates(root,widgetSelector).length || candidates(turn,extra).length
      : root.querySelector(widgetSelector) || turn.querySelector(extra)) return true;
    if (['chatgpt','claude','mistral','gemini'].includes(provider) && candidates(turn,fileSelector).some(fileCard)) return true;
    const diagrams = candidates(root,'svg').some(svg => svg.getBoundingClientRect?.().width >= 80);
    return diagrams || candidates(root,'button, [role="button"]').some(button => {
      const label = (button.getAttribute('aria-label') || button.title || text(button)).trim();
      return label && !/^(?:(?:copy|download code|read aloud|good response|bad response|retry|regenerate|rewrite|(?:show )?more actions|(?:show )?more options|share|edit|thumbs? (?:up|down)|give (?:positive|negative) feedback|switch model)\b|(?:listen|redo(?: response)?|modify response|double-check response|export to docs|draft in gmail|show drafts|view other drafts|more menu)$)/i.test(label);
    });
  }
  function messages(withKeys = false) {
    const nextNodes = new Map();
    const nodes = all(messageSelector).filter(node => !node.parentElement?.closest(messageSelector));
    const groups = new Set();
    const result = nodes.map(node => {
      const author = node.getAttribute('data-message-author-role') || node.getAttribute('data-message-role') || node.getAttribute('data-message-author') || node.getAttribute('data-turn');
      const role = author === 'user' || node.matches('[data-testid="user-message"], [data-testid="user-message-content"], [data-user-message-bubble], .bg-user-message, .font-user-message, user-query, [data-test-id="user-query"]') ? 'user' : 'assistant';
      if (author && !['user', 'assistant'].includes(author)) return null;
      if (role === 'user') {
        let content = '';
        if (provider === 'gemini') {
          const queryLines = [...node.querySelectorAll('.query-text-line')].filter(visible).map(text).filter(Boolean);
          if (queryLines.length) content = queryLines.join('\n');
          else {
            const container = node.querySelector('.query-text, [data-test-id="user-query-content"]') || node;
            const clone = container.cloneNode(true);
            for (const sr of clone.querySelectorAll('.cdk-visually-hidden')) sr.remove();
            content = text(clone);
          }
        } else {
          content = text(node.querySelector('[data-testid="message-content"], .whitespace-pre-wrap, .rich-text-editor[contenteditable="false"], .query-text, [data-test-id="user-query-content"]') || node);
        }
        return content ? (withKeys ? { role, content, turnKey:turnKey(node, role) } : { role, content }) : null;
      }
      const turn = node.closest('article[data-testid^="conversation-turn"], [data-turn="assistant"], [data-turn-id], [data-talvt-turn-state]');
      // Some layouts group the prompt and response in one turn. Keep the
      // answer itself unless its provider mounted a separate widget beside it.
      const extraWidget = turn?.querySelector('iframe,canvas,[data-testid*="artifact" i],[data-test-id*="artifact" i],immersive-entry-chip');
      const assistantTurn = turn && !turn.querySelector('[data-user-message-bubble],[data-message-author-role="user"],[data-message-role="user"],user-query,[data-test-id="user-query"]');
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
    dismissSidebar(true);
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

  const puaStrip = /[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]/gu;
  const cleanUI = raw => (raw || '').replace(puaStrip, '').replace(/\s+/g, ' ').trim();
  const limitPattern = /\b(?:(?:hit|reached|exceeded)\s+(?:your|the|our|a)\s+(?:[\w\s'.-]{0,35}\s+)?(?:message|chat|usage|daily|hourly|weekly|monthly|session|rate|plan|free|model)?\s*(?:limit|cap|quota)s?|(?:message|usage|rate|session|weekly|daily|hourly)\s+(?:limit|cap|quota)\s+(?:reached|exceeded|hit)|limit for [\w\s.-]{1,30} messages|too many (?:requests|messages)|out of (?:free )?(?:messages|credits|quota)|usage limit|rate limit exceeded)\b/i;
  const limitExclude = /\b(?:incognito sessions|temporary chats? (?:won['’]t|will not|don['’]t|do not|stay)|aren['’]t used to train|privacy policy|cookie|manage cookies)\b/i;
  function cleanLimitText(raw) {
    let clean = cleanUI(raw)
      .replace(/\s*(?:view your usage details|view usage|check usage|upgrade(?: plan| now| to [\w+ .-]+)?|get (?:google ai (?:pro|ultra)|plus|pro|max|more)|learn more|dismiss|close|got it|retry)\.?\s*$/gi, '')
      .replace(/\s*(?:view your usage details|view usage|upgrade(?: plan| now| to [\w+ .-]+)?|get (?:google ai (?:pro|ultra)|plus|pro|max|more)|learn more)\.?\s*$/gi, '')
      .trim();
    if (!clean) return '';
    if (!/[.!?]$/.test(clean)) clean += '.';
    return clean.slice(0, 180);
  }
  function usageLimit() {
    const scope = doc.querySelectorAll('[role="alert"], [role="status"], [data-testid*="limit" i], [data-testid*="usage" i], [data-testid*="rate" i], [data-testid*="quota" i], [data-testid*="cap" i], [data-testid*="banner" i], [data-testid*="warning" i], [data-test-id*="limit" i], [data-test-id*="usage" i], [data-test-id*="rate" i], [data-test-id*="quota" i], [data-test-id*="banner" i], [data-test-id*="warning" i], simple-snack-bar, p, span, div');
    const matches = [];
    for (const node of scope) {
      if (node.childElementCount > 5) continue;
      const raw = node.textContent || '';
      if (raw.length < 16 || raw.length > 340 || !limitPattern.test(raw) || limitExclude.test(raw)) continue;
      if (node.closest(`${messageSelector}, pre, code, table, svg, nav, [contenteditable="true"], textarea, chat-history, .conversation-container, [data-test-id="chat-history-container"]`)
        || node.querySelector?.(`${messageSelector}, [contenteditable="true"], textarea`)) continue;
      if (!visible(node)) continue;
      const cleaned = cleanLimitText(text(node));
      if (cleaned && limitPattern.test(cleaned)) matches.push(cleaned);
    }
    if (!matches.length) return '';
    const hasReset = s => /\b(?:resets?|try again|available again|until|in \d+)\b/i.test(s);
    matches.sort((a, b) => Number(hasReset(b)) - Number(hasReset(a)) || a.length - b.length);
    return matches[0];
  }

  const unsafeMenuAction = /(?:^help$|\b(?:upgrade|subscribe|subscription|billing|pricing|get (?:google ai (?:pro|ultra)|plus|pro|max|team|business)|try gemini advanced|go pro|learn more|manage|settings|account|log out|sign out|delete|remove|save(?: chat| conversation)?|keep(?: this)? chat|turn off|disable|exit|view usage|usage details|get help|help center|help & support|support|feedback|report|share|more models|legacy models)\b)/i;
  const controlIgnore = /\b(?:incognito|temporary|new chat|send|stop|attach|upload|voice|dictate|microphone|record|history|sidebar|menu|profile|account|settings|sign in|log in|sign out|log out|share|copy|feedback|upgrade|subscribe)\b/i;
  const modelNamePattern = provider === 'claude' ? /^(?:claude\s+)?(?:opus|sonnet|haiku)\b/i
    : provider === 'chatgpt' ? /^(?:chatgpt|gpt-\d|o[134](?:\b|-)|instant|thinking|pro)\b/i
    : provider === 'mistral' ? /^(?:mistral|magistral|devstral|codestral|ministral|pixtral|le chat|vibe)\b/i
    : /^(?:gemini\b|\d+(?:\.\d+)?\s*(?:flash|pro|ultra)\b|flash\b|pro\b|ultra\b|auto\b|fast\b|thinking\b|everyday help\b|deeper analysis\b|code\b)/i;
  const effortNamePattern = /^(?:low|medium|high|max|minimal|none|off|standard|extended|light|heavy|fast|balanced|thorough|think|thinking|extended thinking|deep think|reasoning|auto|instant)\b/i;
  const controlIconIgnore = 'mat-icon, svg, [aria-hidden="true"], [hidden], .cdk-visually-hidden';
  function extractControlText(node) {
    const chunks = [];
    const walk = n => {
      if (n.nodeType === 3) { chunks.push(n.data); return; }
      if (n.nodeType !== 1 || n.matches(controlIconIgnore)) return;
      const isBlock = /^(?:div|p|li|br)$/.test(n.localName);
      if (isBlock && chunks.length && !/\n$/.test(chunks.at(-1) || '')) chunks.push('\n');
      const before = chunks.length;
      for (const child of n.childNodes) walk(child);
      if (chunks.length > before) {
        if (isBlock) chunks.push('\n');
        else if (!/\s$/.test(chunks.at(-1) || '')) chunks.push(' ');
      }
    };
    walk(node);
    return chunks.join('').replace(puaStrip, '');
  }
  function controlLabel(el) {
    if (el.localName === 'select') {
      const opts = [...(el.options || el.querySelectorAll('option'))];
      const chosen = el.selectedOptions?.[0] || opts.find(o => o.selected) || opts.find(o => o.value === el.value) || opts[0];
      return cleanUI(chosen?.textContent || el.value);
    }
    const direct = cleanUI(extractControlText(el));
    if (direct && direct.length <= 48) return direct;
    const aria = cleanUI(el.getAttribute('aria-label') || el.title || '');
    return aria.replace(/^(?:select|switch|change|choose|toggle|open)\s+(?:model|mode picker|thinking effort|effort|reasoning)\s*:?\s*/i, '').slice(0, 48);
  }
  function isToggleControl(el) {
    if (el.localName === 'select') return false;
    if (el.matches('[role="switch"], input[type="checkbox"]')) return true;
    const hasPopup = el.hasAttribute('aria-haspopup') || el.getAttribute('role') === 'combobox';
    return !hasPopup && (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-checked'));
  }
  function isControlActive(el) {
    return el.getAttribute('aria-pressed') === 'true' || el.getAttribute('aria-checked') === 'true'
      || el.getAttribute('data-state') === 'on' || el.getAttribute('data-state') === 'checked' || el.checked === true;
  }
  function controlTriggers() {
    return all('button, select, [role="button"], [role="combobox"], [role="switch"]').filter(el =>
      chrome(el) && !el.closest('[role="menu"], [role="listbox"], .mat-mdc-menu-panel, .mat-menu-panel, .mat-mdc-select-panel'));
  }
  function findModelTrigger(triggers) {
    const directSelectors = provider === 'claude'
      ? '[data-testid="model-selector-dropdown"], [data-testid*="model-selector" i], [data-testid*="model-picker" i]'
      : provider === 'chatgpt'
        ? '[data-testid="model-switcher-dropdown-button"], [data-testid*="model-switcher" i], [data-testid*="model-selector" i]'
        : provider === 'gemini'
          ? '[data-test-id="bard-mode-menu-button"], [data-test-id*="mode-menu" i], [data-test-id*="model-selector" i], [data-test-id*="model-picker" i], [data-testid*="model-selector" i], [data-testid*="model-picker" i], [data-testid*="model-switcher" i], bard-mode-switcher button, bard-mode-switcher [role="button"]'
          : '[data-testid*="model-selector" i], [data-testid*="model-picker" i], [data-testid*="model-switcher" i]';
    const direct = triggers.find(el => el.matches(directSelectors));
    if (direct) return direct;
    const byAria = triggers.find(el => {
      const aria = cleanUI(el.getAttribute('aria-label') || el.title || '');
      return /\b(?:model selector|switch model|select model|change model|choose (?:your )?model|model picker|mode picker|current model)\b/i.test(aria)
        || (el.matches('select, [role="combobox"], [aria-haspopup]') && /\bmodel\b/i.test(aria));
    });
    if (byAria) return byAria;
    return triggers.find(el => {
      if (isToggleControl(el)) return false;
      const lbl = controlLabel(el);
      if (!lbl || lbl.length > 44 || controlIgnore.test(lbl)) return false;
      const popupish = el.localName === 'select' || el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-expanded') || el.getAttribute('role') === 'combobox' || Boolean(el.closest('form, fieldset, header, input-area-v2, bard-mode-switcher'));
      return popupish && modelNamePattern.test(lbl);
    }) || null;
  }
  function findEffortTrigger(triggers, modelEl) {
    const pool = triggers.filter(el => el !== modelEl);
    const liveProgress = /^(?:thought|reasoned) for \d+|\b\d+\s*(?:m(?:\s*\d+s)?|s)\b/i;
    const direct = pool.find(el => {
      const tid = el.getAttribute('data-testid') || el.getAttribute('data-test-id') || '';
      const aria = cleanUI(el.getAttribute('aria-label') || el.title || '');
      const lbl = controlLabel(el);
      if (liveProgress.test(lbl) || liveProgress.test(aria)) return false;
      return /(?:effort|thinking-effort|reasoning-effort|extended-thinking|think-toggle|thinking-toggle|reasoning-toggle|thinking-mode|deep-think)/i.test(tid)
        || /\b(?:thinking effort|reasoning effort|effort level|extended thinking|deep think|think mode|toggle thinking|toggle reasoning)\b/i.test(aria);
    });
    if (direct) return direct;
    return pool.find(el => {
      const lbl = controlLabel(el);
      const aria = cleanUI(el.getAttribute('aria-label') || el.title || '');
      if (!lbl || lbl.length > 32 || liveProgress.test(lbl) || liveProgress.test(aria) || controlIgnore.test(aria)) return false;
      if (!effortNamePattern.test(lbl)) return false;
      if (isToggleControl(el)) return /^(?:think|thinking|extended thinking|deep think|reasoning)\b/i.test(lbl + ' ' + aria);
      return el.localName === 'select' || el.hasAttribute('aria-haspopup') || el.hasAttribute('aria-expanded') || el.getAttribute('role') === 'combobox' || Boolean(el.closest('form, fieldset, input-area-v2, toolbox-drawer'));
    }) || null;
  }
  function findControlTrigger(kind) {
    const triggers = controlTriggers();
    const modelEl = findModelTrigger(triggers);
    if (kind === 'model') return modelEl;
    if (kind === 'effort') return findEffortTrigger(triggers, modelEl);
    return null;
  }
  function describeControl(kind, el) {
    if (!el) return null;
    const label = controlLabel(el);
    if (!label) return null;
    const controlType = isToggleControl(el) ? 'toggle' : 'menu';
    const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
    const item = { kind, label, controlType, disabled };
    if (controlType === 'toggle') item.active = isControlActive(el);
    return item;
  }
  function composerControls() {
    const triggers = controlTriggers();
    const modelEl = findModelTrigger(triggers);
    const effortEl = findEffortTrigger(triggers, modelEl);
    return [describeControl('model', modelEl), describeControl('effort', effortEl)].filter(Boolean);
  }
  const popupSelector = '[role="menu"], [role="listbox"], [data-radix-popper-content-wrapper], [data-floating-ui-portal], .mat-mdc-menu-panel, .mat-menu-panel, .mat-mdc-select-panel, gem-menu';
  function queryPopups() {
    const found = [...doc.querySelectorAll(popupSelector)];
    try { for (const el of doc.querySelectorAll('[popover]:popover-open')) if (!found.includes(el)) found.push(el); } catch {}
    return found;
  }
  const menuItemSelector = '[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], [role="radio"], .mat-mdc-menu-item, [mat-menu-item], mat-option, gem-menu-item, button';
  function openTrigger(el) {
    el.click();
  }
  function pointerOpenTrigger(el) {
    try {
      el.focus?.({ preventScroll: true });
      if (typeof win.PointerEvent === 'function') el.dispatchEvent(new win.PointerEvent('pointerdown', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
      if (typeof win.MouseEvent === 'function') el.dispatchEvent(new win.MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
      if (typeof win.PointerEvent === 'function') el.dispatchEvent(new win.PointerEvent('pointerup', { bubbles: true, cancelable: true, button: 0, pointerType: 'mouse' }));
      if (typeof win.MouseEvent === 'function') el.dispatchEvent(new win.MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    } catch {}
    el.click();
  }
  function findOpenPopups(trigger, before) {
    for (const attr of ['aria-controls', 'aria-owns']) {
      const id = trigger.getAttribute(attr);
      const controlled = id && doc.getElementById(id);
      if (controlled && visible(controlled) && !controlled.contains(trigger)) return [controlled];
    }
    const popups = queryPopups().filter(el => visible(el) && !before.has(el) && !el.contains(trigger));
    if (popups.length) return popups;
    const stray = [...doc.querySelectorAll('[role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], .mat-mdc-menu-item, [mat-menu-item], mat-option, gem-menu-item')]
      .filter(el => visible(el) && !el.contains(trigger));
    for (const item of stray) {
      const box = item.closest('[role="menu"], [role="listbox"], [role="dialog"], .mat-mdc-menu-panel, .mat-menu-panel, .mat-mdc-select-panel, gem-menu') || item.parentElement;
      if (box && !before.has(box) && !box.contains(trigger) && !popups.includes(box)) popups.push(box);
    }
    return popups;
  }
  function isAllowedOption(label, kind, el) {
    if (!label || unsafeMenuAction.test(label) || isSaveEvent({ target: el })) return false;
    if (el.closest?.('a[href]')) return false;
    if (el.getAttribute?.('aria-haspopup') === 'menu' && !modelNamePattern.test(label) && !effortNamePattern.test(label)) return false;
    const hasOptionRole = Boolean(el.matches?.('[role="menuitemradio"], [role="option"], [role="radio"], option'));
    if (kind === 'effort') {
      return effortNamePattern.test(label) || (hasOptionRole && !controlIgnore.test(label));
    }
    const hasMenuRole = hasOptionRole || Boolean(el.matches?.('[role="menuitem"]'));
    return modelNamePattern.test(label) || (hasMenuRole && !controlIgnore.test(label));
  }
  function extractMenuItems(popups, currentLabel, kind) {
    const seen = new Set();
    const items = [];
    const curNorm = cleanUI(currentLabel).toLowerCase();
    for (const popup of popups) {
      const nodes = [...popup.querySelectorAll(menuItemSelector)].filter(el =>
        visible(el) && !el.parentElement?.closest(menuItemSelector) && !el.closest('[role="switch"]'));
      for (const el of nodes) {
        const raw = extractControlText(el);
        let lines = raw.split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
        if (lines.length <= 1) {
          let container = el;
          let kids = [...container.children].filter(c => !c.matches(controlIconIgnore));
          let depth = 0;
          while (kids.length === 1 && kids[0].childElementCount >= 1 && ++depth < 6) {
            container = kids[0];
            kids = [...container.children].filter(c => !c.matches(controlIconIgnore));
          }
          if (kids.length >= 2) {
            const parts = kids.map(c => cleanUI(extractControlText(c))).filter(Boolean);
            if (parts.length >= 2) lines = parts;
          }
        }
        const label = (lines[0] || cleanUI(el.getAttribute('aria-label') || el.title || '')).slice(0, 64);
        if (!isAllowedOption(label, kind, el)) continue;
        const norm = label.toLowerCase();
        if (seen.has(norm)) continue;
        seen.add(norm);
        const description = (lines[1] && lines[1].length <= 90 ? lines[1] : '').slice(0, 90);
        const selected = el.getAttribute('aria-checked') === 'true' || el.getAttribute('aria-selected') === 'true'
          || el.getAttribute('aria-current') === 'true' || el.getAttribute('data-state') === 'checked'
          || el.getAttribute('data-state') === 'on'
          || el.classList?.contains('is-selected') || el.classList?.contains('mdc-list-item--selected')
          || Boolean(el.querySelector('[data-testid*="check" i], [data-icon="check"], mat-icon[fonticon="check"], mat-icon[data-mat-icon-name="check"], mat-icon[data-mat-icon-name="check_circle"]'))
          || (curNorm && norm === curNorm);
        const disabled = Boolean(el.disabled || el.getAttribute('aria-disabled') === 'true');
        items.push({ el, label, description, selected: Boolean(selected), disabled });
        if (items.length >= 24) return items;
      }
    }
    return items;
  }
  async function openControlMenu(trigger) {
    const before = new Set(queryPopups());
    openTrigger(trigger);
    for (let attempt = 0; attempt < 15; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 40));
      const popups = findOpenPopups(trigger, before);
      if (popups.length) return popups;
      if (attempt === 2 && trigger.getAttribute('aria-expanded') !== 'true') pointerOpenTrigger(trigger);
    }
    return [];
  }
  async function closeControlMenu(trigger, popups) {
    try {
      const esc = new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      (popups[0] || doc).dispatchEvent(esc);
      doc.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 50));
    if (trigger.isConnected && trigger.getAttribute('aria-expanded') === 'true') {
      trigger.click();
      await new Promise(resolve => setTimeout(resolve, 40));
    }
  }
  async function readControlOptions(kind) {
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    const trigger = findControlTrigger(kind);
    if (!trigger) return [];
    if (isToggleControl(trigger)) return [];
    if (trigger.localName === 'select') {
      const opts = [...(trigger.options || trigger.querySelectorAll('option'))];
      return opts.map(opt => ({
        opt,
        label: cleanUI(opt.textContent || opt.label || opt.value).slice(0, 64),
        description: '',
        selected: Boolean(opt.selected),
        disabled: Boolean(opt.disabled),
      })).filter(({ label, opt }) => isAllowedOption(label, kind, opt))
        .map(({ label, description, selected, disabled }) => ({ label, description, selected, disabled }))
        .slice(0, 24);
    }
    const currentLabel = controlLabel(trigger);
    const popups = await openControlMenu(trigger);
    try {
      return extractMenuItems(popups, currentLabel, kind).map(({ label, description, selected, disabled }) => ({ label, description, selected, disabled }));
    } finally {
      await closeControlMenu(trigger, popups);
    }
  }
  async function selectControl(kind, targetLabel) {
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    if (generating()) throw new Error('Wait for the current reply to finish.');
    const trigger = findControlTrigger(kind);
    if (!trigger || trigger.disabled || trigger.getAttribute('aria-disabled') === 'true') throw new Error('That option isn’t available right now.');
    if (isToggleControl(trigger)) {
      trigger.click();
      await new Promise(resolve => setTimeout(resolve, 80));
      return true;
    }
    const wanted = cleanUI(targetLabel).toLowerCase();
    if (!wanted || unsafeMenuAction.test(wanted)) throw new Error('That option isn’t available right now.');
    if (trigger.localName === 'select') {
      const opts = [...(trigger.options || trigger.querySelectorAll('option'))];
      const opt = opts.find(o => {
        const lbl = cleanUI(o.textContent || o.label || o.value);
        return lbl.toLowerCase() === wanted && isAllowedOption(lbl, kind, o);
      });
      if (!opt || opt.disabled) throw new Error('That option isn’t available right now.');
      for (const o of opts) o.selected = o === opt;
      try { trigger.value = opt.value; } catch {}
      const EventCtor = win.Event || Event;
      trigger.dispatchEvent(new EventCtor('input', { bubbles: true }));
      trigger.dispatchEvent(new EventCtor('change', { bubbles: true }));
      return true;
    }
    const currentLabel = controlLabel(trigger);
    const popups = await openControlMenu(trigger);
    try {
      if (!privateState().verified || generating() || !trigger.isConnected) throw new Error('That option isn’t available right now.');
      const items = extractMenuItems(popups, currentLabel, kind);
      const match = items.find(item => item.label.toLowerCase() === wanted);
      if (!match || match.disabled || !isAllowedOption(match.label, kind, match.el)) throw new Error('That option isn’t available right now.');
      match.el.click();
      for (let attempt = 0; attempt < 12; attempt++) {
        await new Promise(resolve => setTimeout(resolve, 40));
        if (attempt === 2 && match.el.isConnected && popups.some(p => p.isConnected && visible(p))) pointerOpenTrigger(match.el);
        const next = findControlTrigger(kind);
        if (!next || cleanUI(controlLabel(next)).toLowerCase() !== cleanUI(currentLabel).toLowerCase()) break;
      }
      return true;
    } finally {
      await closeControlMenu(trigger, popups);
    }
  }

  function generating(status=claudeStatus()) {
    return Boolean(status) || all('[data-is-streaming="true"]').some(node => node.closest(messageSelector) || node.querySelector(messageSelector)) ||
      (provider === 'gemini' && all('pending-response, thinking-dots-animation, model-response[aria-busy="true"], model-response .response-container[aria-busy="true"], model-response [data-test-id="loading-spinner"], model-response .avatar_spinner_animation, model-response mat-spinner, model-response mat-progress-spinner, pending-response mat-progress-spinner').length > 0) ||
      all('button,[role="button"]').some(node => chrome(node) && !node.disabled && node.getAttribute('aria-disabled') !== 'true' &&
      [node.getAttribute('data-testid'), node.getAttribute('data-test-id'), node.getAttribute('aria-label'), node.title, text(node)]
        .some(label => /^(stop generating|stop response|stop streaming|stop-button|stop generation|stop)$/i.test((label || '').trim())));
  }

  async function send(value, expiresAt) {
    if (generating()) throw new Error('Wait for the current reply to finish.');
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    const initialLimit = usageLimit();
    if (initialLimit) throw new Error(initialLimit);
    fill(value);
    // Allow controlled editors to commit the input and replace their voice/send controls.
    await new Promise(resolve => setTimeout(resolve, 50));
    const normalized = string => string.replace(/\s+/g, ' ').trim();
    const controls = () => all('button').filter(button => chrome(button) && isSendEvent({ target: button }) && !button.disabled && button.getAttribute('aria-disabled') !== 'true');
    let button, input;
    for (let attempt = 0; attempt < 20; attempt++) {
      const limit = usageLimit();
      if (limit) throw new Error(limit);
      input = composer();
      const candidates = controls();
      button = candidates.find(candidate => input?.closest('form, input-area-v2, input-container, .input-area-container')?.contains(candidate)) || (candidates.length === 1 && candidates[0]);
      if (button && input && normalized(input.value ?? text(input)) === normalized(value)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    const finalLimit = usageLimit();
    if (finalLimit) throw new Error(finalLimit);
    if (!button || !privateState().verified || generating() || !input || input !== composer() || normalized(input.value ?? text(input)) !== normalized(value)) {
      throw new Error('The private chat isn’t ready. Try sending again.');
    }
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
    const testId = button.getAttribute('data-testid') || button.getAttribute('data-test-id') || '';
    const label = (button.getAttribute('aria-label') || testId || button.getAttribute('title') || text(button)).trim();
    if (/^stop\b/i.test(label) || button.classList?.contains('stop')) return false;
    return /^(send( message| prompt|-button)?|submit( message| prompt)?|send message to .+)$/i.test(label)
      || testId === 'send-button'
      || (provider === 'gemini' && Boolean(button.classList?.contains('send-button')));
  }

  function isSaveEvent(event) {
    const button = event.target?.closest?.('button, [role="menuitem"], [role="switch"], [role="checkbox"], [role="button"]');
    if (!button || button.closest('a[href]')) return false;
    const label = (button.getAttribute('aria-label') || button.getAttribute('title') || text(button)).trim();
    if (/^(?:save(?: chat| conversation)?(?: to history)?|keep(?: this)? chat|convert to real chat|(?:turn off|disable|exit|leave|close) (?:temporary|incognito)(?: chat| mode)?|(?:save to|turn on|enable) gemini apps activity)$/i.test(label)) {
      return true;
    }
    const isActiveTempToggle = (button.matches('[data-test-id="temp-chat-button"], [data-testid="temp-chat-button"]')
      || /^(?:(?:toggle|start|enable)\s+)?(?:temporary|incognito)(?:\s+chat|\s+mode)?$/i.test(label))
      && (button.getAttribute('aria-pressed') === 'true'
        || button.getAttribute('aria-checked') === 'true'
        || button.getAttribute('aria-selected') === 'true'
        || ['true', 'page'].includes(button.getAttribute('aria-current'))
        || button.getAttribute('data-state') === 'on'
        || button.getAttribute('data-active') === 'true');
    return isActiveTempToggle;
  }
  return { privateState, enablePrivate, deferAnnouncement, dismissSidebar, messages, fill, send, generating, accountChanged, usageLimit, composerControls, readControlOptions, selectControl, showResult, closeResult, resultOpen, composer, fileCard, fileCardInfo, activityRoots, claudeStatus, claudeActivity, currentActivity, claudeStatusSelector, isSendEvent, isSaveEvent };
}
