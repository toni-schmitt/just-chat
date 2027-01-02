import {
  getElementInnerText,
  isElement,
  isHTMLElement,
  isHTMLIFrameElement,
  isHTMLInputElement,
  isHTMLLabelElement,
} from './dom-guards.ts';

interface SampledColor {
  readonly opaque: boolean;
  readonly neutral: boolean;
  readonly neutralFill: boolean;
  readonly plainLabel: boolean;
  readonly light: number;
}

interface ChoiceIntent {
  readonly group: Element;
  readonly destination: Element;
  readonly peers: Map<Element, Set<string>>;
  readonly time: number;
}

const buttonsSelector =
  'button,[role=button],[role=tab],[role=radio],[role=switch],[role=checkbox],[role=menuitemradio],[role=menuitemcheckbox],[aria-pressed],input:is([type=button],[type=submit],[type=reset])';

const stateAttrs: readonly string[] = [
  'aria-selected',
  'aria-pressed',
  'aria-checked',
  'data-selected',
  'data-active',
  'data-pressed',
  'data-checked',
];

// A generated choice can live directly in the answer or in a preview.
export function isWidgetArtwork(root: Element, el: Element): boolean {
  return root.localName === 'body' || Boolean(el.closest('button[data-d-component][data-variant]'));
}

const buttonSelector = 'button,[role=button]';
const widgetButton = `:is(${buttonSelector}):not([role=switch],[data-state],[aria-current],${stateAttrs.map(name => `[${name}]`).join(',')})`;

function isButtonFill(style: CSSStyleDeclaration): boolean {
  return style.content === '""' && style.position === 'absolute' && style.inset === '0px';
}

function createColorSampler(root: Element): (value: string) => SampledColor | null {
  const colors = new Map<string, SampledColor | null>();
  let sampler: CanvasRenderingContext2D | null = null;
  function color(value: string): SampledColor | null {
    if (!value) return null;
    const cached = colors.get(value);
    if (cached !== undefined) return cached;
    // Chromium can serialize a computed color as oklch(), color(srgb …)
    // or color-mix() as well as rgb(). Sample each distinct value only once.
    const match = /^rgba?\(([^)]+)\)$/.exec(value)?.[1];
    let channels: readonly number[] | Uint8ClampedArray;
    if (match) {
      channels = match.split(',').map(Number);
    } else {
      if (!sampler) {
        const pixel = root.ownerDocument.createElement('canvas');
        pixel.width = 1;
        pixel.height = 1;
        sampler = pixel.getContext('2d', { willReadFrequently: true });
        if (!sampler) return null;
      }
      sampler.clearRect(0, 0, 1, 1);
      sampler.fillStyle = value;
      sampler.fillRect(0, 0, 1, 1);
      channels = sampler.getImageData(0, 0, 1, 1).data;
    }
    const r = channels[0] ?? 0;
    const g = channels[1] ?? 0;
    const b = channels[2] ?? 0;
    const alpha = channels[3];
    const peak = Math.max(r, g, b);
    const spread = peak - Math.min(r, g, b);
    const result: SampledColor | null =
      alpha === 0
        ? null
        : {
            opaque: alpha === undefined || alpha === (match ? 1 : 255),
            neutral: spread < 24,
            // Dark chart colors can have a small channel spread while
            // still being saturated. Keep their labels and fill together.
            neutralFill: spread < 24 && (spread < 12 || spread <= peak / 4),
            // Transparent controls often use slate grays such as #334155.
            plainLabel: spread < 48,
            light: r * 0.213 + g * 0.715 + b * 0.072,
          };
    if (colors.size >= 512) colors.clear();
    colors.set(value, result);
    return result;
  }
  return color;
}

