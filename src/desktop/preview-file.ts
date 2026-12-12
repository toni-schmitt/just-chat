export const MAX_PREVIEW_BYTES = 8 * 1024 * 1024;
export class PreviewError extends Error {}

export function acceptsPreview(
  kind: 'csv' | 'document',
  filename: string,
  mimeType: string,
): boolean {
  const mime = (mimeType.split(';')[0] ?? '').trim().toLowerCase();
  const generic = mime === 'application/octet-stream' || !mime;
  return kind === 'csv'
    ? /\.csv$/i.test(filename) && (generic || mime === 'text/csv' || mime === 'application/csv')
    : /\.(?:html?|svg)$/i.test(filename) &&
        (generic || ['text/html', 'application/xhtml+xml', 'image/svg+xml'].includes(mime));
}

// Keep cell contents in text nodes, even when a CSV contains HTML or formulas.
export function csvPreview(body: Buffer): Buffer {
  let csv: string;
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(body);
  } catch {
    throw new PreviewError('Can’t read this CSV. Ask for a UTF-8 copy.');
  }
  const invalid = 'Can’t read this CSV. Ask for a new copy.';
  if (!csv || csv.includes('\0')) throw new PreviewError(invalid);
  const rows: string[] = [];
  let cells: string[] = [];
  let count = 0;
  const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n?|\n|$)/y;
  for (;;) {
    // Limit DOM growth separately from the size of the download.
    if (++count > 50000)
      throw new PreviewError('This CSV has more than 50,000 cells. Ask for a smaller file.');
    const match = field.exec(csv);
    if (!match) throw new PreviewError(invalid);
    const value = match[1]?.replaceAll('""', '"') ?? match[2] ?? '';
    const text = value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
    const tag = rows.length ? 'td' : 'th';
    cells.push(`<${tag}>${text}</${tag}>`);
    if (match[3] === ',') continue;
    rows.push(`<tr>${cells.join('')}</tr>`);
    if (field.lastIndex === csv.length) break;
    cells = [];
  }
  return Buffer.from(`<!doctype html><meta charset="utf-8"><style>
    :root { color-scheme: light dark; font: 14px/1.5 system-ui; }
    table { border-spacing: 0; min-width: 100%; text-align: left; }
    th,td { white-space: pre-wrap; padding: 6px 12px; border-bottom: 1px solid GrayText; user-select: all; }
    th { position: sticky; top: 0; background: Canvas; }
    tr:hover { background: color-mix(in srgb, CanvasText 6%, Canvas); }
  </style><table>${rows.join('')}</table>`);
}
