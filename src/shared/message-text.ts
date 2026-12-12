import { type AnswerFormatElement, type AnswerFormatNode } from './answer-format.ts';
import { type ChatMessage } from './models.ts';

function literal(nodes: AnswerFormatNode[]): string {
  return nodes
    .map(node =>
      typeof node === 'string' ? node : node.tag === 'br' ? '\n' : literal(node.children),
    )
    .join('');
}

function codeBlock(children: AnswerFormatNode[]): string {
  const code = children.find(node => typeof node !== 'string' && node.tag === 'code');
  const label = typeof code === 'object' ? (code.language ?? '') : '';
  const language = /^[\w+#.-]+$/.test(label) ? label : '';
  const body = literal(children);
  let length = 3;
  for (const match of body.matchAll(/`+/g)) length = Math.max(length, match[0].length + 1);
  const fence = '`'.repeat(length);
  return `${fence}${language}\n${body}${body.endsWith('\n') ? '' : '\n'}${fence}`;
}

export function listText(node: AnswerFormatElement): string {
  let number = node.start ?? 1;
  const lines: string[] = [];
  let indent = '';
  for (const item of node.children) {
    const entry = typeof item !== 'string' && item.tag === 'li';
    const text = render(entry ? item.children : [item], true).trim();
    if (!entry && !text) continue;
    // Some lists put the nested list beside the item it belongs to.
    const prefix = entry ? (node.tag === 'ol' ? `${String(number++)}. ` : '- ') : indent;
    indent = ' '.repeat(prefix.length);
    lines.push(prefix + text.replaceAll('\n', '\n' + indent));
  }
  return lines.join('\n');
}

function table(children: AnswerFormatNode[]): string {
  const lines: string[] = [];
  let header = true;
  function rows(nodes: AnswerFormatNode[]): void {
    for (const row of nodes) {
      if (typeof row === 'string') continue;
      if (row.tag === 'caption') lines.push(render(row.children).trim(), '');
      else if (row.tag === 'tr') {
        const cells = row.children.flatMap(cell =>
          typeof cell !== 'string' && (cell.tag === 'th' || cell.tag === 'td')
            ? [render(cell.children).trim().replace(/\n+/g, ' ').replaceAll('|', '\\|')]
            : [],
        );
        if (!cells.length) continue;
        lines.push(`| ${cells.join(' | ')} |`);
        if (header) lines.push(`|${' --- |'.repeat(cells.length)}`);
        header = false;
      } else rows(row.children);
    }
  }
  rows(children);
  return lines.join('\n');
}

function elementText(node: AnswerFormatElement): string {
  switch (node.tag) {
    case 'pre':
      return codeBlock(node.children);
    case 'ol':
    case 'ul':
      return listText(node);
    case 'table':
      return table(node.children);
    case 'hr':
      return '---';
    case 'code':
      return literal(node.children);
    default:
      return render(node.children);
  }
}

function render(nodes: AnswerFormatNode[], inListItem = false): string {
  const parts: string[] = [];
  let gap = '';
  for (const node of nodes) {
    if (node === '\n') {
      gap ||= '\n';
      continue;
    }
    if (typeof node !== 'string' && node.tag === 'br') {
      parts.push('\n');
      continue;
    }
    const value =
      typeof node === 'string'
        ? node.includes('\n')
          ? node.replace(/\s+/g, ' ')
          : node
        : elementText(node);
    if (!value || (gap && !value.trim())) continue;
    if (
      typeof node !== 'string' &&
      /^(p|h[1-6]|pre|ol|ul|table|blockquote|summary|hr)$/.test(node.tag)
    ) {
      const separator = inListItem && (node.tag === 'ol' || node.tag === 'ul') ? '\n' : '\n\n';
      parts.push(separator, value.trim());
      gap = '\n\n';
    } else {
      parts.push(gap, gap || parts.at(-1) === '\n' ? value.trimStart() : value);
      gap = '';
    }
  }
  return parts.join('');
}

// Keep provider text intact for turn matching. Only the text people reuse
// needs the list markers, table rows and code fences supplied by the layout.
export function messageText(message: ChatMessage): string {
  if (message.role === 'user') return message.content;
  const text = message.format ? render(message.format).trim() || message.content : message.content;
  return message.incomplete ? `[Incomplete reply]\n\n${text}` : text;
}