// A button's fill and label can finish transitioning after the last mutation.
// Choose ink from each snapshot without overriding the provider's transition.
// Visit parents first so a badge or colored panel protects its own descendants.
export function createWidgetLabelReader(
  root: Element,
): (el: Element, style: CSSStyleDeclaration) => boolean {
  const color = createColorSampler(root);
  const painted = new WeakSet<Element>();
  const ink = root.ownerDocument.defaultView?.getComputedStyle(root).color;
  return (el, style) => {
    // The preview surface itself is themed, even when its background is blue.
    if (el === root) return false;
    if (el.parentElement && painted.has(el.parentElement)) {
      painted.add(el);
      return false;
    }
    const button = isWidgetArtwork(root, el) && el.closest(widgetButton);
    const bg = color(style.backgroundColor);
    // The dark theme gives neutral panels a blue tint before we read the layout.
    const paper = el.getAttribute('data-jc-paper');
    if (
      (style.backgroundImage && style.backgroundImage !== 'none') ||
      (bg && (button || (!bg.neutral && paper !== 'page' && paper !== 'card')))
    ) {
      painted.add(el);
      return false;
    }
    // A cached reply must follow theme changes after the provider moves on.
    // Its inherited text can be the chat's green ink rather than a neutral gray.
    if (!button) return style.color === ink;
    for (const side of ['::before', '::after']) {
      const layer = el.ownerDocument.defaultView?.getComputedStyle(el, side);
      if (
        layer &&
        layer.content !== 'none' &&
        layer.display !== 'none' &&
        (layer.backgroundImage !== 'none' || color(layer.backgroundColor))
      ) {
        painted.add(el);
        return false;
      }
    }
    return color(style.color)?.plainLabel === true;
  };
}

// Both a running preview and a projected one use the chat's own palette.
// Undo only our changes when the user returns to the provider's page.
export function themeWidgetDocument(
  live: boolean,
  doc = document,
  choiceStyles = new WeakMap<Element, string>(),
): () => void {
  const view = doc.defaultView;
  if (!view) return () => undefined;
  const sheet = new view.CSSStyleSheet();
  sheet.replaceSync(__JC_FRAME_STYLES__);
  sheet.disabled = true;
  doc.adoptedStyleSheets = [...doc.adoptedStyleSheets, sheet];
  const root = doc.documentElement;
  root.dataset['jcFrame'] = live ? 'live' : '';
  // Diagram labels can inherit their ink from a transparent container.
  // Keep the entire illustration together when changing the page palette.
  const artwork = live ? '[aria-hidden=true],[role=img]' : undefined;
  const restore = themeAnswer(doc.body, choiceStyles, artwork, sheet);
  return () => {
    restore();
    root.removeAttribute('data-jc-frame');
    doc.adoptedStyleSheets = doc.adoptedStyleSheets.filter(item => item !== sheet);
  };
}

