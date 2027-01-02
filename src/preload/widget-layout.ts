import { firstNonEmpty } from '../shared/strings.ts';
import {
  MAX_WIDGET_DEPTH,
  MAX_WIDGET_NODES,
  MAX_WIDGET_STYLES,
  parseFrameLayout,
  widgetAttributes,
  widgetHTML,
  widgetStyles,
  widgetSVG,
  type DiagramActionKind,
  type WidgetInputState,
  type WidgetLayout,
  type WidgetTreeElement,
  type WidgetTreeNode,
} from '../shared/widget-constants.ts';
import { codeHeader, editorCode } from './code-block.ts';
import { type FileCardInfo } from './dom-adapter.ts';
import {
  anchorDestination,
  getElementInnerText,
  getElementTitle,
  isElement,
  isHTMLAnchorElement,
  isHTMLCanvasElement,
  isHTMLElement,
  isHTMLIFrameElement,
  isHTMLImageElement,
  isHTMLInputElement,
  isHTMLOptionElement,
  isHTMLSelectElement,
  isHTMLSlotElement,
  isHTMLTextAreaElement,
  isTextNode,
  tryClickElement,
} from './dom-guards.ts';
import { createWidgetLabelReader, isWidgetArtwork } from './provider-theme.ts';

interface CachedRaster {
  readonly src: string;
  readonly width: number;
  readonly height: number;
  readonly budget: number;
  readonly data: string | undefined;
}

interface MapFrame {
  readonly width: number;
  readonly height: number;
  readonly pins: string;
  readonly data: string;
}

type GlyphPart = 'before' | 'after' | 'text';

// Gemini's mini-apps use ligatures from a font loaded only in the preview.
// Keep a readable direction while the font loads or if it is unavailable.
const iconDirections = new Map([
  ['west', '←'],
  ['east', '→'],
  ['north', '↑'],
  ['south', '↓'],
  ['arrow_back', '←'],
  ['arrow_forward', '→'],
  ['arrow_upward', '↑'],
  ['arrow_downward', '↓'],
]);

interface CachedGlyph {
  readonly key: string;
  readonly data: string;
}

interface WidgetControlFrameRef {
  readonly frame: EmbeddedFrameState;
  readonly control: number;
}

export type WidgetControlHandle = Element | WidgetControlFrameRef;

export interface EmbeddedFrameState {
  readonly node: HTMLIFrameElement;
  readonly url: string;
  readonly slot: string;
  readonly handles: Map<number, number>;
  attempts: number;
  readonly live: boolean;
  readonly wrapper?: Document;
  readonly nested?: HTMLIFrameElement;
  liveHeight?: number;
  awaitingControl?: boolean;
  token?: string;
  unavailable?: boolean;
  layout?: WidgetLayout | null;
  controls?: Map<number, WidgetControlHandle>;
  observer?: MutationObserver | ReturnType<typeof watchWidgetLayout>;
  resize?: ResizeObserver;
  retry?: ReturnType<typeof setTimeout> | null;
  reload?: () => void;
}

export interface WidgetIdRegistry {
  readonly nodeIds: WeakMap<Element, number>;
  next: number;
  readonly images: WeakMap<Element, CachedRaster>;
  readonly mapFrames: WeakMap<Element, MapFrame[]>;
  readonly glyphs: WeakMap<Element, Partial<Record<GlyphPart, CachedGlyph>>>;
  omit?: Set<Element> | null;
  watchImage?: (node: HTMLImageElement) => void;
  watchMap?: (node: HTMLCanvasElement) => HTMLVideoElement | undefined;
  recoverImage?: (node: HTMLImageElement, accept: (image: ImageBitmap) => void) => void;
  watchShadow?: (root: ShadowRoot) => void;
  fileCardInfo?: (node: Element) => FileCardInfo | null;
  standardProse?: (node: Element) => boolean;
  sourceChip?: (node: Element) => boolean;
}

export function createWidgetIdRegistry(): WidgetIdRegistry {
  return {
    nodeIds: new WeakMap(),
    next: 1,
    images: new WeakMap(),
    mapFrames: new WeakMap(),
    glyphs: new WeakMap(),
  };
}

export type CollectWidgetResult =
  | { readonly pending: true; readonly layout?: undefined; readonly controls?: undefined }
  | {
      readonly pending?: false;
      readonly layout: WidgetLayout;
      readonly controls: Map<number, WidgetControlHandle>;
    };

const heightIndex = widgetStyles.indexOf('height');
const rowsIndex = widgetStyles.indexOf('grid-template-rows');
const leftIndex = widgetStyles.indexOf('left');
const translateIndex = widgetStyles.indexOf('translate');
const transformIndex = widgetStyles.indexOf('transform');
const horizontalSizes = ['width', 'margin-left', 'margin-right'].map(
  name => [name, widgetStyles.indexOf(name)] as const,
);

