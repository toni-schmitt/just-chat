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

function lastParagraph(draft: string): string {
  return (
    draft
      .trimEnd()
      .split(/\n[ \t]*\n/)
      .at(-1) ?? ''
  );
}

export function matchesSubmittedText(echo: string, draft: string | undefined): boolean {
  if (!draft || !echo) return false;
  if (isExactSubmittedMatch(echo, draft)) return true;
  const normalized = (text: string): string => text.replace(/\s+/g, ' ').trim();
  const prose = (value: string): string =>
    value.replace(/^`{3,}[^\n]*$/gm, '').replace(/[^\p{L}\p{N}]+/gu, '');
  if (!draft.includes('\n')) return false;
  return (
    normalized(echo) === normalized(lastParagraph(draft)) ||
    (prose(echo).length > 0 && prose(echo) === prose(draft))
  );
}

// Compare only an already submitted turn. In particular, a rendered link
// label cannot verify the editor or identify a chat after navigation.
export function matchesRenderedPrompt(echo: string, draft: string | undefined): boolean {
  if (!draft || !echo) return false;
  if (echo === draft) return true;
  if (!draft.includes('`')) {
    if (isExactSubmittedMatch(echo, draft)) return true;
    // A rendered table drops its separator row and the bars between cells.
    if (/^\|[-:| \t]+\|$/m.test(draft)) {
      const table = draft
        .replace(/^\|[-:| \t]+\|$/gm, '')
        .replace(/^\|.*\|$/gm, row => row.replaceAll('|', ' '));
      if (isExactSubmittedMatch(echo, table)) return true;
    }
  }
  if (draft.includes('\n\n') && echo === lastParagraph(draft)) return true;

  // Walk the two strings once. An opening marker can stay visible or be
  // rendered away, and its closing marker must make the same choice.
  const open: { marker: string; visible: boolean }[] = [];
  let from = 0;
  let offset = 0;
  const consume = (value: string): boolean => {
    if (!echo.startsWith(value, offset)) return false;
    offset += value.length;
    return true;
  };
  const word = /[\p{L}\p{N}_]/u;
  const tokens =
    /^```[^\n]*\n([^`]*?)\n```$|`([^`\n]+)`|\[([^[\]\n]+)\]\(https?:\/\/[^\s[\])]+\)|\*+|_+|~~|^> |^#{1,6} |\n+/gm;
  for (const token of draft.matchAll(tokens)) {
    if (!consume(draft.slice(from, token.index))) return false;
    const [marker, fence, code, label] = token;
    from = token.index + marker.length;
    const literal = fence ?? code ?? label;
    if (literal !== undefined) {
      // Neither emphasis nor a link inside inline code is formatting.
      if (!consume(marker) && !consume(literal)) return false;
      continue;
    }
    if (marker === '> ' || marker.startsWith('#')) {
      consume(marker);
      continue;
    }
    if (marker.startsWith('\n')) {
      if (open.some(span => !span.visible) || !(consume(marker) || consume(' '))) return false;
      open.length = 0;
      continue;
    }
    const before = draft[token.index - 1] ?? '';
    const after = draft[from] ?? '';
    const underscore = marker.startsWith('_');
    const top = open.at(-1);
    if (top?.marker === marker && !/\s/.test(before) && !(underscore && word.test(after))) {
      if (top.visible && !consume(marker)) return false;
      open.pop();
    } else if (
      open.length < 8 &&
      marker.length <= 3 &&
      /\S/.test(after) &&
      !(underscore && word.test(before))
    ) {
      // A code literal can itself begin with asterisks. Do not spend those
      // characters on the enclosing emphasis.
      const end = after === '`' ? draft.indexOf('`', from + 1) : -1;
      const startsWithCode = end > from + 1 && echo.startsWith(draft.slice(from + 1, end), offset);
      const visible = !startsWithCode && consume(marker);
      open.push({ marker, visible });
    } else if (!consume(marker)) return false;
  }
  return open.every(span => span.visible) && draft.slice(from) === echo.slice(offset);
}