// Tag neutral UI surfaces in the live answer. Never recolor artwork or the
// foreground of a colored surface. The user stylesheet supplies the shell palette.
export function themeAnswer(
  root: Element,
  choiceStyles: WeakMap<Element, string>,
  omitSelector?: string,
  frameSheet?: CSSStyleSheet,
): () => void {
  const marked = new Set<HTMLElement>();
  const pending = new Set<Element>();
  const frames = new Map<HTMLIFrameElement, () => void>();
  const colored = new WeakSet<Element>();
  const frameWindow = root.ownerDocument.defaultView;
  if (!frameWindow) return () => undefined;
  const live = root.ownerDocument.documentElement.dataset['jcFrame'] === 'live';

  function watchFrame(frame: HTMLIFrameElement): void {
    if (frames.has(frame)) return;
    let restore: (() => void) | null = null;
    const load = (): void => {
      restore?.();
      restore = null;
      const doc = frame.contentDocument;
      const view = doc?.defaultView;
      // An about:blank container may only be hosting the real sandbox.
      // Leave its layout and frame marker to the verified preview.
      if (!doc?.body || !view || doc.URL === 'about:blank') return;
      const untheme = themeWidgetDocument(false, doc, choiceStyles);
      // Let a long embedded document use the transcript's scrollbar. A
      // viewport-dependent widget may still need its own internal controls.
      const originalHeight = frame.style.getPropertyValue('min-height');
      const originalPriority = frame.style.getPropertyPriority('min-height');
      let previousViewport = 0;
      let previousOverflow = 0;
      function fitContent(): void {
        if (!doc) return;
        const viewport = doc.defaultView?.innerHeight ?? 0;
        const scroller = doc.scrollingElement ?? doc.documentElement;
        const overflow = scroller.scrollHeight - viewport;
        if (!viewport || overflow <= 1) return;
        // Growing the frame cannot resolve a layout such as calc(100vh + 20px).
        if (viewport > previousViewport && previousViewport && overflow >= previousOverflow) return;
        previousViewport = viewport;
        previousOverflow = overflow;
        frame.style.setProperty(
          'min-height',
          `${String(Math.min(2000000, frame.offsetHeight + overflow))}px`,
          'important',
        );
      }
      const size = new ResizeObserver(fitContent);
      size.observe(doc.body);
      size.observe(doc.documentElement);
      fitContent();
      restore = () => {
        size.disconnect();
        if (originalHeight) frame.style.setProperty('min-height', originalHeight, originalPriority);
        else frame.style.removeProperty('min-height');
        untheme();
      };
    };
    frame.addEventListener('load', load);
    frames.set(frame, () => {
      frame.removeEventListener('load', load);
      restore?.();
    });
    load();
  }

  const color = createColorSampler(root);
  const scheme = frameSheet && frameWindow.matchMedia('(prefers-color-scheme: dark)');
  let pageInk: SampledColor | null = null;

  function choiceTokens(el: Element): Set<string> {
    const tokens = new Set(el.classList);
    if (isHTMLElement(el)) {
      for (const name of el.style) {
        const val = el.style.getPropertyValue(name);
        if (val) tokens.add(`${name}:${val}`);
      }
    }
    return tokens;
  }

  // Some generated choices only swap a CSS class or inline color. Remember
  // the style that actually moved between peers after activation.
  let intent: ChoiceIntent | null = null;
  function captureChoice(event: Event): void {
    if (event.type === 'keydown' && 'key' in event && typeof event.key === 'string') {
      if (event.key !== 'Enter' && event.key !== ' ') return;
    }
    const target = event.target;
    const button = isElement(target) ? target.closest(buttonsSelector) : null;
    intent = null;
    if (!button || !root.contains(button)) return;
    const group = button.parentElement;
    if (!group) return;
    const peers = [...group.children].filter(el => el.matches(buttonsSelector));
    if (peers.length > 1) {
      intent = {
        group,
        destination: button,
        peers: new Map(peers.map(el => [el, choiceTokens(el)])),
        time: Date.now(),
      };
    }
  }

  function observeChoice(): void {
    if (!intent || Date.now() - intent.time > 1500) {
      intent = null;
      return;
    }
    const { group, peers, destination: destEl } = intent;
    const previous = [...peers.keys()];
    const current = [...group.children].filter(el => el.matches(buttonsSelector));
    if (
      !root.contains(group) ||
      current.length !== previous.length ||
      current.some((el, i) => {
        const prevEl = previous[i];
        if (!prevEl) return true;
        return (
          el !== prevEl &&
          (el.getAttribute('aria-label') ?? el.textContent) !==
            (prevEl.getAttribute('aria-label') ?? prevEl.textContent)
        );
      })
    ) {
      return;
    }
    const now = current.map(choiceTokens);
    // The activated control gains the selected treatment as another loses it.
    // Pointer and keyboard events also identify the destination when the two
    // controls exchange both their selected and unselected treatments.
    const destination = previous.indexOf(destEl);
    const destTokens = now[destination];
    const destPrev = peers.get(destEl);
    if (!destTokens || !destPrev) return;
    for (const token of destTokens) {
      if (destPrev.has(token)) continue;
      if (
        now.some((tokens, i) => {
          const peerEl = previous[i];
          return (
            i !== destination &&
            peerEl !== undefined &&
            Boolean(peers.get(peerEl)?.has(token)) &&
            !tokens.has(token)
          );
        })
      ) {
        choiceStyles.set(group, token);
        for (const el of current) pending.add(el);
        intent = null;
        return;
      }
    }
  }

  function controlState(el: Element): 'disabled' | 'selected' | 'control' | undefined {
    let field: Element = el;
    if (isHTMLLabelElement(el) && el.control?.matches('input:is([type=radio],[type=checkbox])')) {
      field = el.control;
    }
    if (field === el && !el.matches(buttonsSelector)) return undefined;
    // ChatGPT uses transparent hit areas over photos and inline links in
    // prose. Painting these as buttons covers the picture or breaks the line.
    if (el.matches('[data-d-component=pressable],[data-d-component=popover-trigger]'))
      return undefined;
    if (
      field === el &&
      el.matches('button,[role=button]') &&
      !getElementInnerText(el).trim() &&
      el.querySelector('img')
    ) {
      return undefined;
    }
    if (
      field.matches(':disabled,[data-disabled]:not([data-disabled=false])') ||
      field.closest('[aria-disabled=true]')
    ) {
      return 'disabled';
    }
    if (isHTMLInputElement(field) && (field.type === 'radio' || field.type === 'checkbox')) {
      return field.checked ? 'selected' : 'control';
    }
    const attr = stateAttrs.find(name => field.hasAttribute(name));
    if (attr) {
      const value = field.getAttribute(attr);
      return value !== null && ['true', 'on', 'active', 'selected', 'checked', ''].includes(value)
        ? 'selected'
        : 'control';
    }
    const state = field.getAttribute('data-state');
    if (state) {
      return ['active', 'selected', 'on', 'checked'].includes(state) ? 'selected' : 'control';
    }
    // ChatGPT's in-answer choices may expose the selection on the
    // component itself, with the entire fill drawn by a pseudo-element.
    if (field.matches('button[data-d-component][data-variant]')) {
      return field.matches('[data-color=selected],[data-variant=solid]') ? 'selected' : 'control';
    }
    if (
      field.matches('[aria-current]:not([aria-current=false])') ||
      [...field.classList].some(name =>
        /^(?:is-)?(?:active|selected|checked)$|--(?:active|selected|checked)$/.test(name),
      )
    ) {
      return 'selected';
    }
    const token = el.parentElement ? choiceStyles.get(el.parentElement) : undefined;
    return token && choiceTokens(el).has(token) ? 'selected' : 'control';
  }

  // Some guides move a single contrasting fill by changing the class of
  // the whole group. Read it before applying our button colors, including
  // a fill drawn behind the label by a full-size pseudo-element.
  function paintedChoice(peers: Element[], view: Window): Element | undefined {
    if (!pageInk || peers.length < 2) return;
    const filled: Element[] = [];
    const inverted: Element[] = [];
    for (const button of peers) {
      if (
        !button.matches(widgetButton) ||
        !button.textContent.trim() ||
        controlState(button) !== 'control'
      )
        return;
      const style = view.getComputedStyle(button);
      const ink = color(style.color);
      if (!ink?.plainLabel || style.backgroundImage !== 'none') return;
      let fill = color(style.backgroundColor);
      // A selected pill may cover an opaque base shared by every button.
      for (const side of ['::after', '::before']) {
        const layer = view.getComputedStyle(button, side);
        if (
          !isButtonFill(layer) ||
          layer.display === 'none' ||
          layer.visibility !== 'visible' ||
          layer.opacity !== '1'
        )
          continue;
        const overlay = color(layer.backgroundColor);
        if (!overlay?.opaque) continue;
        fill = overlay;
        break;
      }
      if (!fill) continue;
      if (!fill.neutralFill || Math.abs(fill.light - ink.light) < 110) return;
      filled.push(button);
      if (Math.abs(ink.light - pageInk.light) > 110) inverted.push(button);
    }
    if (filled.length === 1) return filled[0];
    if (filled.length === peers.length && inverted.length === 1) return inverted[0];
    return;
  }

  function updateFields(event: Event): void {
    const target = event.target;
    if (!isElement(target) || !target.matches('input:is([type=radio],[type=checkbox])')) return;
    for (const label of root.querySelectorAll('label')) {
      const state = controlState(label);
      if (state && isHTMLElement(label)) {
        label.dataset['jcPaper'] = state;
        marked.add(label);
      }
    }
  }

  root.addEventListener('click', captureChoice, true);
  root.addEventListener('keydown', captureChoice, true);
  root.addEventListener('change', updateFields, true);

  function clean(el: Element): void {
    for (const name of [
      'data-jc-paper',
      'data-jc-text',
      'data-jc-border',
      'data-jc-layers',
      'data-jc-eager',
      'data-jc-control-default',
    ]) {
      el.removeAttribute(name);
    }
  }

  interface PaintToken {
    readonly el: HTMLElement;
    readonly paper: string | false;
    readonly ink: string | false;
    readonly border: boolean;
    readonly layers: string[];
    readonly eager: boolean;
    readonly defaultControl: boolean;
  }

  function paint(nodes: Iterable<Element>): void {
    const groups = new Map<Element, Element[]>();
    for (const el of nodes) {
      if (isHTMLElement(el) && marked.has(el)) clean(el);
      if (pageInk && el.parentElement && el.matches(buttonSelector)) {
        const peers = groups.get(el.parentElement) ?? [];
        peers.push(el);
        groups.set(el.parentElement, peers);
      }
    }
    const tokens: PaintToken[] = [];
    const view = frameWindow;
    if (!view) return;
    const choices = new Map<Element, 'selected' | 'control'>();
    for (const peers of groups.values()) {
      const selected = paintedChoice(peers, view);
      if (selected) {
        for (const peer of peers) choices.set(peer, peer === selected ? 'selected' : 'control');
      }
    }
    for (const el of nodes) {
      if (
        el.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
        el === root ||
        !root.contains(el) ||
        (omitSelector && el.closest(omitSelector))
      ) {
        continue;
      }
      if (isHTMLIFrameElement(el)) {
        // The size observer hands late children back to the verified relay.
        if (!live) watchFrame(el);
        continue;
      }
      if (!isHTMLElement(el)) continue;
      colored.delete(el);
      const style = view.getComputedStyle(el);
      const button = el.closest(widgetButton);
      if (
        isWidgetArtwork(root, el) &&
        ((button &&
          ((!live && root.localName === 'body' && !choices.has(button)) ||
            (!button.textContent.trim() && button.querySelector('img,canvas,svg')))) ||
          (!el.textContent.trim() && !el.matches(buttonsSelector)))
      ) {
        continue;
      }
      const bg = color(style.backgroundColor);
      const fg = color(style.color);
      const control = choices.get(el) ?? controlState(el);
      if (
        !control &&
        ((el.parentElement !== null && colored.has(el.parentElement)) ||
          (bg !== null && !bg.neutralFill) ||
          style.backgroundImage !== 'none')
      ) {
        colored.add(el);
        continue;
      }
      const panel =
        el.matches('pre,code,th,fieldset,details') ||
        style.borderTopStyle !== 'none' ||
        parseFloat(style.borderRadius) > 1;
      // Some segmented controls paint their pill on a pseudo-element.
      const layers: string[] = [];
      if (control) {
        for (const side of ['before', 'after']) {
          const pseudo = view.getComputedStyle(el, `::${side}`);
          if (isButtonFill(pseudo) && color(pseudo.backgroundColor)?.neutral) {
            layers.push(side);
          }
        }
      }
      const defaultControl = Boolean(
        control &&
        el.matches('button,[role=button],[role=tab]') &&
        parseFloat(style.borderRadius) < 2 &&
        !el.closest('th,td,table') &&
        style.position !== 'absolute',
      );
      const paper: string | false =
        control ?? (bg?.neutralFill ? (panel ? 'card' : 'page') : false);
      const ink: string | false = fg?.neutral
        ? fg.light > 80 && fg.light < 190
          ? 'muted'
          : 'ink'
        : false;
      const border =
        style.borderTopStyle !== 'none' && Boolean(color(style.borderTopColor)?.neutral);
      const eager = style.contentVisibility === 'auto';
      if (paper || ink || border || eager || defaultControl) {
        tokens.push({ el, paper, ink, border, layers, eager, defaultControl });
      }
    }
    for (const { el, paper, ink, border, layers, eager, defaultControl } of tokens) {
      if (eager) el.dataset['jcEager'] = '';
      if (paper) el.dataset['jcPaper'] = paper;
      if (ink) el.dataset['jcText'] = ink;
      if (border) el.dataset['jcBorder'] = '';
      if (layers.length) el.dataset['jcLayers'] = layers.join(' ');
      if (defaultControl) el.dataset['jcControlDefault'] = '';
      marked.add(el);
    }
  }

  function refreshTheme(): void {
    if (frameSheet && frameWindow) {
      // The provider may invert both the page and the chosen button in
      // dark mode. Sample its own ink before our palette overrides it.
      frameSheet.disabled = true;
      pageInk = color(frameWindow.getComputedStyle(root).color);
      frameSheet.disabled = false;
    }
    paint(root.querySelectorAll('*'));
  }
  refreshTheme();
  scheme?.addEventListener('change', refreshTheme);
  const changes = new MutationObserver(records => {
    const groups = new Set<Element>();
    for (const record of records) {
      if (!isElement(record.target)) continue;
      if (omitSelector && record.target.closest(omitSelector)) continue;
      if (record.type === 'attributes') pending.add(record.target);
      if (pageInk && record.target.matches(buttonSelector) && record.target.parentElement) {
        groups.add(record.target.parentElement);
      }
      for (const node of record.addedNodes) {
        if (!isElement(node)) continue;
        pending.add(node);
        if (pageInk && node.matches(buttonSelector)) groups.add(record.target);
      }
      for (const node of record.removedNodes) {
        if (isElement(node)) {
          if (pageInk && node.matches(buttonSelector)) groups.add(record.target);
          for (const [frame, restore] of frames) {
            if (!root.contains(frame)) {
              restore();
              frames.delete(frame);
            }
          }
          if (isHTMLElement(node)) marked.delete(node);
          for (const el of node.querySelectorAll(
            '[data-jc-paper],[data-jc-text],[data-jc-border]',
          )) {
            if (isHTMLElement(el)) marked.delete(el);
          }
        }
      }
    }
    observeChoice();
    // A provider can add or restyle one choice in a later task. Compare
    // the whole group with our coloring removed from every peer.
    for (const group of groups) {
      for (const child of group.children) {
        if (child.matches(buttonSelector)) pending.add(child);
      }
    }
    if (!pending.size) return;
    const nodes = new Set<Element>();
    for (const el of pending) {
      nodes.add(el);
      for (const child of el.querySelectorAll('*')) nodes.add(child);
      if (isHTMLInputElement(el) && (el.type === 'radio' || el.type === 'checkbox') && el.labels) {
        for (const label of el.labels) nodes.add(label);
      }
    }
    pending.clear();
    paint(nodes);
  });
  changes.observe(root, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      'class',
      'style',
      'disabled',
      'aria-disabled',
      'data-disabled',
      'aria-current',
      'checked',
      'open',
      'src',
      'value',
      'data-state',
      'data-variant',
      'data-color',
      ...stateAttrs,
    ],
  });
  return () => {
    changes.disconnect();
    scheme?.removeEventListener('change', refreshTheme);
    root.removeEventListener('click', captureChoice, true);
    root.removeEventListener('keydown', captureChoice, true);
    root.removeEventListener('change', updateFields, true);
    for (const restore of frames.values()) restore();
    for (const el of marked) clean(el);
  };
}
