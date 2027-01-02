import * as z from 'zod';

// Only passive layout data crosses from the private page into the chat.
// Media, embedded documents and controls with richer input stay native.
export const widgetHTML: readonly string[] =
  'div span section article header footer main aside nav p br hr h1 h2 h3 h4 h5 h6 strong b em i small sup sub ul ol li dl dt dd code pre blockquote button label details summary table thead tbody tfoot tr th td caption figure figcaption fieldset legend kbd a img input textarea select option optgroup'.split(
    ' ',
  );

export const widgetSVG: readonly string[] =
  'svg g use symbol marker mask pattern foreignObject path circle ellipse rect line polyline polygon text tspan defs linearGradient radialGradient stop clipPath filter feGaussianBlur feOffset feMerge feMergeNode feColorMatrix feFlood feComposite title desc'.split(
    ' ',
  );

export const widgetAttributes: readonly string[] =
  'viewBox preserveAspectRatio d x y x1 x2 y1 y2 cx cy r rx ry width height points transform offset markerWidth markerHeight refX refY orient markerUnits marker-start marker-mid marker-end gradientUnits gradientTransform clipPathUnits maskUnits patternUnits stdDeviation result in in2 operator values text-anchor dominant-baseline id for placeholder title alt value label multiple selected rows cols readonly aria-hidden aria-labelledby aria-describedby aria-controls clip-path mask aria-label aria-selected aria-checked aria-pressed aria-expanded aria-disabled data-active data-state data-d-component data-d-image-frame role colspan rowspan start open disabled'.split(
    ' ',
  );

export const widgetStyles: readonly string[] = (
  'display pointer-events position top right bottom left z-index box-sizing width height min-width min-height max-width max-height ' +
  'margin-top margin-right margin-bottom margin-left padding-top padding-right padding-bottom padding-left ' +
  'border-top border-right border-bottom border-left border-radius border-collapse border-spacing table-layout vertical-align ' +
  'flex-direction flex-wrap flex-grow flex-shrink flex-basis order align-items align-content align-self justify-content justify-items justify-self ' +
  'grid-template-columns grid-template-rows grid-column grid-row grid-auto-flow column-gap row-gap ' +
  'color background-color background-image box-shadow opacity overflow-x overflow-y transform transform-origin translate rotate scale object-fit object-position image-rendering ' +
  'font-family font-size font-weight font-style line-height white-space overflow-wrap word-break letter-spacing text-align text-decoration text-transform list-style-type ' +
  'fill fill-opacity stroke stroke-width stroke-opacity stroke-linecap stroke-linejoin stroke-dasharray stop-color stop-opacity'
).split(' ');

export type DiagramActionKind = 'expand' | 'code' | 'preview' | 'copy';

const widgetInputStateSchema = z.union([
  z.object({
    type: z.literal('textarea'),
    value: z.string(),
  }),
  z.object({
    type: z.string(),
    value: z.string(),
    checked: z.boolean(),
    min: z.string(),
    max: z.string(),
    step: z.string(),
  }),
]);
export type WidgetInputState = z.infer<typeof widgetInputStateSchema>;

export interface WidgetTreeElement {
  tag: string;
  attrs: Record<string, string>;
  href?: string | undefined;
  file?: string | undefined;
  fileMeta?: string | undefined;
  citation?: true | undefined;
  sourceChip?: true | undefined;
  codeBlock?: string | undefined;
  diagramCard?: true | undefined;
  diagramBar?: string | undefined;
  diagramAction?: DiagramActionKind | undefined;
  diagramPressed?: true | undefined;
  jcTable?: true | undefined;
  jcTableWrap?: true | undefined;
  jcPaper?: string | undefined;
  jcText?: string | undefined;
  jcBorder?: true | undefined;
  jcDefaultControl?: true | undefined;
  standardProse?: true | undefined;
  carouselProgress?: number | undefined;
  glyph?: string | undefined;
  style: number;
  control: number;
  input: WidgetInputState | null;
  selected?: boolean | undefined;
  raster?: string | undefined;
  embedded?: true | undefined;
  children: WidgetTreeNode[];
}

export type WidgetTreeNode = string | WidgetTreeElement;

const widgetTagSet: ReadonlySet<string> = new Set([...widgetHTML, ...widgetSVG]);

const diagramActionSchema = z.enum(['expand', 'code', 'preview', 'copy']);

