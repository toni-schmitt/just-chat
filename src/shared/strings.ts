export const downloadNotice =
  'Just Chat can’t save downloads. Ask for the file contents in the chat to copy them.';
export const previewError = 'Couldn’t open that file. Try again.';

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

export function matchesSubmittedText(echo: string, draft: string | undefined): boolean {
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

// Only compare rendered Markdown after a send. The editor must still
// contain the whole draft, and a label alone cannot identify a chat.
export function matchesRenderedPrompt(echo: string, draft: string): boolean {
  if (matchesSubmittedText(echo, draft)) return true;
  // Keep code literal while matching emphasis around it and links beside it.
  const spans: string[] = [];
  const masked = draft.replace(/`([^`\n]+)`/g, (_match: string, code: string) => {
    const index = spans.length;
    spans.push(code);
    return '`' + String(index) + '`';
  });
  const restoreCode = (text: string): string =>
    text.replace(/`(\d+)`/g, (match: string, index: string) => spans[Number(index)] ?? match);
  if (spans.length && isExactSubmittedMatch(echo, restoreCode(masked))) return true;
  // Asterisks can touch a word. Underscores inside identifiers are literal.
  // Two passes cover bold and italic nested together, including ***text***,
  // without repeatedly scanning long runs of punctuation.
  let inline = masked;
  for (let pass = 0; pass < 2; pass++) {
    const plain = inline
      .replace(/(\*\*?|~~)(?!\s)([^*~\n]+)(?<!\s)\1/g, '$2')
      .replace(/(?<![\p{L}\p{N}_])(__?)(?!\s)([^_\n]+)(?<!\s)\1(?![\p{L}\p{N}_])/gu, '$2');
    if (plain !== inline && isExactSubmittedMatch(echo, restoreCode(plain))) return true;
    const rendered = plain.replace(/\[([^[\]\n]+)\]\(https?:\/\/[^\s)]+\)/g, '$1');
    if (rendered !== plain && isExactSubmittedMatch(echo, restoreCode(rendered))) return true;
    if (plain === inline) break;
    inline = plain;
  }
  return false;
}
