export const downloadNotice =
  'Just Chat can’t save downloads. Ask for the file contents in the chat to copy them.';
export const previewError = 'Couldn’t open that file. Click the file card to try again.';

export function firstNonEmpty(...values: (string | null | undefined)[]): string {
  for (const value of values) {
    if (value?.trim()) return value;
  }
  return '';
}

export function isExactSubmittedMatch(echo: string, draft: string | undefined): boolean {
  if (!draft || !echo) return false;
  const normalized = (text: string): string => text.replace(/\s+/g, ' ').trim();
  return echo === draft || normalized(echo) === normalized(draft);
}

export function matchesSubmittedText(echo: string, draft: string | undefined): draft is string {
  if (!draft || !echo) return false;
  if (isExactSubmittedMatch(echo, draft)) return true;
  const normalized = (text: string): string => text.replace(/\s+/g, ' ').trim();
  const prose = (value: string): string =>
    value.replace(/^`{3,}[^\n]*$/gm, '').replace(/[^\p{L}\p{N}]+/gu, '');
  if (!draft.includes('\n')) return false;
  const lastParagraph =
    draft
      .trimEnd()
      .split(/\n[ \t]*\n/)
      .at(-1) ?? '';
  return (
    normalized(echo) === normalized(lastParagraph) ||
    (prose(echo).length > 0 && prose(echo) === prose(draft))
  );
}
