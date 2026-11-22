import { parseConversationId, type ConversationId } from '../shared/ids.ts';
import { type HistoryRecordItem } from '../shared/ipc.ts';

function requireHTMLElement(selector: string): HTMLElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLElement)) throw new Error(`Missing element: ${selector}`);
  return el;
}

function requireInputElement(selector: string): HTMLInputElement {
  const el = document.querySelector(selector);
  if (!(el instanceof HTMLInputElement)) throw new Error(`Missing input: ${selector}`);
  return el;
}

const panel = requireHTMLElement('#history');
const search = requireInputElement('#search');
const list = requireHTMLElement('#conversation-list');
const count = requireHTMLElement('#chat-count');
const folderButton = requireHTMLElement('.history-folder');

let records: HistoryRecordItem[] = [];
let selected: ConversationId | null = null;

function render(): void {
  const query = search.value.trim().toLowerCase();
  const matches = records.filter(({ title, preview, providerName }) =>
    `${title} ${preview} ${providerName}`.toLowerCase().includes(query),
  );
  count.textContent = query
    ? `${String(matches.length)} of ${String(records.length)}`
    : String(records.length);
  const active = document.activeElement;
  const focused = active instanceof HTMLElement ? active.dataset['id'] : undefined;
  list.replaceChildren();
  if (!matches.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = query
      ? 'No matching conversations.'
      : 'Your saved conversations will appear here.';
    list.append(empty);
  }
  for (const record of matches) {
    const button = document.createElement('button');
    button.className = 'history-row';
    button.dataset['id'] = record.id;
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
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest('button[data-id]');
  if (!(button instanceof HTMLButtonElement)) return;
  const rawId = button.dataset['id'];
  if (!rawId) return;
  try {
    window.justChat.historyAction('select', parseConversationId(rawId));
  } catch {
    // ignore invalid ID
  }
});

folderButton.addEventListener('click', () => {
  window.justChat.historyAction('folder');
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape' || event.key === 'F6') {
    event.preventDefault();
    window.justChat.historyAction('close');
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.focus();
  } else if (event.target === search && event.key === 'Enter') {
    const first = list.querySelector('button');
    if (first instanceof HTMLButtonElement) first.click();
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
