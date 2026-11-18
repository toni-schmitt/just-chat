// This function is bundled into a sandboxed preload. Keep it self-contained.
// A launch URL is a hint, never proof of private mode.
export function createAdapter(provider, doc, win) {
  const messageSelector = '[data-message-author-role], [data-message-role], [data-testid="user-message"], [data-testid="assistant-message"], .font-user-message, .font-claude-message';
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
    ? '#prompt-textarea, textarea[data-testid="prompt-textarea"]'
    : provider === 'claude'
      ? '[contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"]'
      : 'textarea[placeholder], [contenteditable="true"][role="textbox"], .ProseMirror[contenteditable="true"]')[0];

  function privateState() {
    if (provider === 'mistral') {
      // Vibe renders a native exit link only while its Temporary Chat is active.
      const route = win.location?.pathname.replace(/\/$/, '');
      const onTemporaryRoute = route === '/work/temporary-chat' || route === '/incognito';
      const exit = onTemporaryRoute && all('a[href][aria-label]').find(link =>
        chrome(link) && !link.closest('[role="menu"], [role="menuitem"]')
        && /^exit (?:temporary chat|incognito(?: chat)?)$/i.test(link.getAttribute('aria-label')));
      return exit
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
    if (privateState().verified) return true;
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

  function messages() {
    const nodes = all(messageSelector).filter(node => !node.parentElement?.closest(messageSelector));
    return nodes.map(node => {
      const author = node.getAttribute('data-message-author-role') || node.getAttribute('data-message-role');
      const role = author === 'user' || node.matches('[data-testid="user-message"], .font-user-message') ? 'user' : 'assistant';
      if (author && !['user', 'assistant'].includes(author)) return null;
      const contentNode = node.querySelector(role === 'assistant' ? '.markdown, [data-testid="message-content"]' : '[data-testid="message-content"], .whitespace-pre-wrap') || node;
      const content = text(contentNode);
      return content ? { role, content } : null;
    }).filter(Boolean);
  }

  function fill(value) {
    if (!privateState().verified) throw new Error('Private mode is not verified.');
    const input = composer();
    if (!input) throw new Error('Just Chat couldn’t find the message box.');
    input.focus();
    if (input.tagName === 'TEXTAREA') {
      const setter = Object.getOwnPropertyDescriptor(win.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(input, value);
      input.dispatchEvent(new win.Event('input', { bubbles: true }));
    } else {
      const selection = win.getSelection();
      const range = doc.createRange();
      range.selectNodeContents(input);
      selection.removeAllRanges(); selection.addRange(range);
      if (!doc.execCommand('insertText', false, value)) throw new Error('Just Chat couldn’t add your saved messages to the draft.');
    }
    return true;
  }

  function isSendEvent(event) {
    const target = event.target;
    if (!target?.closest) return false;
    const input = composer();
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
    return /^(save( chat| conversation)?( to history)?|keep( this)? chat|turn off (temporary|incognito)( chat| mode)?)$/i.test(label);
  }
  return { privateState, enablePrivate, messages, fill, composer, isSendEvent, isSaveEvent };
}
