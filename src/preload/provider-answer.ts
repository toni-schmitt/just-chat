import { type AnswerFormatElement, type AnswerFormatNode } from '../shared/answer-format.ts';
import { firstNonEmpty } from '../shared/strings.ts';
import { codeLanguage, type CodeBlock } from './code-block.ts';
import {
  anchorDestination,
  getElementInnerText,
  isElement,
  isHTMLElement,
  isHTMLAnchorElement,
  isHTMLIFrameElement,
  isTextNode,
} from './dom-guards.ts';

export interface AnswerRootLike {
  readonly childNodes: Iterable<Node>;
}

const tableRoles: Readonly<Record<string, string>> = {
  table: 'table',
  rowgroup: 'tbody',
  row: 'tr',
  rowheader: 'th',
  columnheader: 'th',
  cell: 'td',
};

const skipSelector =
  'script, style, template, noscript, [hidden], [aria-hidden="true"], [data-testid*="copy" i], .katex-html';

// Everything returned here is inert data. Live controls stay in their original document.
export function readAnswer(
  root: AnswerRootLike,
  tags: ReadonlySet<string>,
  omit: ReadonlySet<Element>,
  blocks: ReadonlyMap<Element, CodeBlock>,
  budget: { remaining: number } = { remaining: 11000 },
): AnswerFormatNode[] | null {
  const chunks: AnswerFormatNode[] = [];
  const state = { truncated: false };

  function walk(node: Node, depth: number): AnswerFormatNode[] {
    if (--budget.remaining < 0) return [];
    if (isTextNode(node)) {
      if (depth > 38) {
        if (node.textContent.trim()) state.truncated = true;
        return [];
      }
      // Only turn newlines into breaks where the provider displays them.
      // Other newlines can be indentation, including the one after a br.
      const parent = node.parentElement;
      if (parent && node.data.includes('\n') && !parent.closest('pre,code')) {
        const view = parent.ownerDocument.defaultView;
        const whiteSpace =
          typeof view?.getComputedStyle === 'function'
            ? view.getComputedStyle(parent).whiteSpace
            : isHTMLElement(parent)
              ? parent.style.whiteSpace
              : '';
        if (/^(pre|pre-line|pre-wrap|break-spaces)$/.test(whiteSpace)) {
          const lines = node.data.split('\n', budget.remaining + 2);
          budget.remaining -= (lines.length - 1) * 2;
          if (budget.remaining < 0) return [];
          return lines.flatMap((line, i) => (i ? [{ tag: 'br', children: [] }, line] : [line]));
        }
      }
      return [node.textContent];
    }
    if (!isElement(node) || omit.has(node) || node.matches(skipSelector)) return [];
    if (depth > 38) {
      if (node.textContent.trim()) state.truncated = true;
      return [];
    }
    const block = blocks.get(node);
    if (block) {
      const code: AnswerFormatElement = { tag: 'code', children: [block.text] };
      if (block.language) code.language = block.language;
      return [{ tag: 'pre', children: [code] }];
    }
    const role = node.getAttribute('role') ?? '';
    const mappedRole = Object.hasOwn(tableRoles, role) ? tableRoles[role] : undefined;
    const tag = mappedRole ?? node.localName.toLowerCase();
    if (tag === 'iframe') {
      const title = isHTMLIFrameElement(node)
        ? node.title.trim()
        : (node.getAttribute('title') ?? '').trim();
      return title ? [{ tag: 'p', children: [title] }] : [];
    }
    if (['canvas', 'svg', 'img', 'input', 'select', 'textarea', 'annotation'].includes(tag)) {
      return [];
    }
    if (node.matches('button,[role="button"]')) {
      // Table headers can be sorting controls. Their labels belong to the
      // answer, as do the visible labels of citation and artifact controls.
      const buttonLabel = firstNonEmpty(node.getAttribute('aria-label'), node.textContent).trim();
      if (
        /^(?:(?:copy|copy code|copy answer|copy response|copy to clipboard|read aloud|edit question|delete question|rewrite|regenerate|retry|good response|bad response|thumbs? (?:up|down)|give (?:positive|negative) feedback|more actions|more options|share)\b|(?:listen|redo(?: response)?|modify response|double-check response|export to docs|draft in gmail|show drafts|view other drafts|show thinking|hide thinking)$)/i.test(
          buttonLabel,
        )
      ) {
        return [];
      }
      if (!node.matches('a[href]')) {
        return [...node.childNodes].flatMap(child => walk(child, depth + 1));
      }
    }
    const children = [...node.childNodes].flatMap(child => walk(child, depth + 1));
    if (!tags.has(tag)) return tag === 'div' && children.length ? [...children, '\n'] : children;
    if ((tag === 'th' || tag === 'td') && children.length === 0) {
      const inner = getElementInnerText(node).trim();
      if (inner) children.push(inner);
    }
    const item: AnswerFormatElement = { tag, children };
    if (tag === 'a') {
      const href = isHTMLAnchorElement(node) ? anchorDestination(node) : node.getAttribute('href');
      if (href) item.href = href;
      if (
        node.closest(
          '[data-testid*="citation" i],[class*="citation" i],[data-d-component*="citation" i],cite,sup',
        )
      ) {
        item.citation = true;
      }
    }
    if (tag === 'code') {
      const lang = codeLanguage(node);
      if (lang) item.language = lang;
    }
    const startAttr = node.getAttribute('start');
    if (startAttr !== null) item.start = Number(startAttr);
    const colspanAttr = node.getAttribute('colspan');
    if (colspanAttr !== null) item.colspan = Number(colspanAttr);
    const rowspanAttr = node.getAttribute('rowspan');
    if (rowspanAttr !== null) item.rowspan = Number(rowspanAttr);
    return [item];
  }

  for (const child of root.childNodes) chunks.push(...walk(child, 0));
  return !state.truncated &&
    budget.remaining >= 0 &&
    (Boolean(omit.size) || chunks.some(chunk => typeof chunk !== 'string'))
    ? chunks
    : null;
}