export function collectWidget(
  root: Element,
  ids: WidgetIdRegistry,
  embedded?: (node: HTMLIFrameElement) => EmbeddedFrameState | null,
): CollectWidgetResult | null {
  // Keep unsupported content on its original interactive surface.
  if (
    root.localName === 'body' &&
    !getElementInnerText(root).trim() &&
    !root.querySelector('svg,img,button,input,textarea,select,canvas')
  ) {
    return { pending: true };
  }
  const unsupported = 'video,audio,object,embed,[contenteditable=true]';
  const usesThemeInk = createWidgetLabelReader(root);
  const styles: string[][] = [];
  const seen = new Map<string, number>();
  const controls = new Map<number, WidgetControlHandle>();
  let mapIndex = 0;
  let count = 0;
  let pending = false;
  let hasVisual = false;
  let partial = false;
  let missingFrames = 0;
  let paintedFrames = 0;
  let liveFrameHeight: number | undefined;
  const drawableCount = [...root.querySelectorAll('img,canvas')].filter(el => {
    if (ids.omit?.has(el)) return false;
    for (let p = el.parentElement; p && p !== root; p = p.parentElement) {
      if (ids.omit?.has(p)) return false;
    }
    const w = isHTMLCanvasElement(el) ? el.width : isHTMLImageElement(el) ? el.naturalWidth : 0;
    const h = isHTMLCanvasElement(el) ? el.height : isHTMLImageElement(el) ? el.naturalHeight : 0;
    return !w || !h || Math.max(w, h) > 64;
  }).length;
  const imageBudget = Math.min(1100000, Math.floor(1200000 / Math.max(1, drawableCount)));
  const diagramControls = new WeakMap<Element, DiagramActionKind>();
  const diagramBars = new WeakMap<Element, string>();
  const diagramCards = new WeakSet<Element>();
  const codeLanguages = new WeakMap<Element, string>();
  const omittedHeaders = new WeakSet<Element>();

  function buttonLabel(el: Element): string {
    return firstNonEmpty(
      el.getAttribute('aria-label'),
      getElementTitle(el),
      getElementInnerText(el),
    )
      .replace(/\s+/g, ' ')
      .trim();
  }

  function classifyDiagramAction(el: Element): DiagramActionKind | null {
    const label = buttonLabel(el);
    if (/^(?:expand preview|full\s?screen|enlarge)$/i.test(label)) return 'expand';
    if (/^(?:code|code view|source|source code)$/i.test(label)) return 'code';
    if (/^(?:preview|render|diagram)$/i.test(label)) return 'preview';
    if (/^copy(?:\s+(?:code|source|svg|mermaid|diagram))?$/i.test(label)) return 'copy';
    return null;
  }

  function formatDiagramTitle(raw: string): string {
    const clean = raw.replace(/\s+/g, ' ').trim();
    if (!clean) return 'Diagram';
    if (/^svg$/i.test(clean)) return 'SVG';
    if (/^mermaid$/i.test(clean)) return 'Mermaid';
    if (/^html$/i.test(clean)) return 'HTML';
    return clean.slice(0, 60);
  }

  function queryDeep(scope: ParentNode, selector: string): Element[] {
    const found: Element[] = [];
    const stack: { node: Element | null; readonly depth: number }[] = [
      { node: scope.firstElementChild, depth: 1 },
    ];
    let visited = 0;
    while (stack.length > 0 && visited < MAX_WIDGET_NODES) {
      const top = stack[stack.length - 1];
      if (!top?.node) {
        stack.pop();
        continue;
      }
      const el = top.node;
      top.node = el.nextElementSibling;
      visited++;
      if (el.matches(selector)) found.push(el);
      if (visited >= MAX_WIDGET_NODES) break;
      if (top.depth < MAX_WIDGET_DEPTH) {
        if (el.shadowRoot?.firstElementChild) {
          stack.push({ node: el.shadowRoot.firstElementChild, depth: top.depth + 1 });
        }
        if (el.firstElementChild) {
          stack.push({ node: el.firstElementChild, depth: top.depth + 1 });
        }
      }
    }
    return found;
  }

  function isLargeDiagram(el: Element): boolean {
    if (el.localName === 'pre') return true;
    if (el.localName !== 'svg' || el.closest('button,[role="button"]')) return false;
    const rect = typeof el.getBoundingClientRect === 'function' ? el.getBoundingClientRect() : null;
    if (rect && (rect.width > 0 || rect.height > 0)) return rect.width >= 60 || rect.height >= 60;
    const w = parseFloat(el.getAttribute('width') ?? '0');
    const h = parseFloat(el.getAttribute('height') ?? '0');
    return w >= 60 || h >= 60;
  }

  function scanStructure(): void {
    // Identify provider diagram cards (e.g., Mermaid/SVG with preview/code/expand bars)
    // and code blocks with redundant provider copy headers so Just Chat renders one native header.
    const seenBars = new Set<Element>();
    const largeDiagramsByContainer = new WeakMap<Element, readonly Element[]>();
    const diagramBodyByPair = new WeakMap<Element, WeakMap<Element, boolean>>();
    const getLargeDiagrams = (container: Element): readonly Element[] => {
      let cached = largeDiagramsByContainer.get(container);
      if (!cached) {
        cached = queryDeep(container, 'pre,svg').filter(isLargeDiagram);
        largeDiagramsByContainer.set(container, cached);
      }
      return cached;
    };
    const hasDiagramBody = (container: Element, bar: Element): boolean => {
      let byBar = diagramBodyByPair.get(container);
      if (!byBar) {
        byBar = new WeakMap<Element, boolean>();
        diagramBodyByPair.set(container, byBar);
      }
      const cached = byBar.get(bar);
      if (cached !== undefined) return cached;
      const value = getLargeDiagrams(container).some(el => !bar.contains(el));
      byBar.set(bar, value);
      return value;
    };
    for (const button of queryDeep(root, 'button,[role="button"]')) {
      if (ids.omit?.has(button)) continue;
      const action = classifyDiagramAction(button);
      if (!action || action === 'copy') continue;
      let bar = button.parentElement;
      for (let hops = 0; bar && bar !== root && hops < 5; hops++) {
        if (seenBars.has(bar)) {
          bar = null;
          break;
        }
        const parent = bar.parentElement;
        if (!parent || parent === root) {
          bar = null;
          break;
        }
        if (hasDiagramBody(parent, bar)) break;
        bar = parent;
      }
      if (!bar || bar === root || seenBars.has(bar)) continue;
      const card = bar.parentElement;
      if (!card || card === root || !hasDiagramBody(card, bar)) continue;
      seenBars.add(bar);
      const barButtons = [...bar.querySelectorAll('button,[role="button"]')];
      let hasControl = false;
      for (const b of barButtons) {
        const kind = classifyDiagramAction(b);
        if (kind) {
          diagramControls.set(b, kind);
          hasControl = true;
        }
      }
      if (!hasControl) continue;
      const titleParts: string[] = [];
      for (const node of bar.childNodes) {
        if (isTextNode(node) && node.data.trim()) {
          titleParts.push(node.data.trim());
        } else if (
          isElement(node) &&
          !node.matches('button,[role="button"]') &&
          !node.querySelector('button,[role="button"]')
        ) {
          const t = getElementInnerText(node).trim();
          if (t && t.length <= 40) titleParts.push(t);
        }
      }
      diagramBars.set(bar, formatDiagramTitle(titleParts.join(' ')));
      diagramCards.add(card);
    }
    for (const pre of queryDeep(root, 'pre')) {
      if (ids.omit?.has(pre)) continue;
      let inDiagram = false;
      for (let p = pre.parentElement; p && p !== root; p = p.parentElement) {
        if (diagramCards.has(p)) {
          inDiagram = true;
          break;
        }
      }
      if (inDiagram) continue;
      const { header, language } = codeHeader(pre, root);
      if (header) omittedHeaders.add(header);
      codeLanguages.set(pre, (language || 'Code').slice(0, 40));
    }
  }
  scanStructure();

  function originalPart(label: string | null | undefined): string | null {
    partial = true;
    if (!label) return null;
    return label;
  }

  function isVectorImage(node: HTMLImageElement): boolean {
    const src = node.currentSrc || (node.getAttribute('src') ?? '');
    return /^data:image\/svg\+xml[;,]/i.test(src) || /\.svg(?:$|[?#])/i.test(src);
  }

  function drawableSize(
    node: HTMLImageElement | HTMLCanvasElement,
    natW: number,
    natH: number,
    isBitmap: boolean,
  ): { readonly width: number; readonly height: number } {
    const rect = node.getBoundingClientRect();
    const dpr = node.ownerDocument.defaultView?.devicePixelRatio ?? 1;
    const longest = Math.max(natW, natH);
    const displayScale = Math.max((rect.width || natW) / natW, (rect.height || natH) / natH) * dpr;
    const scale = isBitmap
      ? Math.min(1, 2048 / longest)
      : Math.min(3072 / longest, Math.max(Math.min(1, 960 / longest), displayScale));
    return {
      width: Math.max(1, Math.round(natW * scale)),
      height: Math.max(1, Math.round(natH * scale)),
    };
  }

  function rasterizeDrawable(
    node: HTMLImageElement | HTMLCanvasElement,
    natW: number,
    natH: number,
    isBitmap: boolean,
    source: CanvasImageSource = node,
  ): { readonly width: number; readonly height: number; readonly data: string | undefined } {
    const { width, height } = drawableSize(node, natW, natH, isBitmap);
    const canvas = node.ownerDocument.createElement('canvas');
    function draw(w: number, h: number): void {
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable.');
      ctx.drawImage(source, 0, 0, w, h);
    }
    try {
      draw(width, height);
      let data = canvas.toDataURL('image/png');
      if (data.length > imageBudget) {
        data = canvas.toDataURL('image/webp', 0.94);
        if (data.length > imageBudget) {
          data = canvas.toDataURL('image/webp', 0.88);
          while (data.length > imageBudget && Math.max(canvas.width, canvas.height) > 64) {
            const ratio = Math.min(0.75, Math.sqrt(imageBudget / data.length));
            draw(
              Math.max(1, Math.round(canvas.width * ratio)),
              Math.max(1, Math.round(canvas.height * ratio)),
            );
            data = canvas.toDataURL('image/webp', 0.88);
          }
        }
      }
      return { width, height, data };
    } catch {
      return { width, height, data: undefined };
    }
  }

  function hasPaintedCanvas(node: HTMLCanvasElement, source: CanvasImageSource = node): boolean {
    if (!node.width || !node.height) return false;
    try {
      const probe = node.ownerDocument.createElement('canvas');
      const w = Math.min(node.width, 48);
      const h = Math.min(node.height, 48);
      probe.width = w;
      probe.height = h;
      const ctx = probe.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;
      ctx.drawImage(source, 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let i = 3; i < data.length; i += 4) {
        if ((data[i] ?? 0) > 0) return true;
      }
      return false;
    } catch {
      return false;
    }
  }

  function storeStyle(values: string[]): number {
    const signature = JSON.stringify(values);
    let styleIndex = seen.get(signature);
    if (styleIndex === undefined) {
      styleIndex = styles.length;
      seen.set(signature, styleIndex);
      styles.push(values);
    }
    return styleIndex;
  }

  function glyphImage(
    node: Element,
    css: CSSStyleDeclaration,
    glyphText: string,
    part: GlyphPart,
    named = false,
  ): string | undefined {
    if (!named && !/^[\uE000-\uF8FF\u{F0000}-\u{FFFFD}]$/u.test(glyphText)) return undefined;
    // Paint private icon fonts in the document that owns them.
    const font = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(' ');
    const key = [glyphText, font, css.color].join('|');
    if (!node.ownerDocument.fonts.check(font, glyphText)) return undefined;
    const glyphs = ids.glyphs.get(node) ?? {};
    const previous = glyphs[part];
    if (previous?.key === key) return previous.data;
    const canvas = node.ownerDocument.createElement('canvas');
    const size = Math.ceil(parseFloat(css.fontSize) * 2);
    if (!size || size > 256) return undefined;
    canvas.width = canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return undefined;
    ctx.font = font;
    ctx.scale(2, 2);
    ctx.fillStyle = css.color;
    ctx.textAlign = 'center';
    const metrics = ctx.measureText(glyphText);
    // FontFaceSet.check can succeed with a fallback font. Don't crop a
    // string of letters into the space meant for one icon.
    if (named && metrics.width > size / 2 + 1) return undefined;
    ctx.fillText(
      glyphText,
      size / 4,
      (size / 2 + metrics.actualBoundingBoxAscent - metrics.actualBoundingBoxDescent) / 2,
    );
    const px = ctx.getImageData(0, 0, size, size).data;
    let inked = false;
    for (let i = 3; i < px.length; i += 4) {
      if ((px[i] ?? 0) > 10) {
        inked = true;
        break;
      }
    }
    if (!inked) return undefined;
    const data = canvas.toDataURL('image/png');
    glyphs[part] = { key, data };
    ids.glyphs.set(node, glyphs);
    return data;
  }

  // Generated content is absent from childNodes. Keep small text icons
  // and empty decorative boxes as passive spans using the same style list.
  function decoration(
    node: Element,
    view: Window,
    side: 'before' | 'after',
    depth: number,
  ): WidgetTreeElement | null {
    const css = view.getComputedStyle(node, `::${side}`);
    const text = /^"([^"\\]{0,8})"$/u.exec(css.content)?.[1];
    if (
      text === undefined ||
      // The chat paints the control's fill. A second copy of the
      // provider's animated background can cover the new selection.
      (!text &&
        (node.matches('button[data-d-component][data-jc-paper]') ||
          node.matches(`[data-jc-layers~="${side}"]`))) ||
      css.display === 'none' ||
      css.visibility === 'hidden' ||
      css.maskImage !== 'none'
    )
      return null;
    count += text ? 2 : 1;
    if (count > MAX_WIDGET_NODES || depth + (text ? 2 : 1) > MAX_WIDGET_DEPTH)
      throw new RangeError();
    return {
      tag: 'span',
      attrs: { 'aria-hidden': 'true' },
      control: 0,
      input: null,
      style: storeStyle(widgetStyles.map(key => css.getPropertyValue(key))),
      glyph: glyphImage(node, css, text, side),
      children: text ? [text] : [],
    };
  }

  function preserveFlowSizes(node: Element, css: CSSStyleDeclaration, values: string[]): void {
    if (!('computedStyleMap' in node) || typeof node.computedStyleMap !== 'function') return;
    const styles = node.computedStyleMap();
    // A cached preview can outlive its original viewport. Keep responsive
    // rows and auto margins flexible without resizing fixed artwork.
    if (root.localName === 'body' || node.matches('[data-d-component]')) {
      for (const [name, index] of horizontalSizes) {
        const size = styles.get(name);
        if (!size) continue;
        if ('value' in size && size.value === 'auto') values[index] = 'auto';
        else if ('unit' in size && size.unit === 'percent') values[index] = String(size);
      }
    }
    const height = styles.get('height');
    if (!height || !('value' in height) || height.value !== 'auto') return;
    values[heightIndex] = 'auto';
    // getComputedStyle resolves even implicit grid rows to pixel heights.
    // The original track definition lets captions grow with the chat font.
    if (
      (css.display === 'grid' || css.display === 'inline-grid') &&
      css.gridAutoRows === 'auto' &&
      values[rowsIndex]
    ) {
      const rows = styles.get('grid-template-rows');
      if (rows) values[rowsIndex] = String(rows);
    }
  }

  function visit(node: Node, depth: number): WidgetTreeNode | null {
    if (isTextNode(node)) {
      if (++count > MAX_WIDGET_NODES || depth > MAX_WIDGET_DEPTH) throw new RangeError();
      return node.data;
    }
    if (
      !isElement(node) ||
      ids.omit?.has(node) ||
      omittedHeaders.has(node) ||
      ['script', 'style', 'link', 'template', 'noscript'].includes(node.localName)
    ) {
      return null;
    }
    if (++count > MAX_WIDGET_NODES || depth > MAX_WIDGET_DEPTH) throw new RangeError();
    const view = node.ownerDocument.defaultView;
    if (!view) return null;
    const css = view.getComputedStyle(node);
    if (css.display === 'none' || css.visibility === 'hidden') return null;
    const name = node.localName;
    // Drop empty CSS-mask icon placeholders that would otherwise paint as solid blank squares.
    const maskImage = css.maskImage || css.getPropertyValue('-webkit-mask-image');
    if (
      !node.childNodes.length &&
      !node.shadowRoot &&
      !['img', 'canvas', 'input', 'textarea', 'select', 'hr', 'br', 'svg'].includes(name) &&
      !(node.namespaceURI ?? '').includes('/svg') &&
      Boolean(maskImage && maskImage !== 'none')
    ) {
      return null;
    }
    if (isHTMLIFrameElement(node)) {
      const frame = embedded?.(node) ?? null;
      if (!frame) {
        missingFrames++;
        return originalPart(node.title);
      }
      if (frame.liveHeight) {
        liveFrameHeight = frame.liveHeight;
        paintedFrames++;
        hasVisual = true;
        // Keep the frame's place among the surrounding prose and controls.
        // The shell never receives its document, scripts or event handlers.
        return {
          tag: 'div',
          attrs: { title: node.title },
          style: storeStyle(widgetStyles.map(() => '')),
          control: 0,
          input: null,
          embedded: true,
          children: [],
        };
      }
      if (!frame.layout) {
        pending = true;
        return null;
      }
      const fl = parseFrameLayout(frame.layout);
      if (!fl) {
        missingFrames++;
        return originalPart(node.title);
      }
      paintedFrames++;
      hasVisual = true;
      if (fl.partial) partial = true;
      const offset = styles.length;
      const styleCount = fl.styles.length;
      if (offset + styleCount > MAX_WIDGET_STYLES) throw new RangeError();
      styles.push(...fl.styles);
      function adopt(item: WidgetTreeNode, level = 0): WidgetTreeNode {
        if (typeof item === 'string') {
          if (++count > MAX_WIDGET_NODES || level + depth > MAX_WIDGET_DEPTH) {
            throw new RangeError();
          }
          return item;
        }
        if (
          !Number.isInteger(item.style) ||
          item.style < 0 ||
          item.style >= styleCount ||
          ++count > MAX_WIDGET_NODES ||
          level + depth > MAX_WIDGET_DEPTH
        ) {
          throw new RangeError();
        }
        let control = 0;
        if (item.control) {
          let mapped = frame?.handles.get(item.control);
          if (mapped === undefined && frame) {
            mapped = ids.next++;
            frame.handles.set(item.control, mapped);
          }
          if (mapped !== undefined && frame) {
            control = mapped;
            controls.set(control, { frame, control: item.control });
          }
        }
        return {
          ...item,
          style: item.style + offset,
          control,
          children: item.children.map(child => adopt(child, level + 1)),
        };
      }
      const adopted = adopt(fl.tree);
      if (typeof adopted === 'string') return adopted;
      // The document body uses the chat palette. Preserve that relationship
      // when a cached reply stops receiving layouts after the next turn.
      return { ...adopted, embedded: true, jcPaper: 'page', jcText: 'ink' };
    }
    if (
      node.matches(unsupported) ||
      node.matches('select[multiple]') ||
      (isHTMLInputElement(node) &&
        !['checkbox', 'radio', 'range', 'text', 'search', 'number', 'button'].includes(node.type))
    ) {
      return originalPart(firstNonEmpty(node.getAttribute('aria-label'), getElementTitle(node)));
    }
    let href: string | undefined = isHTMLAnchorElement(node)
      ? anchorDestination(node)
      : name === 'use'
        ? firstNonEmpty(node.getAttribute('href'), node.getAttribute('xlink:href')) || undefined
        : undefined;
    if (name === 'use' && href && !href.startsWith('#')) {
      const url = URL.parse(href, node.baseURI);
      if (!url) return originalPart(node.getAttribute('aria-label'));
      if (url.href.split('#')[0] === node.ownerDocument.URL.split('#')[0]) href = url.hash;
    }
    if (name === 'use' && (!href || !/^#[\w:.-]+$/.test(href))) {
      return originalPart(node.getAttribute('aria-label'));
    }

    let rasterData: string | undefined;
    const editor = editorCode(node);
    let outputTag = editor ? 'pre' : name;
    if (isHTMLCanvasElement(node)) {
      // WebGL can discard the map buffer after compositing. An unrelated
      // layout update must not leave the pins floating over a blank map.
      if (hasPaintedCanvas(node)) {
        rasterData = rasterizeDrawable(node, node.width, node.height, true).data;
      }
      const map = node.closest('[data-testid=chatgpt-map-canvas]');
      if (map && ids.watchMap) {
        // Expanding and collapsing can replace the canvas. Only reuse a
        // frame for the same map in this reply, at the same dimensions.
        const { width, height } = node;
        const index = mapIndex++;
        const frames = ids.mapFrames.get(root) ?? [];
        const last = frames[index];
        const pins = JSON.stringify(
          [...map.querySelectorAll('button[aria-haspopup=dialog]')].map(buttonLabel),
        );
        if (!rasterData) {
          const frame = ids.watchMap(node);
          if (
            frame?.videoWidth === width &&
            frame.videoHeight === height &&
            hasPaintedCanvas(node, frame)
          ) {
            rasterData = rasterizeDrawable(node, width, height, true, frame).data;
          }
        }
        if (rasterData) {
          frames[index] = { width, height, pins, data: rasterData };
          ids.mapFrames.set(root, frames);
        } else if (last?.width === width && last.height === height && last.pins === pins) {
          rasterData = last.data;
        }
      }
      if (!rasterData) {
        return originalPart(firstNonEmpty(node.getAttribute('aria-label'), getElementTitle(node)));
      }
      outputTag = 'img';
      hasVisual = true;
    } else if (isHTMLImageElement(node)) {
      if (!node.complete) {
        ids.watchImage?.(node);
        return null;
      }
      if (!node.naturalWidth) return originalPart(node.alt);
      // An SVG image can have a small intrinsic viewport and still paint
      // sharply at any size. Sample it at the size the reader actually sees.
      const bitmap = !isVectorImage(node);
      const { width, height } = drawableSize(node, node.naturalWidth, node.naturalHeight, bitmap);
      let raster = ids.images.get(node);
      if (
        raster?.src !== node.currentSrc ||
        raster.width !== width ||
        raster.height !== height ||
        // A streaming reply can add several photos in succession. Keep
        // pending requests and already recovered pixels that still fit.
        (raster.budget !== imageBudget &&
          (!ids.recoverImage || (raster.data?.length ?? 0) > imageBudget))
      ) {
        const painted = rasterizeDrawable(node, node.naturalWidth, node.naturalHeight, bitmap);
        raster = {
          src: node.currentSrc,
          width: painted.width,
          height: painted.height,
          budget: imageBudget,
          data: painted.data,
        };
        ids.images.set(node, raster);
        if (!painted.data && node.currentSrc) {
          const original = raster;
          ids.recoverImage?.(node, image => {
            if (node.currentSrc !== original.src || ids.images.get(node) !== original) return;
            const recovered = rasterizeDrawable(
              node,
              node.naturalWidth,
              node.naturalHeight,
              true,
              image,
            );
            ids.images.set(node, { ...original, data: recovered.data });
          });
        }
      }
      if (!raster.data) return originalPart(node.alt);
      rasterData = raster.data;
      hasVisual = true;
    }
    if ((node.namespaceURI ?? '').includes('/svg') && !widgetSVG.includes(name)) {
      return originalPart(node.getAttribute('aria-label'));
    }
    if (name === 'svg') hasVisual = true;
    if (node.shadowRoot) ids.watchShadow?.(node.shadowRoot);
    const fileInfo = ids.fileCardInfo?.(node);
    const contentNodes: Iterable<Node> =
      name === 'canvas' || fileInfo
        ? []
        : node.shadowRoot
          ? node.shadowRoot.childNodes
          : isHTMLSlotElement(node) && node.assignedNodes().length
            ? node.assignedNodes({ flatten: true })
            : node.childNodes;
    const tag =
      widgetSVG.includes(outputTag) && (node.namespaceURI ?? '').includes('/svg')
        ? outputTag
        : widgetHTML.includes(outputTag) || outputTag === 'input'
          ? outputTag
          : 'div';
    const plainLabel = isHTMLElement(node) && usesThemeInk(node, css);
    const values = widgetStyles.map(k => css.getPropertyValue(k));
    const missingBefore = missingFrames;
    const paintedBefore = paintedFrames;
    const containedLiveFrame = Boolean(liveFrameHeight);
    const children: WidgetTreeNode[] = editor ? [editor.text] : [];
    for (const childNode of editor ? [] : contentNodes) {
      const visited = visit(childNode, depth + 1);
      if (visited !== null) children.push(visited);
    }
    if (
      isWidgetArtwork(root, node) &&
      node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      !editor &&
      !fileInfo &&
      !['img', 'canvas', 'input', 'textarea', 'select', 'br', 'hr'].includes(name)
    ) {
      const before = decoration(node, view, 'before', depth);
      const after = decoration(node, view, 'after', depth);
      if (before) children.unshift(before);
      if (after) children.push(after);
    }
    const wrapsLiveFrame = !containedLiveFrame && liveFrameHeight;
    if (wrapsLiveFrame || (missingFrames > missingBefore && paintedFrames === paintedBefore)) {
      // Providers often put the iframe inside a fixed-height placeholder.
      // Let the reserved space (or the remaining prose) determine its size.
      for (const key of [
        'height',
        'min-height',
        'max-height',
        'grid-template-rows',
        'flex-basis',
      ]) {
        const idx = widgetStyles.indexOf(key);
        if (idx >= 0) values[idx] = '';
      }
    }
    if (wrapsLiveFrame) {
      // The one live surface spans the chat column. Keep siblings above
      // and below it even if the original preview used a narrow side panel.
      values[widgetStyles.indexOf('display')] = 'block';
      for (const key of [
        'width',
        'min-width',
        'max-width',
        'position',
        'transform',
        'translate',
        'scale',
      ]) {
        values[widgetStyles.indexOf(key)] = '';
      }
    }
    // Keep wide scrollable table wrappers flush with the chat text margin.
    if (
      name !== 'table' &&
      node.querySelector(':scope > table, :scope > [role="table"]') &&
      css.position === 'relative' &&
      parseFloat(css.left) > 0 &&
      (css.translate.includes('-') || css.transform.includes('-'))
    ) {
      if (leftIndex >= 0) values[leftIndex] = '0px';
      if (translateIndex >= 0) values[translateIndex] = 'none';
      if (transformIndex >= 0) values[transformIndex] = 'none';
    }
    // Used pixel heights belong to the provider's font metrics. Let normal
    // flow grow when text wraps differently in the reader's column.
    if (
      node.namespaceURI === 'http://www.w3.org/1999/xhtml' &&
      !['img', 'canvas', 'input', 'textarea', 'select'].includes(name) &&
      heightIndex >= 0
    ) {
      preserveFlowSizes(node, css, values);
    }
    if (node === root) {
      for (const key of ['position', 'top', 'right', 'bottom', 'left', 'height', 'width']) {
        const idx = widgetStyles.indexOf(key);
        if (idx >= 0) values[idx] = '';
      }
    }
    const styleIndex = storeStyle(values);
    const attrs: Record<string, string> = {};
    for (const attribute of widgetAttributes) {
      const attrVal = node.getAttribute(attribute);
      if (attrVal !== null) attrs[attribute] = attrVal;
    }
    const file = fileInfo?.title;
    const fileMeta = fileInfo?.subtitle;
    const parentPointer =
      node.parentElement !== null && view.getComputedStyle(node.parentElement).cursor === 'pointer';
    const carousel = node.matches('[data-d-component=carousel]');
    const isControl =
      carousel ||
      Boolean(file) ||
      (css.cursor === 'pointer' && node.parentElement !== null && !parentPointer && name !== 'a') ||
      node.matches(
        'button,summary,input,textarea,select,[onclick],[tabindex]:not([tabindex="-1"]),[role=button],[role=tab],[role=switch],[role=checkbox],[role=radio],[role=option]',
      );
    let controlId = 0;
    if (isControl) {
      const existingId = ids.nodeIds.get(node);
      if (existingId !== undefined) {
        controlId = existingId;
      } else {
        controlId = ids.next++;
        ids.nodeIds.set(node, controlId);
      }
      controls.set(controlId, node);
    }
    const input: WidgetInputState | null = isHTMLInputElement(node)
      ? {
          type: node.type,
          value: node.value,
          checked: node.checked,
          min: node.min,
          max: node.max,
          step: node.step,
        }
      : isHTMLTextAreaElement(node)
        ? { type: 'textarea', value: node.value }
        : null;

    const item: WidgetTreeElement = {
      tag,
      attrs,
      style: styleIndex,
      control: controlId,
      input,
      children,
    };
    if (!file && href !== undefined) item.href = href;
    if (file) item.file = file;
    if (fileMeta) item.fileMeta = fileMeta;
    if (
      tag === 'a' &&
      node.closest(
        '[data-testid*="citation" i],[class*="citation" i],[data-d-component*="citation" i],cite,sup',
      )
    ) {
      item.citation = true;
    }
    const codeBlock = editor ? editor.language || 'Code' : codeLanguages.get(node);
    if (codeBlock) item.codeBlock = codeBlock;
    if (diagramCards.has(node)) item.diagramCard = true;
    const diagramBar = diagramBars.get(node);
    if (diagramBar) item.diagramBar = diagramBar;
    const diagramAction = diagramControls.get(node);
    if (diagramAction) {
      item.diagramAction = diagramAction;
      if (
        (diagramAction === 'code' || diagramAction === 'preview') &&
        (node.getAttribute('aria-pressed') === 'true' ||
          node.getAttribute('aria-selected') === 'true' ||
          (isHTMLElement(node) && node.dataset['jcPaper'] === 'selected'))
      ) {
        item.diagramPressed = true;
      }
    }
    const jcTable = (tag === 'table' || attrs['role'] === 'table') && root.localName !== 'body';
    if (jcTable) item.jcTable = true;
    if (
      !jcTable &&
      root.localName !== 'body' &&
      (name === 'div' || name === 'section') &&
      node.querySelector(':scope > table, :scope > [role="table"]')
    ) {
      item.jcTableWrap = true;
    }
    if (isHTMLElement(node)) {
      const jcPaper = node.dataset['jcPaper'];
      if (jcPaper) item.jcPaper = jcPaper;
      const jcText = plainLabel ? 'ink' : node.dataset['jcText'];
      if (jcText) item.jcText = jcText;
    }
    if (node.hasAttribute('data-jc-border')) item.jcBorder = true;
    if (node.hasAttribute('data-jc-control-default')) item.jcDefaultControl = true;
    if (ids.standardProse?.(node)) item.standardProse = true;
    if (carousel) {
      // The visible cards and their provider counterparts can differ in width.
      const range = node.scrollWidth - node.clientWidth;
      item.carouselProgress = range > 0 ? Math.max(-1, Math.min(1, node.scrollLeft / range)) : 0;
    }
    if (tag === 'button' && ids.sourceChip?.(node)) item.sourceChip = true;
    if (node.childNodes.length === 1 && isTextNode(node.firstChild)) {
      const text = node.firstChild.data.trim();
      const named =
        /^["']?(?:Material (?:Icons|Symbols)|Google Symbols)\b/i.test(css.fontFamily) &&
        /^[a-z0-9_]{2,64}$/.test(text);
      const glyph = glyphImage(node, css, text, 'text', named);
      if (glyph) item.glyph = glyph;
      if (named) {
        // An em space reserves the source glyph's cell without laying out
        // its name over the neighboring label in the shell's font.
        const replacement = glyph ? '\u2003' : iconDirections.get(text);
        if (replacement) item.children = [replacement];
        if (glyph && !attrs['aria-label'] && attrs['aria-hidden'] !== 'true') {
          attrs['aria-label'] = text.replaceAll('_', ' ');
        }
      }
    }
    if (isHTMLOptionElement(node)) item.selected = node.selected;
    if (rasterData) item.raster = rasterData;
    return item;
  }

  const isPending = (): boolean => pending;
  const hasAnyVisual = (): boolean => hasVisual;
  const isPartial = (): boolean => partial;

  try {
    const tree = visit(root, 0);
    if (isPending()) return { pending: true };
    return tree && (controls.size || hasAnyVisual() || (!isPartial() && root.localName === 'body'))
      ? {
          layout: {
            tree,
            styles,
            partial: isPartial(),
            width: root.getBoundingClientRect().width,
            ...(liveFrameHeight ? { liveFrameHeight } : {}),
          },
          controls,
        }
      : null;
  } catch (error: unknown) {
    if (!(error instanceof RangeError)) throw error;
    return null;
  }
}

// Imported frames have their own image budgets. If several together would
// overflow a message, preserve the rest of the guide and its control handles.
export function serializeWidgetLayout(layout: WidgetLayout | null | undefined): string | null {
  if (!layout) return null;
  const limit = 1600000;
  const serial = JSON.stringify(layout);
  if (serial.length <= limit) return serial;
  const images: { readonly node: WidgetTreeElement; readonly size: number }[] = [];
  function findImages(item: WidgetTreeNode): void {
    if (typeof item === 'string') return;
    if (item.tag === 'img' && typeof item.raster === 'string') {
      images.push({ node: item, size: item.raster.length });
    }
    item.children.forEach(findImages);
  }
  findImages(layout.tree);
  let size = serial.length;
  const omit = new Set<WidgetTreeElement>();
  for (const img of images.sort((a, b) => b.size - a.size)) {
    omit.add(img.node);
    size -= img.size;
    if (size <= limit) break;
  }
  if (size > limit || !omit.size) return null;
  function prune(item: WidgetTreeNode): WidgetTreeNode {
    if (typeof item === 'string') return item;
    if (omit.has(item)) return item.attrs['alt'] ?? '';
    return { ...item, children: item.children.map(prune) };
  }
  const smaller = JSON.stringify({ ...layout, partial: true, tree: prune(layout.tree) });
  return smaller.length <= limit ? smaller : null;
}

// A style-only transition can finish after the last mutation and resize.
// Take one more snapshot through the usual throttled scheduler.
export function watchWidgetLayout(
  schedule: () => void,
  ignore?: (records: MutationRecord[]) => boolean,
): {
  observe: (root: Element | ShadowRoot) => void;
  watchMap: (node: HTMLCanvasElement) => HTMLVideoElement | undefined;
  disconnect: () => void;
} {
  const events = new AbortController();
  const watched = new WeakSet<Element | ShadowRoot>();
  const maps = new WeakMap<
    HTMLCanvasElement,
    { width: number; height: number; video: HTMLVideoElement; stop: () => void }
  >();
  const mutations = new MutationObserver(records => {
    if (!ignore?.(records)) schedule();
  });
  return {
    // Tile paints don't resize the canvas or mutate the DOM. Read just the
    // map's own frames while tiles load, before WebGL discards the pixels.
    watchMap(node: HTMLCanvasElement): HTMLVideoElement | undefined {
      const existing = maps.get(node);
      const { width, height } = node;
      if (existing?.width === width && existing.height === height) {
        const { video } = existing;
        return video.srcObject && video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA
          ? video
          : undefined;
      }
      // A resize clears the drawing buffer. Allow one new capture at the
      // new size even if the previous one has already timed out.
      existing?.stop();
      const video = node.ownerDocument.createElement('video');
      let stream: MediaStream;
      try {
        stream = node.captureStream(4);
      } catch {
        return;
      }
      video.muted = true;
      video.srcObject = stream;
      const timeout = setTimeout(stop, 8000);
      function stop(): void {
        clearTimeout(timeout);
        events.signal.removeEventListener('abort', stop);
        for (const track of stream.getTracks()) track.stop();
        video.srcObject = null;
      }
      function painted(): void {
        if (!video.srcObject || !node.isConnected) {
          stop();
          return;
        }
        schedule();
        video.requestVideoFrameCallback(painted);
      }
      maps.set(node, { width, height, video, stop });
      events.signal.addEventListener('abort', stop, { once: true });
      video.requestVideoFrameCallback(painted);
      void video.play().catch(stop);
      return;
    },
    observe(root) {
      if (watched.has(root)) return;
      watched.add(root);
      mutations.observe(root, {
        subtree: true,
        attributes: true,
        childList: true,
        characterData: true,
      });
      const options = { capture: true, signal: events.signal };
      root.addEventListener(
        'scrollend',
        event => {
          if (isElement(event.target) && event.target.matches('[data-d-component=carousel]'))
            schedule();
        },
        options,
      );
      for (const type of ['transitionend', 'transitioncancel', 'animationend', 'animationcancel']) {
        root.addEventListener(type, schedule, options);
      }
      root.ownerDocument.fonts.addEventListener('loadingdone', schedule, options);
    },
    disconnect() {
      events.abort();
      mutations.disconnect();
    },
  };
}

export function watchWidgetImages(schedule: () => void): (node: HTMLImageElement) => void {
  const waiting = new WeakSet<HTMLImageElement>();
  return node => {
    if (waiting.has(node)) return;
    waiting.add(node);
    function done(): void {
      node.removeEventListener('load', done);
      node.removeEventListener('error', done);
      waiting.delete(node);
      schedule();
    }
    node.addEventListener('load', done);
    node.addEventListener('error', done);
  };
}

export function containsWidgetControl(root: Element | null, node: Element): boolean {
  let owner: Node | null = node;
  while (owner) {
    if (root?.contains(owner)) return true;
    const rootNode = owner.getRootNode();
    owner = 'host' in rootNode && isElement(rootNode.host) ? rootNode.host : null;
  }
  return false;
}

export function activateWidgetControl(node: Element, value: unknown): void {
  const view = node.ownerDocument.defaultView;
  if (!view) return;
  if (node.matches('[data-d-component=carousel]')) {
    const progress = typeof value === 'string' && value ? Number(value) : NaN;
    if (Math.abs(progress) <= 1) {
      node.scrollTo({
        left: progress * (node.scrollWidth - node.clientWidth),
        behavior: 'instant',
      });
    }
    return;
  }
  if (isHTMLSelectElement(node)) {
    const strVal = typeof value === 'string' ? value : '';
    if (![...node.options].some(option => option.value === strVal && !option.disabled)) return;
    node.value = strVal;
  } else if (isHTMLTextAreaElement(node)) {
    const textValue = typeof value === 'string' ? value : '';
    if (!Reflect.set(view.HTMLTextAreaElement.prototype, 'value', textValue, node)) {
      node.value = textValue;
    }
  } else if (
    isHTMLInputElement(node) &&
    ['range', 'text', 'search', 'number'].includes(node.type)
  ) {
    const textValue = typeof value === 'string' ? value : '';
    if (!Reflect.set(view.HTMLInputElement.prototype, 'value', textValue, node)) {
      node.value = textValue;
    }
  } else {
    if (!tryClickElement(node)) {
      node.dispatchEvent(
        new view.MouseEvent('click', { bubbles: true, cancelable: true, composed: true }),
      );
    }
    return;
  }
  const EventType = view.Event;
  for (const type of ['input', 'change']) {
    node.dispatchEvent(new EventType(type, { bubbles: true }));
  }
}
