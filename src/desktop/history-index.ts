import type { ConversationId } from '../shared/ids.ts';
import type { RecordSummary } from '../shared/models.ts';
import type { Archive } from './archive.ts';

function newestFirst(a: RecordSummary, b: RecordSummary): number {
  return b.updatedAt.localeCompare(a.updatedAt);
}

// The launcher never needs to open a conversation file. The first request
// for History scans once, even if the user closes and immediately reopens it.
export class HistoryIndex {
  records: RecordSummary[] = [];
  private loaded = false;
  private pending: Promise<void> | undefined;
  private changes = new Map<ConversationId, RecordSummary | null>();

  load(archive: Pick<Archive, 'list'>, refresh = false): Promise<void> {
    if (this.pending) return this.pending;
    if (this.loaded && !refresh) return Promise.resolve();
    this.pending = archive
      .list()
      .then(records => {
        // A live reply can be saved or deleted while the directory is being read.
        // The last acknowledged change wins over the scan, including deletions.
        if (this.changes.size) {
          records = records.filter(record => !this.changes.has(record.id));
          for (const change of this.changes.values()) if (change) records.push(change);
          records.sort(newestFirst);
        }
        this.records = records;
        this.loaded = true;
      })
      .finally(() => {
        this.changes.clear();
        this.pending = undefined;
      });
    return this.pending;
  }

  save(summary: RecordSummary): void {
    if (this.pending) this.changes.set(summary.id, summary);
    // The existing rows are already ordered. A streaming save normally goes
    // straight to the front, including when two updates share a timestamp.
    const records = this.records.filter(item => item.id !== summary.id);
    const at = records.findIndex(item => newestFirst(summary, item) <= 0);
    records.splice(at === -1 ? records.length : at, 0, summary);
    this.records = records;
  }

  remove(id: ConversationId): void {
    if (this.pending) this.changes.set(id, null);
    this.records = this.records.filter(item => item.id !== id);
  }
}
