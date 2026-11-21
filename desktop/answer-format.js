// This validator also runs in the local renderer when it reads older archives.
export const answerTags = new Set(('p br hr h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code strong em b i u s sup sub a table thead tbody tfoot tr th td caption details summary kbd math mrow mi mn mo mtext mfrac msqrt mroot msup msub msubsup mtable mtr mtd mover munder munderover mfenced mspace').split(' '));

export function sourceURL(value) {
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch {}
}

export function validateFormat(nodes) {
  let count = 0;
  function clean(node, depth) {
    if (++count > 12000 || depth > 40) throw new Error('Answer formatting is too large.');
    if (typeof node === 'string') return node;
    if (!node || !answerTags.has(node.tag) || !Array.isArray(node.children)) throw new Error('Invalid answer formatting.');
    const result = { tag: node.tag, children: node.children.map(child => clean(child, depth + 1)) };
    if (node.tag === 'a') {
      const href = sourceURL(node.href);
      if (href) {
        result.href = href;
        if (node.citation === true) result.citation = true;
      }
    }
    if (node.tag === 'code' && typeof node.language === 'string') result.language = node.language.slice(0, 40);
    for (const attr of ['start', 'colspan', 'rowspan']) {
      if (Number.isSafeInteger(node[attr]) && node[attr] > 0 && node[attr] <= 10000) result[attr] = node[attr];
    }
    return result;
  }
  if (!Array.isArray(nodes)) throw new Error('Invalid answer formatting.');
  return nodes.map(node => clean(node, 0));
}
