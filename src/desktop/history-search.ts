import { type RecordSummary } from '../shared/models.ts';
import { providerFor } from '../shared/providers.ts';
import { type Archive } from './archive.ts';

function searchText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase();
}

export function createHistorySearch(archive: Archive) {
  // A save replaces the summary. Cache only while History is open and
  // keep searching from disk after the cache fills.
  const text = new WeakMap<RecordSummary, string>();
  let remaining = 8_000_000;
  let previous = '';
  let matches = new WeakMap<RecordSummary, boolean>();

  async function messageText(
    record: RecordSummary,
    signal: AbortSignal,
  ): Promise<string | undefined> {
    const cached = text.get(record);
    if (cached !== undefined) return cached;
    const { messages } = await archive.get(record.id);
    if (signal.aborted) return undefined;
    // Queries contain no line breaks, so a phrase cannot span two messages.
    const content = messages.map(message => searchText(message.content)).join('\n');
    if (content.length <= remaining) {
      text.set(record, content);
      remaining -= content.length;
    }
    return content;
  }

  return async (
    query: string,
    records: readonly RecordSummary[],
    signal: AbortSignal,
  ): Promise<RecordSummary[]> => {
    const needle = searchText(query);
    if (previous !== needle) {
      previous = needle;
      matches = new WeakMap();
    }
    const current = matches;
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, records.length) }, async () => {
      while (!signal.aborted && cursor < records.length) {
        const record = records[cursor++];
        if (!record || current.has(record)) continue;
        if (
          searchText(record.title).includes(needle) ||
          searchText(providerFor(record.provider).name).includes(needle)
        ) {
          current.set(record, true);
          continue;
        }
        try {
          const content = await messageText(record, signal);
          if (content !== undefined) current.set(record, content.includes(needle));
        } catch {
          // A damaged or deleted chat must not hide other results.
          current.set(record, false);
        }
      }
    });
    await Promise.all(workers);
    return records.filter(record => current.get(record));
  };
}
