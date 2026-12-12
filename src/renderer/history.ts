import { parseConversationId } from '../shared/ids.ts';
import { type HistoryRecordsPayload } from '../shared/ipc.ts';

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

const savedDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
let timer: number | undefined;
let queuedKey: 'Enter' | 'ArrowDown' | undefined;

function render({ records, selected, total, query }: HistoryRecordsPayload): void {
  if (query !== search.value.trim()) return;
  count.textContent = query ? `${String(records.length)} of ${String(total)}` : String(total);
  const active = document.activeElement;
  const focused = active instanceof HTMLElement ? active.dataset['id'] : undefined;
  list.replaceChildren();
  if (!records.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent = query
      ? 'No matching conversations.'
      : 'Your saved conversations will appear here.';
    list.append(empty);
  }
  for (const record of records) {
    const button = document.createElement('button');
    button.className = 'history-row';
    button.dataset['id'] = record.id;
    button.title = record.title;
    if (record.id === selected) button.setAttribute('aria-current', 'true');

    const title = document.createElement('span');
    title.className = 'history-title';
    title.textContent = record.title;
    const preview = document.createElement('span');
    preview.className = 'history-preview';
    preview.textContent = record.preview;
    const detail = document.createElement('span');
    detail.className = 'history-detail';
    const updated = new Date(record.updatedAt);
    const date = Number.isNaN(updated.getTime()) ? '' : ` · ${savedDate.format(updated)}`;
    detail.textContent = `${record.providerName}${date} · ${String(record.count)} ${record.count === 1 ? 'message' : 'messages'}`;
    button.append(title, preview, detail);
    list.append(button);
    if (record.id === focused) button.focus({ preventScroll: true });
  }
  list.removeAttribute('aria-busy');
  if (focused && document.activeElement === document.body) search.focus();
  if (queuedKey && document.activeElement === search) firstResult(queuedKey);
  queuedKey = undefined;
}

function firstResult(key: 'Enter' | 'ArrowDown'): void {
  if (list.hasAttribute('aria-busy')) {
    queuedKey = key;
    return;
  }
  const first = list.querySelector('button');
  if (key === 'Enter') first?.click();
  else first?.focus();
}

search.addEventListener('input', () => {
  clearTimeout(timer);
  queuedKey = undefined;
  list.setAttribute('aria-busy', 'true');
  list.replaceChildren();
  count.textContent = 'Searching…';
  const query = search.value.trim();
  timer = window.setTimeout(
    () => {
      window.justChat.historyAction('search', query);
    },
    query ? 100 : 0,
  );
});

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
  if (event.isComposing) return;
  if (event.key === 'Escape' || event.key === 'F6') {
    event.preventDefault();
    window.justChat.historyAction('close');
  } else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.focus();
  } else if (event.target === search && (event.key === 'Enter' || event.key === 'ArrowDown')) {
    event.preventDefault();
    firstResult(event.key);
  } else if (event.target instanceof HTMLButtonElement && list.contains(event.target)) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    event.preventDefault();
    const next =
      event.key === 'ArrowUp'
        ? (event.target.previousElementSibling ?? search)
        : event.target.nextElementSibling;
    if (next instanceof HTMLElement) next.focus();
  }
});

window.justChat.onHistoryRecords(render);

window.justChat.onHistoryPanel(open => {
  panel.inert = !open;
  panel.classList.toggle('open', open);
  if (open) search.focus();
  else {
    clearTimeout(timer);
    queuedKey = undefined;
    search.value = '';
  }
});
