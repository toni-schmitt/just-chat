import { type RecordSummary } from '../shared/models.ts';
import { providerFor } from '../shared/providers.ts';
import { type Archive } from './archive.ts';

function searchText(text: string): string {
  return text.replace(/\s+/gu, ' ').trim().toLowerCase();
}

export function historySearch(archive: Archive, query: string) {
  const needle = searchText(query);
  // A save replaces just that chat's summary. Keep only the match decision
  // for unchanged summaries while the same search is open.
  const matches = new WeakMap<RecordSummary, boolean>();

  return async (
    records: readonly RecordSummary[],
    signal: AbortSignal,
  ): Promise<RecordSummary[]> => {
    let cursor = 0;
    const workers = Array.from({ length: Math.min(4, records.length) }, async () => {
      while (!signal.aborted && cursor < records.length) {
        const record = records[cursor++];
        if (!record || matches.has(record)) continue;
        if (
          searchText(record.title).includes(needle) ||
          searchText(providerFor(record.provider).name).includes(needle)
        ) {
          matches.set(record, true);
          continue;
        }
        try {
          const { messages } = await archive.get(record.id);
          matches.set(
            record,
            messages.some(message => searchText(message.content).includes(needle)),
          );
        } catch {
          // A damaged or deleted chat must not hide other results.
          matches.set(record, false);
        }
      }
    });
    await Promise.all(workers);
    return records.filter(record => matches.get(record));
  };
}
