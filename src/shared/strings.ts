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
  // Match a whole code span before looking for emphasis. Underscores
  // inside code or in the middle of an identifier are literal.
  const inline = draft.replace(
    /`([^`\n]+)`|(?<![\p{L}\p{N}_])(\*\*?|__?|~~)([^*_`~\n]+)\2(?![\p{L}\p{N}_])/gu,
    '$1$3',
  );
  if (inline !== draft && isExactSubmittedMatch(echo, inline)) return true;
  const rendered = inline.replace(/\[([^[\]\n]+)\]\(https?:\/\/[^\s)]+\)/g, '$1');
  return rendered !== inline && isExactSubmittedMatch(echo, rendered);
}
