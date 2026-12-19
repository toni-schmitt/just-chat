import * as z from 'zod';

// This validator runs in desktop, preload, and the local renderer.
export const answerTags: ReadonlySet<string> = new Set(
  'p br hr h1 h2 h3 h4 h5 h6 ul ol li blockquote pre code strong em b i u s sup sub a table thead tbody tfoot tr th td caption details summary kbd math mrow mi mn mo mtext mfrac msqrt mroot msup msub msubsup mtable mtr mtd mover munder munderover mfenced mspace'.split(
    ' ',
  ),
);

export interface AnswerFormatElement {
  tag: string;
  children: AnswerFormatNode[];
  href?: string;
  citation?: true;
  language?: string;
  start?: number;
  colspan?: number;
  rowspan?: number;
}

export type AnswerFormatNode = string | AnswerFormatElement;

const rawFormatElementSchema = z.object({
  tag: z.string(),
  children: z.array(z.unknown()),
  href: z.unknown().optional(),
  citation: z.unknown().optional(),
  language: z.unknown().optional(),
  start: z.unknown().optional(),
  colspan: z.unknown().optional(),
  rowspan: z.unknown().optional(),
});

export function sourceURL(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  try {
    const url = new URL(value);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) {
      return url.href;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function safePositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 10000) {
    return value;
  }
  return undefined;
}

export function validateFormat(nodes: unknown): AnswerFormatNode[] {
  let count = 0;

  function clean(node: unknown, depth: number): AnswerFormatNode {
    if (++count > 12000 || depth > 40) throw new Error('Answer formatting is too large.');
    if (typeof node === 'string') return node;
    const parsed = rawFormatElementSchema.safeParse(node);
    if (!parsed.success || !answerTags.has(parsed.data.tag)) {
      throw new Error('Invalid answer formatting.');
    }
    const raw = parsed.data;
    const result: AnswerFormatElement = {
      tag: raw.tag,
      children: raw.children.map(child => clean(child, depth + 1)),
    };
    if (raw.tag === 'a') {
      const href = sourceURL(raw.href);
      if (href) {
        result.href = href;
        if (raw.citation === true) result.citation = true;
      }
    }
    if (raw.tag === 'code' && typeof raw.language === 'string') {
      result.language = raw.language.slice(0, 40);
    }
    const start = safePositiveInt(raw.start);
    if (start !== undefined) result.start = start;
    const colspan = safePositiveInt(raw.colspan);
    if (colspan !== undefined) result.colspan = colspan;
    const rowspan = safePositiveInt(raw.rowspan);
    if (rowspan !== undefined) result.rowspan = rowspan;
    return result;
  }

  if (!Array.isArray(nodes)) throw new Error('Invalid answer formatting.');
  return nodes.map(node => clean(node, 0));
}
