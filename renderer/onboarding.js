// The shell owns these controls. The provider website occupies only #setup-auth-view.
export function renderOnboarding({ step, providers, selected, confirmed, auth }, { escape, icon }) {
  const heading = text => `<h1 id="setup-title" tabindex="-1">${text}</h1>`;
  const button = (action, label, options = '') =>
    `<button type="button" data-action="${action}" ${options}>${label}</button>`;
  const back = (action, label) => button(action, icon('back') + label, 'class="setup-back"');
  const mark = '<span class="setup-emblem" aria-hidden="true"></span>';
  const nameplate = p => `<span class="setup-provider-mark" aria-hidden="true">${escape(p.mark)}</span>
    <span class="setup-provider-info"><strong>${escape(p.name)}</strong>
    <span>${escape(p.privateName)} chat</span></span>`;

  if (auth) {
    const p = providers.find(p => p.id === auth.provider);
    return `<section class="setup-auth" data-step="auth" data-provider="${escape(p.id)}" aria-labelledby="setup-title">
      <header class="setup-auth-header">
        ${back('setup-close', 'Back to providers')}
        <div class="setup-auth-controls">
          ${p.id === 'claude' ? button('setup-paste-link', 'Paste email link', 'class="setup-secondary" aria-controls="claude-sign-in"') : ''}
          ${button('setup-confirm', 'I’ve signed in' + icon('check'), 'class="setup-primary"')}
        </div>
      </header>
      <div class="setup-site-heading">
        <div>${heading(`Sign in to ${escape(p.name)}`)}
        <p>Sign in on the website below. Open your account menu, then choose “I’ve signed in”.</p></div>
        <div class="setup-site-host">${icon('lock')}<bdi id="setup-host"></bdi></div>
      </div>
      <div class="setup-site-status" role="status"><span id="setup-load-status"></span>
        ${button('setup-retry', 'Retry', 'class="setup-secondary" hidden')}
      </div>
      <div id="setup-auth-view" tabindex="0" role="group" aria-label="${escape(p.name)} sign-in website"></div>
    </section>`;
  }

  let content;
  if (step === 'welcome') {
    content = `${mark}${heading('Welcome to Just Chat')}
      <p class="setup-intro">Connect your AI accounts here, then choose who to chat with.</p>
      <div class="setup-explainer">
        <section>${icon('shield')}<h2>Chat in private mode</h2>
          <p>Chat on the provider’s official site. Just Chat checks for its Incognito or Temporary indicator before enabling Send. Each provider sets its own retention policy.</p>
        </section>
        <section>${icon('folder')}<h2>Keep a local transcript</h2>
          <p>Revisit conversations in History. Transcripts are saved as unencrypted text on this computer, so anyone with access to those files can read them.</p>
        </section>
      </div>
      ${button('setup-choose', 'Choose providers' + icon('arrow'), 'class="setup-primary"')}`;
  } else if (step === 'choose') {
    content = `${back('setup-welcome', 'Welcome')}
      ${heading('Choose your providers')}
      <p class="setup-intro">Select the accounts you’d like to use. You can change these in Settings.</p>
      <fieldset class="setup-list" aria-labelledby="setup-title">
        ${providers.map(p => `<label class="setup-row setup-choice" data-provider="${escape(p.id)}">
          ${nameplate(p)}<input type="checkbox" name="setup-provider" value="${escape(p.id)}" data-provider="${escape(p.id)}" ${selected.includes(p.id) ? 'checked' : ''}>
        </label>`).join('')}
      </fieldset>
      ${button('setup-select', 'Continue' + icon('arrow'), 'class="setup-primary"' + (selected.length ? '' : ' disabled'))}`;
  } else {
    const ready = selected.length > 0 && selected.every(id => confirmed.includes(id));
    content = `${back('setup-choose', 'Change providers')}
      ${heading(ready ? 'Your providers are connected' : 'Connect your providers')}
      <p class="setup-intro">${ready ? 'Your accounts are ready to use in Just Chat.' : 'Sign in to each provider on its official website, here in this window.'}</p>
      <ul class="setup-list" aria-label="Provider connections">
        ${providers.filter(p => selected.includes(p.id)).map(p => `<li class="setup-row" data-provider="${escape(p.id)}">
          ${nameplate(p)}${confirmed.includes(p.id)
            ? `<span class="setup-connected">${icon('check')}Connected</span>${button('setup-connect', 'Sign in again', `class="setup-secondary" data-provider="${escape(p.id)}" aria-label="Sign in to ${escape(p.name)} again"`)}`
            : button('setup-connect', 'Sign in' + icon('arrow'), `class="setup-secondary" data-provider="${escape(p.id)}" aria-label="Sign in to ${escape(p.name)}"`)}
        </li>`).join('')}
      </ul>
      ${button('setup-finish', 'Continue to chats' + icon('arrow'), 'class="setup-primary"' + (ready ? '' : ' disabled'))}`;
  }
  return `<section class="setup-page" data-step="${escape(step)}" aria-labelledby="setup-title">
    <div class="setup-content">${content}</div>
  </section>`;
}

// Keep the native view anchor, focused controls and Claude email form stable during navigation.
export function updateAuthStatus(workspace, auth) {
  workspace.querySelector('#setup-host').textContent = auth.host || 'Opening site…';
  const status = workspace.querySelector('.setup-site-status');
  status.hidden = !auth.error && !auth.loading;
  status.querySelector('#setup-load-status').textContent = auth.error || (auth.loading ? 'Loading website…' : '');
  status.querySelector('[data-action="setup-retry"]').hidden = !auth.error;
  workspace.querySelector('[data-action="setup-confirm"]').disabled = Boolean(auth.loading || auth.error);
}
