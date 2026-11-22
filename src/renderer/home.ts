import { type ProviderConfig } from '../shared/providers.ts';

const entities: Readonly<Record<string, string>> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

const escapeHTML = (value: string): string =>
  value.replace(/[&<>"']/g, character => entities[character] ?? character);

export function renderHome(providers: readonly ProviderConfig[]): string {
  const choices = providers
    .map(
      ({ id, name, privateName }) => `
    <button type="button" class="launcher-choice" data-action="new" data-provider="${escapeHTML(id)}"
      title="${escapeHTML(name)} · ${escapeHTML(privateName)} chat">
      <img class="provider-icon" src="../../assets/providers/${escapeHTML(id)}.png" alt="" width="20" height="20">
      ${escapeHTML(name)}
    </button>`,
    )
    .join('');

  return `<section class="launcher" aria-labelledby="launcher-title">
    <div class="launcher-content">
      <span class="stillpoint-mark" aria-hidden="true"></span>
      <h2 id="launcher-title">Start a conversation</h2>
      ${
        choices
          ? `<div class="launcher-list" role="group" aria-label="Choose a provider">${choices}</div>`
          : '<p class="launcher-empty"><button type="button" class="launcher-choice" data-action="providers">Set up accounts</button></p>'
      }
    </div>
  </section>`;
}
