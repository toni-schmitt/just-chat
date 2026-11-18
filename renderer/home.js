const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHTML = value => String(value).replace(/[&<>"']/g, character => entities[character]);

export function renderHome(providers) {
  const choices = providers.map(({ id, name, mark, privateName }) => `
    <li>
      <button type="button" class="launcher-choice" data-action="new" data-provider="${escapeHTML(id)}">
        <span class="launcher-mark" aria-hidden="true">${escapeHTML(mark)}</span>
        <span class="launcher-name">${escapeHTML(name)}</span>
        <span class="launcher-mode">${escapeHTML(privateName)} chat</span>
        <span class="launcher-arrow" aria-hidden="true">→</span>
      </button>
    </li>`).join('');

  return `<section class="launcher" aria-labelledby="launcher-title">
    <div class="launcher-content">
      <span class="stillpoint-mark" aria-hidden="true"></span>
      <h2 id="launcher-title">Choose a provider</h2>
      ${choices ? `<ul class="launcher-list">${choices}</ul>` : '<p class="launcher-empty">No providers available.</p>'}
    </div>
  </section>`;
}
