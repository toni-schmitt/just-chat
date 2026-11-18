// The shell owns these controls. The provider website occupies only #setup-auth-view.
export function renderOnboarding({ step, providers, confirmed, auth }, { escape, icon }) {
  const heading = text => `<h1 id="setup-title" tabindex="-1">${text}</h1>`;
  const button = (action, label, options = '') =>
    `<button type="button" data-action="${action}" ${options}>${label}</button>`;
  const back = (action, label) => button(action, icon('back') + label, 'class="setup-back"');
  const mark = '<span class="setup-emblem" aria-hidden="true"></span>';
  if (auth) {
    const p = providers.find(p => p.id === auth.provider);
    return `<section class="setup-auth" data-step="auth" data-provider="${escape(p.id)}" aria-labelledby="setup-title">
      <header class="setup-auth-header">
        ${back('setup-close', 'Back to providers')}
        <div class="setup-auth-controls">
          ${p.id === 'claude' ? button('setup-paste-link', 'Paste email link', 'class="setup-secondary" aria-haspopup="dialog"') : ''}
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
      ${button('setup-start', 'Connect providers' + icon('arrow'), 'class="setup-primary"')}`;
  } else {
    content = `${back('setup-welcome', 'Welcome')}
      ${heading('Connect your providers')}
      <p class="setup-intro">Sign in to the providers you want to use. You can continue once one is connected.</p>
      ${renderProviderList(providers, confirmed, { escape, icon })}
      ${button('setup-finish', 'Continue to chats' + icon('arrow'), 'class="setup-primary"' + (confirmed.length ? '' : ' disabled'))}`;
  }
  return `<section class="setup-page" data-step="${escape(step)}" aria-labelledby="setup-title">
    <div class="setup-content">${content}</div>
  </section>`;
}

export function renderProviderList(providers, confirmed, { escape, icon }, settings = false) {
  return `<ul class="setup-list" aria-label="Provider connections">
    ${providers.map(p => {
      const connected = confirmed.includes(p.id);
      const action = connected ? 'provider-sign-out' : 'setup-connect';
      const label = connected ? 'Sign out' : 'Sign in';
      return `<li class="setup-row" data-provider="${escape(p.id)}">
        <img class="provider-icon" src="../assets/providers/${escape(p.id)}.png" alt="" width="38" height="38">
        <span class="setup-provider-info"><strong>${escape(p.name)}</strong><span>${escape(p.privateName)} chat</span></span>
        ${connected ? `<span class="setup-connected">${icon('check')}Connected</span>` : ''}
        ${!connected || settings ? `<button type="button" data-action="${action}" data-provider="${escape(p.id)}"
          class="setup-secondary" aria-label="${label} ${connected ? 'of' : 'to'} ${escape(p.name)}">${label}</button>` : ''}
      </li>`;
    }).join('')}
  </ul>`;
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