const widgetTreeElementSchema: z.ZodType<WidgetTreeElement> = z.lazy(() =>
  z.object({
    tag: z.string().refine(tag => widgetTagSet.has(tag), 'Unsupported widget tag.'),
    attrs: z.record(z.string(), z.string()),
    href: z.string().optional(),
    file: z.string().optional(),
    fileMeta: z.string().optional(),
    citation: z.literal(true).optional(),
    sourceChip: z.literal(true).optional(),
    codeBlock: z.string().optional(),
    diagramCard: z.literal(true).optional(),
    diagramBar: z.string().optional(),
    diagramAction: diagramActionSchema.optional(),
    diagramPressed: z.literal(true).optional(),
    jcTable: z.literal(true).optional(),
    jcTableWrap: z.literal(true).optional(),
    jcPaper: z.string().optional(),
    jcText: z.string().optional(),
    jcBorder: z.literal(true).optional(),
    jcDefaultControl: z.literal(true).optional(),
    standardProse: z.literal(true).optional(),
    carouselProgress: z.number().min(-1).max(1).optional(),
    glyph: z.string().optional(),
    style: z.number().int().nonnegative(),
    control: z.number().int().nonnegative(),
    input: widgetInputStateSchema.nullable(),
    selected: z.boolean().optional(),
    raster: z.string().optional(),
    embedded: z.literal(true).optional(),
    children: z.array(widgetTreeNodeSchema),
  }),
);

const widgetTreeNodeSchema: z.ZodType<WidgetTreeNode> = z.union([
  z.string(),
  widgetTreeElementSchema,
]);

export const MAX_WIDGET_DEPTH = 60;
export const MAX_WIDGET_NODES = 2500;
export const MAX_WIDGET_STYLES = 2500;
const MAX_FRAME_STYLES = 2000;

// Bound an untrusted document's request for space in the transcript.
export const MAX_LIVE_FRAME_HEIGHT = 32_768;
export const liveFrameHeightSchema = z.number().int().positive().max(MAX_LIVE_FRAME_HEIGHT);

const MAX_WIDGET_ATTRS = widgetAttributes.length + 16;

function withinWidgetTreeBudget(
  root: unknown,
  maxDepth = MAX_WIDGET_DEPTH,
  maxNodes = MAX_WIDGET_NODES,
): boolean {
  const stack: { readonly node: unknown; readonly depth: number }[] = [{ node: root, depth: 0 }];
  let nodes = 0;
  while (stack.length > 0) {
    const entry = stack.pop();
    if (!entry) break;
    const { node, depth } = entry;
    if (++nodes > maxNodes || depth > maxDepth) return false;
    if (typeof node === 'string') continue;
    if (typeof node !== 'object' || node === null || Array.isArray(node)) return false;
    if (!('tag' in node) || typeof node.tag !== 'string' || !widgetTagSet.has(node.tag)) {
      return false;
    }
    if (
      !('attrs' in node) ||
      typeof node.attrs !== 'object' ||
      node.attrs === null ||
      Array.isArray(node.attrs) ||
      Object.keys(node.attrs).length > MAX_WIDGET_ATTRS
    ) {
      return false;
    }
    if (!('children' in node) || !Array.isArray(node.children)) return false;
    if (node.children.length > maxNodes) return false;
    for (let i = node.children.length - 1; i >= 0; i--) {
      stack.push({ node: node.children[i], depth: depth + 1 });
    }
  }
  return true;
}

function hasBoundedStyleArray(
  value: unknown,
  maxStyles: number,
): value is {
  readonly tree: unknown;
  readonly styles: readonly unknown[];
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  if (!('tree' in value) || !('styles' in value)) return false;
  if (!Array.isArray(value.styles) || value.styles.length > maxStyles) return false;
  for (const row of value.styles) {
    if (!Array.isArray(row) || row.length !== widgetStyles.length) return false;
  }
  return true;
}

const widgetLayoutSchema = z.object({
  tree: widgetTreeNodeSchema,
  styles: z.array(z.array(z.string()).length(widgetStyles.length)).max(MAX_WIDGET_STYLES),
  partial: z.boolean(),
  width: z.number(),
  liveFrameHeight: liveFrameHeightSchema.optional(),
});

export type WidgetLayout = z.infer<typeof widgetLayoutSchema>;

const originalOnlyPayloadSchema = z.object({ originalOnly: z.literal(true) });
export type WidgetPayload = { originalOnly: true } | WidgetLayout;

export function parseFrameLayout(value: unknown): WidgetLayout | null {
  if (!hasBoundedStyleArray(value, MAX_FRAME_STYLES)) return null;
  // Only the verified top preload can reserve a live surface. A child can
  // supply a passive tree, never a request to reveal the provider webview.
  if ('liveFrameHeight' in value) return null;
  if (typeof value.tree !== 'object' || value.tree === null || Array.isArray(value.tree)) {
    return null;
  }
  if (!withinWidgetTreeBudget(value.tree)) return null;
  const full = widgetLayoutSchema.safeParse(value);
  return full.success ? full.data : null;
}

export function parseWidgetPayload(value: unknown): WidgetPayload | null {
  const original = originalOnlyPayloadSchema.safeParse(value);
  if (original.success) return original.data;
  if (!hasBoundedStyleArray(value, MAX_WIDGET_STYLES)) return null;
  if (!withinWidgetTreeBudget(value.tree)) return null;
  const full = widgetLayoutSchema.safeParse(value);
  return full.success ? full.data : null;
}
