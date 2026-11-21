// Everything returned here is inert data. Live controls stay in their original document.
export function readAnswer(root, tags, omit) {
  const chunks = [];
  const tableRoles = { table:'table', rowgroup:'tbody', row:'tr', rowheader:'th', columnheader:'th', cell:'td' };
  const skip = 'script, style, template, noscript, [hidden], [aria-hidden="true"], [data-testid*="copy" i], .katex-html';
  let remaining = 11000;
  function walk(node, depth) {
    if (--remaining < 0 || depth > 38) return [];
    if (node.nodeType === 3) return [node.textContent];
    if (node.nodeType !== 1 || omit?.has(node) || node.matches(skip)) return [];
    const role = node.getAttribute('role');
    const tag = Object.hasOwn(tableRoles, role) ? tableRoles[role] : node.localName.toLowerCase();
    if (tag === 'iframe') return node.title?.trim() ? [{tag:'p',children:[node.title.trim()]}] : [];
    if (['canvas', 'svg', 'img', 'input', 'select', 'textarea', 'annotation'].includes(tag)) return [];
    if (node.matches('button,[role="button"]')) {
      // Table headers can be sorting controls. Their labels belong to the
      // answer, as do the visible labels of citation and artifact controls.
      const btnLabel = (node.getAttribute('aria-label') || node.textContent).trim();
      if (/^(?:(?:copy|copy code|copy answer|copy response|copy to clipboard|read aloud|edit question|delete question|rewrite|regenerate|retry|good response|bad response|thumbs? (?:up|down)|give (?:positive|negative) feedback|more actions|more options|share)\b|(?:listen|redo(?: response)?|modify response|double-check response|export to docs|draft in gmail|show drafts|view other drafts|show thinking|hide thinking)$)/i.test(btnLabel)) return [];
      return [...node.childNodes].flatMap(child => walk(child, depth + 1));
    }
    const children = [...node.childNodes].flatMap(child => walk(child, depth + 1));
    if (!tags.has(tag)) return tag === 'div' && children.length ? [...children, '\n'] : children;
    if ((tag === 'th' || tag === 'td') && children.length === 0 && node.innerText?.trim()) {
      children.push(node.innerText.trim());
    }
    const item = { tag, children };
    if (tag === 'a') {
      item.href = node.href || node.getAttribute('href');
      if (node.closest('[data-testid*="citation" i],[class*="citation" i],[data-d-component*="citation" i],cite,sup')) item.citation = true;
    }
    if (tag === 'code') {
      const lang = node.className?.match?.(/(?:language|lang)-([\w+#.-]+)/i)?.[1];
      if (lang) item.language = lang;
    }
    for (const attr of ['start', 'colspan', 'rowspan']) {
      if (node.hasAttribute(attr)) item[attr] = Number(node.getAttribute(attr));
    }
    return [item];
  }
  for (const child of root.childNodes) chunks.push(...walk(child, 0));
  return remaining >= 0 && (omit?.size || chunks.some(chunk => typeof chunk !== 'string')) ? chunks : null;
}
