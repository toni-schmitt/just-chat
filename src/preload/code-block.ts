import { firstNonEmpty } from '../shared/strings.ts';
import { getElementInnerText, getElementTitle, isElement, isTextNode } from './dom-guards.ts';

export interface CodeBlock {
  readonly language: string;
  readonly text: string;
}

const nonCode =
  'script,style,template,noscript,[hidden],[aria-hidden="true"],button,[role="button"],svg';

// Keep token whitespace, including indentation, without copying hidden labels.
export function codeText(root: Element): string {
  const parts: string[] = [];
  const stack: Node[] = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) break;
    if (isTextNode(node)) parts.push(node.data);
    if (!isElement(node) || node.matches(nonCode)) continue;
    if (node.localName === 'br') parts.push('\n');
    for (let child = node.lastChild; child; child = child.previousSibling) stack.push(child);
  }
  return parts.join('');
}

export function codeLanguage(code: Element): string {
  const name = code.getAttribute('class') ?? '';
  return firstNonEmpty(
    code.getAttribute('data-language'),
    /(?:language|lang)-([\w+#.-]+)/i.exec(name)?.[1],
  ).trim();
}

// The toolbar can sit beside the pre or one of its single-child wrappers.
// Mistral uses two wrappers.
// Leave headings, diagram controls and ordinary prose in place.
export function codeHeader(
  pre: Element,
  root: Element,
): { header: Element | null; language: string } {
  const code = pre.querySelector('code');
  const language = firstNonEmpty(code && codeLanguage(code), codeLanguage(pre));
  let wrapper = pre;
  for (let depth = 0; depth < 2 && !wrapper.previousElementSibling; depth++) {
    const parent = wrapper.parentElement;
    if (!parent || parent === root || parent.children.length !== 1) break;
    wrapper = parent;
  }
  const header = wrapper.previousElementSibling;
  if (
    !header ||
    header.matches('pre,table,svg,p,ul,ol,h1,h2,h3,h4,h5,h6,blockquote') ||
    header.querySelector('pre,table')
  ) {
    return { header: null, language };
  }
  const buttons = [...header.querySelectorAll('button,[role="button"]')];
  if (!buttons.length) {
    // Claude puts the buttons outside the language heading. Only omit a
    // plain label in a named group when the code confirms its language.
    const isLanguageLabel =
      language &&
      header.matches('div[role][aria-label] > div') &&
      !header.childElementCount &&
      header.textContent.trim().toLowerCase() === language.toLowerCase();
    return { header: isLanguageLabel ? header : null, language };
  }
  if (
    !buttons.every(button =>
      /^(?:copy|download)(?:\s+code)?$/i.test(
        firstNonEmpty(
          button.getAttribute('aria-label'),
          getElementTitle(button),
          getElementInnerText(button),
        ).trim(),
      ),
    )
  )
    return { header: null, language };
  const label = codeText(header).trim();
  if (label.length > 32) return { header: null, language };
  return { header, language: language || label };
}

// CodeMirror splits each line into syntax tokens. Empty lines have a single br.
export function editorCode(block: Element): CodeBlock | null {
  if (!block.hasAttribute('data-code-block')) return null;
  const editor = block.querySelector('.cm-content');
  if (!editor || editor.closest('[hidden],[aria-hidden="true"]')) return null;
  const lines = [...editor.querySelectorAll(':scope > .cm-line')].filter(
    line => !line.matches(nonCode),
  );
  if (!lines.length) return null;
  const controls = block.querySelector('[data-code-block-controls]');
  return {
    language: (codeLanguage(editor) || (controls ? codeText(controls).trim() : '')).slice(0, 40),
    text: lines.map(line => codeText(line).replace(/\n$/, '')).join('\n'),
  };
}
