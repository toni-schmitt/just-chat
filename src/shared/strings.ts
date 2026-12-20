export function blockedSaveNotice(name: string): string {
  return `Just Chat can’t save this chat to your ${name} history.`;
}

export const blockedSendNotice = 'Sending was blocked. Check private mode before sending again.';

export const languageNotice =
  'Unified view needs English controls. Open the website and choose English as the display language.';

// Why a provider page declined a request from Just Chat.
export const pageRefusal = {
  editor: 'The editor couldn’t take the full message. Try fewer lines or send it in parts.',
  unreadableDraft:
    'Just Chat can’t read Claude’s draft. Open Original view, copy what you need, then clear the message box and try again.',
  timeout: 'The editor took too long. Try fewer lines or send your message in parts.',
  routeChanged: 'The conversation changed before your message was sent.',
  loading: 'The new conversation is still loading. Try sending again.',
  unverified: 'Private mode is not verified.',
  noEditor: 'Just Chat couldn’t find the message box.',
  sendUnavailable: 'Send is unavailable. Try a shorter message or check Original view.',
  notReady: 'The private chat isn’t ready. Try sending again.',
} as const;

export function unavailableChoice(label: string): string {
  return `“${label}” isn’t available. Try again or choose it in Original view.`;
}

export function refusedChoice(label: string): string {
  return `Couldn’t switch to “${label}”. Try again or check Original view.`;
}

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
  let renderedFenceEnd = -1;
  let quoted = draft.startsWith('> ');
  const consume = (value: string): boolean => {
    if (!echo.startsWith(value, offset)) return false;
    offset += value.length;
    return true;
  };
  const word = /[\p{L}\p{N}_]/u;
  const multiline = draft.includes('\n');
  const tokens =
    /^```[^\n]*|`([^`\n]+)`|\[([^[\]\n]+)\]\((https?:\/\/[^\s[\])]+)\)|^> |(?:^|(?<=^> ))(#{1,6} | {0,3}[-+*] )|\*+|_+|~~|\n+/gm;
  for (let token = tokens.exec(draft); token; token = tokens.exec(draft)) {
    if (!consume(draft.slice(from, token.index))) return false;
    const [marker, code, label, url, linePrefix] = token;
    from = token.index + marker.length;
    if (marker.startsWith('```')) {
      // Skip the entire block, including any literal backticks in the code.
      const end = draft.indexOf('\n```', from);
      if (end < 0) return false;
      if (!consume(draft.slice(token.index, end + 4))) {
        if (!consume(draft.slice(from + 1, end))) return false;
        renderedFenceEnd = end + 4;
      }
      from = end + 4;
      tokens.lastIndex = from;
      continue;
    }
    // ChatGPT sometimes links the URL inside the literal Markdown. Both
    // the displayed URL and its destination must match the submitted URL.
    if (label && url && consume(`[${label}]\\([${url}](${url}))`)) continue;
    const literal = code ?? label;
    if (literal !== undefined) {
      // Neither emphasis nor a link inside inline code is formatting.
      if (!consume(marker) && !consume(literal)) return false;
      continue;
    }
    // A heading or list item may render independently of its quote marker.
    // Keep single-line punctuation such as a leading minus sign literal.
    if (marker === '> ' || linePrefix) {
      const optional = multiline || marker === '> ' || marker.startsWith('#');
      if (!consume(marker) && !optional) return false;
      continue;
    }
    if (marker.startsWith('\n')) {
      if (open.some(span => !span.visible)) return false;
      // ChatGPT sometimes removes the closing fence but keeps its line
      // break. Only accept that extra newline after an exact code match.
      if (token.index === renderedFenceEnd && echo.startsWith('\n' + marker, offset)) offset++;
      // Claude puts a paragraph break on either side of the quoted history.
      const nextQuoted = draft.startsWith('> ', from);
      if (quoted !== nextQuoted && marker === '\n' && echo.startsWith('\n\n', offset)) offset++;
      quoted = nextQuoted;
      if (!(consume(marker) || consume(' '))) return false;
      open.length = 0;
      continue;
    }
    const before = draft[token.index - 1] ?? '';
    const after = draft[from] ?? '';
    const underscore = marker.startsWith('_');
    const top = open.at(-1);
    const outer = open.at(-2);
    if (
      marker === '***' &&
      top &&
      outer &&
      top.marker + outer.marker === marker &&
      !/\s/.test(before)
    ) {
      // Bold and italic can share a closing run, as in **a *word***.
      if (top.visible && !consume(top.marker)) return false;
      if (outer.visible && !consume(outer.marker)) return false;
      open.length -= 2;
    } else if (top?.marker === marker && !/\s/.test(before) && !(underscore && word.test(after))) {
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
      if (marker === '***') {
        open.push({ marker: '**', visible: !startsWithCode && consume('**') });
        open.push({ marker: '*', visible: !startsWithCode && consume('*') });
      } else {
        open.push({ marker, visible: !startsWithCode && consume(marker) });
      }
    } else if (!consume(marker)) return false;
  }
  return open.every(span => span.visible) && draft.slice(from) === echo.slice(offset);
}
