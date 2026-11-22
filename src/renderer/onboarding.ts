import { CLAUDE_ID, type ProviderId } from '../shared/ids.ts';
import { type AuthViewState, type SetupStep } from '../shared/models.ts';
import { type ProviderConfig } from '../shared/providers.ts';

export interface OnboardingHelpers {
  readonly escape: (value: string) => string;
  readonly icon: (name: string) => string;
}

export interface OnboardingViewModel {
  readonly step: SetupStep;
  readonly providers: readonly ProviderConfig[];
  readonly confirmed: readonly ProviderId[];
  readonly auth: AuthViewState | null;
}

// The shell owns these controls. The provider website occupies only #setup-auth-view.
export function renderOnboarding(
  { step, providers, confirmed, auth }: OnboardingViewModel,
  { escape, icon }: OnboardingHelpers,
): string {
  const heading = (text: string): string => `<h1 id="setup-title" tabindex="-1">${text}</h1>`;
  const button = (action: string, label: string, options = ''): string =>
    `<button type="button" data-action="${action}" ${options}>${label}</button>`;
  const back = (action: string, label: string): string =>
    button(action, icon('back') + label, 'class="setup-back"');
  const mark = '<span class="setup-emblem" aria-hidden="true"></span>';

  if (auth) {
    const p = providers.find(item => item.id === auth.provider);
    if (!p) return '';
    return `<section class="setup-auth" data-step="auth" data-provider="${escape(p.id)}" aria-labelledby="setup-title">
      <header class="setup-auth-header">
        ${back('setup-close', 'Back to accounts')}
        <div class="setup-auth-controls">
          ${p.id === CLAUDE_ID ? button('setup-paste-link', 'Paste email link', 'class="setup-secondary" aria-haspopup="dialog"') : ''}
          ${button('setup-confirm', `I’ve signed in${icon('check')}`, 'class="setup-primary"')}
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

  let content: string;
  if (step === 'welcome') {
    content = `${mark}${heading('Welcome to Just Chat')}
      <div class="setup-explainer">
        <section>${icon('shield')}<h2>Chat in private mode</h2>
          <p>Chat on the provider’s official site. Just Chat checks for its Incognito or Temporary indicator before enabling Send. Each provider sets its own retention policy.</p>
        </section>
        <section>${icon('folder')}<h2>Save chats on this computer</h2>
          <p>Find saved chats in History. The files are unencrypted, so anyone with access to them can read them.</p>
        </section>
      </div>
      ${button('setup-start', `Set up accounts${icon('arrow')}`, 'class="setup-primary"')}`;
  } else {
    content = `${back('setup-welcome', 'Welcome')}
      ${heading('Sign in to your accounts')}
      <p class="setup-intro">Sign in to at least one account to continue.</p>
      ${renderProviderList(providers, confirmed, { escape, icon })}
      ${button('setup-finish', `Continue to chats${icon('arrow')}`, `class="setup-primary"${confirmed.length ? '' : ' disabled'}`)}`;
  }
  return `<section class="setup-page" data-step="${escape(step)}" aria-labelledby="setup-title">
    <div class="setup-content">${content}</div>
  </section>`;
}

export function renderProviderList(
  providers: readonly ProviderConfig[],
  confirmed: readonly ProviderId[],
  { escape, icon }: OnboardingHelpers,
  settings = false,
): string {
  return `<ul class="setup-list" aria-label="Accounts">
    ${providers
      .map(p => {
        const connected = confirmed.includes(p.id);
        const action = connected ? 'provider-sign-out' : 'setup-connect';
        const label = connected ? 'Sign out' : 'Sign in';
        return `<li class="setup-row" data-provider="${escape(p.id)}">
        <img class="provider-icon" src="../../assets/providers/${escape(p.id)}.png" alt="" width="38" height="38">
        <span class="setup-provider-info"><strong>${escape(p.name)}</strong><span>${escape(p.privateName)} chat</span></span>
        ${connected ? `<span class="setup-connected">${icon('check')}Signed in</span>` : ''}
        ${
          !connected || settings
            ? `<button type="button" data-action="${action}" data-provider="${escape(p.id)}"
          class="setup-secondary" aria-label="${label} ${connected ? 'of' : 'to'} ${escape(p.name)}">${label}</button>`
            : ''
        }
      </li>`;
      })
      .join('')}
  </ul>`;
}

// Keep the native view anchor, focused controls and Claude email form stable during navigation.
export function updateAuthStatus(workspace: HTMLElement, auth: AuthViewState): void {
  const host = workspace.querySelector('#setup-host');
  if (host) host.textContent = auth.host || 'Opening site…';
  const status = workspace.querySelector('.setup-site-status');
  if (status instanceof HTMLElement) {
    status.hidden = !auth.error && !auth.loading;
    const loadStatus = status.querySelector('#setup-load-status');
    if (loadStatus) {
      loadStatus.textContent = auth.error || (auth.loading ? 'Loading website…' : '');
    }
    const retry = status.querySelector('[data-action="setup-retry"]');
    if (retry instanceof HTMLElement) retry.hidden = !auth.error;
  }
  const confirmBtn = workspace.querySelector('[data-action="setup-confirm"]');
  if (confirmBtn instanceof HTMLButtonElement) {
    confirmBtn.disabled = Boolean(auth.loading || auth.error);
  }
}
