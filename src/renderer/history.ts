import type { RawProviderId } from '../shared/ids.ts';
import type { HistoryRecordsPayload } from '../shared/ipc.ts';
import { PROVIDER_NAMES } from '../shared/provider-names.ts';
import { setText } from './dom.ts';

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

const selection = document.querySelector('#history-filter');
if (!(selection instanceof HTMLSelectElement)) throw new Error('Missing provider filter');
const filter = selection;
for (const [id, name] of Object.entries(PROVIDER_NAMES)) filter.add(new Option(name, id));
let latest: HistoryRecordsPayload | undefined;
filter.addEventListener('change', () => {
  if (latest) render(latest);
});
requireHTMLElement('#close-history').addEventListener('click', () => {
  window.justChat.historyAction('close');
});

let savedDate: Intl.DateTimeFormat | undefined;
let timer: number | undefined;
let queuedKey: 'Enter' | 'ArrowDown' | undefined;
let revision = 0;
type Summary = HistoryRecordsPayload['records'][number];
interface Row {
  readonly record: Summary;
  readonly button: HTMLButtonElement;
}
let displayed = new Map<string, Row>();
let displayedFilter = '';

function sameSummary(a: Summary, b: Summary): boolean {
  return (
    a.provider === b.provider &&
    a.title === b.title &&
    a.opening === b.opening &&
    a.preview === b.preview &&
    a.count === b.count &&
    a.updatedAt === b.updatedAt
  );
}

function render(payload: HistoryRecordsPayload): void {
  const { selected, total, query } = payload;
  if (panel.inert || query !== search.value.trim()) return;
  const current = ++revision;
  const previous = latest?.query === query && displayedFilter === filter.value ? displayed : null;
  const priorSelection = latest?.selected;
  displayedFilter = filter.value;
  displayed = new Map();
  latest = payload;
  const records = filter.value
    ? payload.records.filter(item => item.provider === filter.value)
    : payload.records;
  setText(
    count,
    query || filter.value ? `${String(records.length)} of ${String(total)}` : String(total),
  );
  const active = document.activeElement;
  const focused = active instanceof HTMLElement ? active.dataset['id'] : undefined;
  function row(record: Summary) {
    const prior = previous?.get(record.id);
    if (prior && sameSummary(prior.record, record)) {
      if (selected !== priorSelection) {
        if (record.id === selected) prior.button.setAttribute('aria-current', 'true');
        else if (record.id === priorSelection) prior.button.removeAttribute('aria-current');
      }
      displayed.set(record.id, prior);
      return prior.button;
    }
    const button = document.createElement('button');
    button.className = 'history-row';
    button.dataset['id'] = record.id;
    button.title = record.title;
    if (record.id === selected) button.setAttribute('aria-current', 'true');

    const logo = document.createElement('img');
    logo.className = 'provider-icon';
    logo.alt = '';
    logo.src = `../../assets/providers/${record.provider}.png`;
    const copy = document.createElement('span');
    copy.className = 'history-copy';
    const title = document.createElement('span');
    title.className = 'history-title';
    title.textContent = record.title;
    const preview = document.createElement('span');
    preview.className = 'history-preview';
    const lines = [record.opening, record.preview].filter(text => text && text !== record.title);
    preview.textContent = [...new Set(lines)].join('  ·  ');
    copy.append(title, preview);
    const detail = document.createElement('span');
    detail.className = 'history-detail';
    const provider: RawProviderId = record.provider;
    detail.textContent = `${PROVIDER_NAMES[provider]} · ${String(record.count)} ${record.count === 1 ? 'message' : 'messages'}`;
    const updated = new Date(record.updatedAt);
    if (!Number.isNaN(updated.getTime())) {
      const date = document.createElement('time');
      date.dateTime = updated.toISOString();
      savedDate ??= new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
      date.textContent = savedDate.format(updated);
      detail.append(date);
    }
    button.append(logo, copy, detail);
    displayed.set(record.id, { record, button });
    return button;
  }
  // Fill the viewport first. Yield between later batches so typing, scrolling
  // and closing History can interrupt a long list without leaving stale rows.
  const first = Math.max(
    48,
    previous?.size ?? 0,
    focused ? records.findIndex(item => item.id === focused) + 1 : 0,
  );
  const rows = records.slice(0, first).map(row);
  if (!records.length) {
    const empty = document.createElement('p');
    empty.className = 'history-empty';
    empty.textContent =
      query || filter.value ? 'No matching chats.' : 'Your saved chats will appear here.';
    list.replaceChildren(empty);
  } else if (previous?.size) {
    // A reply may be saved while someone reads an older chat in History.
    // Leave unchanged buttons and their measured heights in the document.
    for (const [id, prior] of previous) {
      if (displayed.get(id) !== prior) prior.button.remove();
    }
    let before = list.firstElementChild;
    for (const button of rows) {
      if (button === before) before = button.nextElementSibling;
      else list.insertBefore(button, before);
    }
  } else list.replaceChildren(...rows);
  async function appendRemaining() {
    for (let i = first; i < records.length; i += 96) {
      await window.scheduler.yield();
      if (current !== revision) return;
      list.append(...records.slice(i, i + 96).map(row));
    }
  }
  void appendRemaining();
  list.inert = false;
  list.removeAttribute('aria-busy');
  if (focused && document.activeElement !== active)
    (displayed.get(focused)?.button ?? search).focus({ preventScroll: true });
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
  revision++;
  clearTimeout(timer);
  queuedKey = undefined;
  list.setAttribute('aria-busy', 'true');
  // Keep the last results in place until the new query resolves. They must
  // not respond to pointer or keyboard events in the meantime.
  list.inert = true;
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
  if (list.inert) return;
  const target = event.target;
  if (!(target instanceof Element)) return;
  const button = target.closest('button[data-id]');
  if (!(button instanceof HTMLButtonElement)) return;
  // Only select a validated record in the current result set.
  const id = button.dataset['id'];
  const row = id && displayed.get(id);
  if (row && row.button === button) window.justChat.historyAction('select', row.record.id);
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
  if (open) {
    list.inert = true;
    list.setAttribute('aria-busy', 'true');
    count.textContent = 'Loading chats…';
    search.focus();
  } else {
    revision++;
    clearTimeout(timer);
    queuedKey = undefined;
    search.value = '';
    filter.value = '';
    count.textContent = '';
    list.replaceChildren();
    list.removeAttribute('aria-busy');
    list.inert = false;
    displayed.clear();
    latest = undefined;
  }
});
