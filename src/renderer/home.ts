import { MISTRAL_ID, type ProviderId } from '../shared/ids.ts';
import { type ProviderConfig } from '../shared/providers.ts';

interface CardHelpers {
  readonly escape: (value: string) => string;
  readonly icon: (name: string) => string;
}

// Setup opens a real sign-in flow. Only confirmed accounts can start a chat.
export function providerCards(
  providers: readonly ProviderConfig[],
  { escape, icon }: CardHelpers,
  confirmed?: readonly ProviderId[],
): string {
  return providers
    .toSorted((a, b) => Number(a.id === MISTRAL_ID) - Number(b.id === MISTRAL_ID))
    .map(({ id, name, privateName }) => {
      const connected = confirmed?.includes(id);
      const action = confirmed ? 'setup-connect' : 'new';
      const label = confirmed ? (connected ? 'Signed in to' : 'Sign in to') : 'Chat with';
      return `<button type="button" class="provider-card ${confirmed ? 'setup-card' : 'launcher-choice'}" data-provider="${escape(id)}"
      ${connected ? 'disabled' : `data-action="${action}"`} aria-label="${label} ${escape(name)}, ${escape(privateName)} chat">
      <img class="provider-icon" src="../../assets/providers/${escape(id)}.png" alt="">
      <strong>${escape(name)}</strong><small>${escape(privateName)} chat</small>
      <span class="card-action">${icon(confirmed ? (connected ? 'check' : 'plus') : 'arrow')}${confirmed ? (connected ? 'Signed in' : 'Sign in') : ''}</span>
      <img class="botany" src="../../assets/stillwater/${escape(id)}.svg" alt="">
    </button>`;
    })
    .join('');
}

export function renderHome(providers: readonly ProviderConfig[], helpers: CardHelpers): string {
  return `<section class="launcher" aria-labelledby="launcher-title">
      <h2 id="launcher-title">Start a conversation</h2>
      ${
        providers.length
          ? `<div class="launcher-list" role="group" aria-label="Choose a service">${providerCards(providers, helpers)}</div>`
          : '<button type="button" class="launcher-choice shell-tool shell-primary" data-action="providers">Sign in</button>'
      }
  </section>`;
}
