const panel = document.querySelector('#history');
const search = document.querySelector('#search');
const list = document.querySelector('#conversation-list');
const count = document.querySelector('#chat-count');
let records = [];
let selected = '';

function render() {
  const query = search.value.trim().toLowerCase();
  const matches = records.filter(({ title, preview, providerName }) => `${title} ${preview} ${providerName}`.toLowerCase().includes(query));
  count.textContent = query ? `${matches.length} of ${records.length}` : records.length;
  const focused = document.activeElement?.dataset.id;
  list.replaceChildren();
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = query ? 'No matching conversations.' : 'Your saved conversations will appear here.';
    list.append(empty);
  }
  for (const record of matches) {
    const button = document.createElement('button');
    button.className = 'history-row';
    button.dataset.id = record.id;
    button.title = record.title;
    if (record.id === selected) button.setAttribute('aria-current', 'true');

    const title = document.createElement('span');
    title.className = 'history-title';
    title.textContent = record.title;
    const detail = document.createElement('span');
    detail.className = 'history-detail';
    detail.textContent = `${record.providerName} · ${new Date(record.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
    button.append(title, detail);
    list.append(button);
    if (record.id === focused) button.focus({ preventScroll: true });
  }
}
search.addEventListener('input', render);
list.addEventListener('click', event => {
  const button = event.target.closest('button[data-id]');
  if (button) window.justChat.historyAction('select', button.dataset.id);
});
document.querySelector('.history-folder').addEventListener('click', () => window.justChat.historyAction('folder'));
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' || event.key === 'F6') {
    event.preventDefault();
    window.justChat.historyAction('close');
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.focus();
  } else if (event.target === search && event.key === 'Enter') {
    list.querySelector('button')?.click();
  }
});
window.justChat.onHistoryRecords(next => {
  records = next.records;
  selected = next.selected;
  render();
});
window.justChat.onHistoryPanel(open => {
  panel.inert = !open;
  panel.classList.toggle('open', open);
  if (open) search.focus();
});
