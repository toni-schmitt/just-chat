import { sourceURL } from '../shared/answer-format.ts';
import { firstNonEmpty } from '../shared/strings.ts';
import {
  MAX_WIDGET_DEPTH,
  MAX_WIDGET_NODES,
  widgetAttributes,
  widgetHTML,
  widgetStyles,
  widgetSVG,
  type DiagramActionKind,
  type WidgetLayout,
  type WidgetTreeNode,
} from '../shared/widget-constants.ts';
import { setAttribute } from './dom.ts';

const svgNS = 'http://www.w3.org/2000/svg';
const localPaint = /^url\(["']?#[\w:.-]+["']?\)$/;

const jcIcons: Readonly<Record<string, string>> = {
  file: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8Z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  open: '<path d="M7 17 17 7M9 7h8v8"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  check: '<path d="m5 12 4 4L19 6"/>',
  code: '<path d="m8 9-4 3 4 3M16 9l4 3-4 3M13 6l-2 12"/>',
  preview:
    '<path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6Z"/><circle cx="12" cy="12" r="2.7"/>',
  expand: '<path d="M15 4h5v5M9 20H4v-5M20 4l-6 6M4 20l6-6"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-9v.5"/>',
};

const diagramLabels: Readonly<Record<DiagramActionKind, readonly [string, string]>> = {
  copy: ['copy', 'Copy'],
  code: ['code', 'Code'],
  preview: ['preview', 'Preview'],
  expand: ['expand', 'Expand'],
};

const jcIcon = (name: string): string =>
  `<svg class="jc-icon" viewBox="0 0 24 24" aria-hidden="true">${jcIcons[name] ?? ''}</svg>`;

function safeValue(value: string | undefined): value is string {
  return (
    typeof value === 'string' &&
    value.length < 12000 &&
    (!/[\\@;{}]|(?:url|image|image-set|cross-fade|paint|var|attr)\s*\(/i.test(value) ||
      localPaint.test(value))
  );
}

const copyTimers = new WeakMap<HTMLElement, ReturnType<typeof setTimeout>>();

async function copyLocalText(
  button: HTMLElement,
  readText: string | (() => string),
  label: string,
): Promise<void> {
  const value = typeof readText === 'function' ? readText() : readText;
  const span = button.querySelector('span');
  const setLabel = (iconName: string, text: string): void => {
    const first = button.firstElementChild;
    if (first?.classList.contains('jc-icon')) first.outerHTML = jcIcon(iconName);
    if (span) span.textContent = text;
    else button.textContent = text;
  };
  try {
    await navigator.clipboard.writeText(value);
    setLabel('check', 'Copied');
  } catch {
    setLabel('copy', 'Select text');
  }
  clearTimeout(copyTimers.get(button));
  copyTimers.set(
    button,
    setTimeout(() => {
      setLabel('copy', label);
    }, 1400),
  );
}

export interface WidgetPacket {
  layout: WidgetLayout | null;
  originalOnly: boolean;
  readonly version: number;
}

export interface WidgetHostElement extends HTMLDivElement {
  layoutPacket?: WidgetPacket | undefined;
  controlHandles?: Map<Element, number> | undefined;
  widgetAction?: ((event: Event) => void) | undefined;
}

export type WidgetActivateHandler = (
  control: number,
  value: string | undefined,
  element: Element,
) => void | Promise<void>;

const elementWidgetStyles = new WeakMap<Element, string>();
const elementWidgetGlyphs = new WeakMap<Element, string | undefined>();

function isStyledElement(el: Element): el is HTMLElement | SVGElement {
  return el instanceof HTMLElement || el instanceof SVGElement;
}

// Reconcile in place so selecting text, focusing a button and scrolling do
// not lose their position when the provider updates another part of the card.
export function paintWidget(
  host: WidgetHostElement,
  layout: WidgetLayout,
  activate: WidgetActivateHandler,
): void {
  const shadow = host.shadowRoot ?? host.attachShadow({ mode: 'open' });
  if (!shadow.adoptedStyleSheets.length) {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(`:host{display:block;contain:layout paint;isolation:isolate;min-width:0;color:var(--ink);font-family:var(--jc-font)}
      *{box-sizing:border-box}
      [data-embedded-widget]{border-radius:15px!important;margin-block:10px!important;padding-block:12px!important;background-color:var(--field)!important}
      [data-live-frame]{margin-block:24px 16px!important;padding:0!important}
      [data-live-frame]::before{content:"";position:absolute;inset-inline:0;margin-top:-14px;height:calc(var(--live-frame-height) + 28px);border-radius:15px;background:var(--field);pointer-events:none}
      :host>div{background-color:transparent!important;color:var(--ink)!important}
      [data-jc-paper=page]{background-color:var(--field)!important}
      [data-jc-paper=card]{background-color:var(--control-fill)!important}
      [data-jc-text=ink]{color:var(--ink)!important}
      [data-jc-text=muted]{color:var(--quiet)!important}
      [data-jc-border]{border-color:var(--line)!important}
      [data-jc-paper=control]{--jc-fill:var(--field);--jc-label:var(--ink);--jc-outline:var(--line)}
      [data-jc-paper=selected]{--jc-fill:var(--water);--jc-label:var(--on-water);--jc-outline:transparent}
      [data-jc-paper=disabled]{--jc-fill:var(--control-fill);--jc-label:var(--quiet);--jc-outline:var(--line)}
      [data-icon-glyph]{-webkit-text-fill-color:transparent;background-image:var(--jc-glyph)!important;background-position:center;background-repeat:no-repeat;background-size:1em 1em}
      :is([data-jc-paper=control],[data-jc-paper=selected],[data-jc-paper=disabled]) [data-icon-glyph]{mask:var(--jc-glyph) center/1em 1em no-repeat;background:var(--jc-label)!important}
      :is([data-jc-paper=control],[data-jc-paper=selected],[data-jc-paper=disabled]):not(.jc-diagram-btn,.jc-copy-btn){background:var(--jc-fill)!important;color:var(--jc-label)!important;border-color:var(--jc-outline)!important;box-shadow:inset 0 0 0 1px var(--jc-outline)!important}
      :is([data-jc-paper=control],[data-jc-paper=selected],[data-jc-paper=disabled]):not(.jc-diagram-btn,.jc-copy-btn) [data-jc-text]{color:var(--jc-label)!important}
      :is([data-jc-paper=control],[data-jc-paper=selected],[data-jc-paper=disabled]):not([role=switch],.jc-diagram-btn) :is([data-jc-paper=page],[data-jc-paper=card]){background-color:transparent!important}
      [role=switch][data-jc-paper]{border:0!important}
      [role=switch][data-jc-paper=selected]>*{background-color:var(--on-water)!important}
      [role=switch][data-jc-paper=control]>*{background-color:var(--quiet)!important}
      button,[role=tab],[role=button],[role=switch],summary,select,input[type=checkbox],input[type=radio],input[type=range]{cursor:pointer}
      button:disabled,[aria-disabled=true]{cursor:not-allowed;opacity:.55}
      :focus-visible{outline:2px solid var(--focus);outline-offset:2px}
      .jc-icon{width:15px;height:15px;flex:none;display:block;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
      pre{max-inline-size:100%!important;overflow-x:auto!important}
      [data-standard-prose]{font:var(--chat-text-size,15px)/1.65 var(--jc-font)!important;color:var(--ink)!important;background:transparent!important}
      [data-standard-prose] :is(p,ul,ol,blockquote){margin:.55em 0!important}
      [data-standard-prose] :is(p,li,strong,em,b,i,span,a){font-family:inherit!important;font-size:inherit!important;line-height:inherit!important}
      [data-standard-prose] :is(li,th,td,[data-d-component=card],[data-d-component=row],[data-d-component=carousel-item]) p{margin:0!important}
      [data-standard-prose] [data-d-component=pressable][role=button]{font:inherit!important;text-underline-offset:.2em}
      [data-standard-prose] [data-d-component=divider]{height:1px!important;min-height:0!important;padding:0!important;background:var(--line)!important}
      [data-standard-prose] :is(h1,h2,h3,h4,h5,h6){font-family:inherit!important;color:var(--ink)!important;font-weight:600!important;line-height:1.28!important;letter-spacing:-.025em!important;margin:1.05em 0 .42em!important}
      [data-standard-prose] h1{font-size:1.45em!important}[data-standard-prose] h2{font-size:1.24em!important}[data-standard-prose] h3{font-size:1.08em!important}[data-standard-prose] h4{font-size:1em!important}
      [data-standard-prose] blockquote{border-left:3px solid var(--line)!important;padding:2px 0 2px 14px!important;color:var(--quiet)!important;background:transparent!important}
      [data-standard-prose] hr{border:0!important;border-top:1px solid var(--line)!important;margin:16px 0!important;height:0!important}
      [data-standard-prose] a:not(.jc-citation){color:var(--water)!important;font-family:var(--jc-font)!important;font-size:inherit!important;text-decoration:underline;text-decoration-thickness:1px;text-underline-offset:2px}
      [data-standard-prose] a:not(.jc-citation):hover{opacity:.82}
      [data-standard-prose] :not(pre)>code{font-family:ui-monospace,SFMono-Regular,Menlo,monospace!important;font-size:.87em!important;background:var(--control-fill)!important;color:var(--ink)!important;padding:.14em .4em!important;border-radius:5px!important;border:1px solid color-mix(in srgb,var(--line) 60%,transparent)!important}
      [data-standard-prose] kbd{font:11px ui-monospace,SFMono-Regular,Menlo,monospace!important;color:var(--quiet)!important;border:1px solid var(--line)!important;border-radius:4px!important;padding:1px 5px!important;background:var(--field)!important}
      [data-standard-prose] details{border:1px solid var(--line)!important;border-radius:9px!important;padding:8px 12px!important;margin:10px 0!important;background:var(--field)!important}
      [data-standard-prose] summary{font-weight:550!important;color:var(--ink)!important}
      .jc-citation{display:inline-flex!important;align-items:center!important;gap:3px!important;background:var(--tone)!important;color:var(--water)!important;border-radius:6px!important;padding:1px 6px!important;font-size:.82em!important;font-weight:500!important;line-height:1.45!important;text-decoration:none!important;border:0!important}
      .jc-citation:hover{filter:brightness(.94)}
      .reply-links{width:min(420px,90vw);max-height:70vh;padding:18px;border:1px solid var(--line);border-radius:18px;background:var(--field);color:var(--ink);box-shadow:0 12px 40px var(--shadow);font:14px/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
      .reply-links::backdrop{background:var(--backdrop)}
      .reply-links a{display:block;color:var(--water);padding-block:6px}
      .reply-links button{display:block;margin:12px 0 0 auto;padding:6px 12px}
      .reply-links button,.jc-copy-btn,.jc-diagram-btn,.diagram-btn,.diagram-zoom{border:1px solid var(--line);border-radius:999px;background:var(--field);color:var(--ink);box-shadow:var(--tool-shadow);font:500 12px/1.35 var(--jc-font)}
      .jc-copy-btn,.jc-diagram-btn,.diagram-btn,.diagram-zoom{display:inline-flex;align-items:center;justify-content:center;gap:5px;min-height:28px;padding:3px 9px;white-space:nowrap}
      .jc-diagram-btn{background:transparent;border-color:transparent;box-shadow:none}
      :is(.reply-links button,.jc-copy-btn,.jc-diagram-btn,.diagram-btn):enabled:hover{background:var(--tone)}
      [data-jc-diagram-bar] .jc-diagram-btn[data-jc-active]{background:var(--water)!important;color:var(--on-water)!important;border-color:transparent!important;box-shadow:var(--tool-shadow)!important}
      .jc-code{border:1px solid var(--line);border-radius:15px;overflow:hidden;margin:12px 0;background:var(--field)}
      .jc-code-head{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 12px;background:var(--control-fill);border-bottom:1px solid var(--line);font:500 12px/1.4 var(--jc-font);color:var(--quiet)}
      .jc-code-lang{text-transform:lowercase;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .jc-code>pre{margin:0!important;padding:12px 14px!important;overflow-x:auto!important;background:transparent!important;border:0!important;border-radius:0!important;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace!important;color:var(--ink)!important;white-space:pre!important}
      .jc-code>pre>code{background:transparent!important;border:0!important;padding:0!important;font:inherit!important;color:inherit!important}
      [data-jc-table-wrap]{width:100%!important;max-width:100%!important;overflow-x:auto!important;overflow-y:visible!important}
      [data-jc-table]{border-collapse:collapse!important;width:100%!important;table-layout:auto!important;font-size:14px!important;line-height:1.5!important;margin:10px 0!important;background:transparent!important}
      [data-jc-table] :is(thead,tbody,tfoot,tr){width:auto!important;max-width:none!important}
      [data-jc-table] :is(th,td){width:auto!important;max-width:none!important;line-height:1.5!important;text-align:start!important;padding:7px 12px!important;border-bottom:1px solid var(--line)!important;background:transparent!important;white-space:normal!important;overflow-wrap:break-word!important;overflow:visible!important}
      [data-jc-table] th{font-weight:600!important;color:var(--ink)!important}
      [data-jc-table] td{color:var(--ink)!important;vertical-align:top!important}
      [data-jc-table] :is(th,td):first-child{padding-inline-start:0!important}
      [data-jc-table] :is(th,td):last-child{padding-inline-end:0!important}
      [data-jc-table] :is(th,td) code{white-space:normal!important;overflow-wrap:anywhere!important}
      [data-jc-table] tbody tr:hover td{background:color-mix(in srgb,var(--control-fill) 55%,transparent)!important}
      [data-jc-diagram-card]{border:1px solid var(--line)!important;border-radius:11px!important;overflow:hidden!important;background:var(--field)!important;margin:12px 0!important;box-shadow:none!important}
      [data-jc-diagram-bar]{display:flex!important;align-items:center!important;justify-content:space-between!important;gap:6px!important;padding:6px 12px!important;background:var(--control-fill)!important;border:0!important;border-bottom:1px solid var(--line)!important;font:500 12px/1.4 var(--jc-font)!important;color:var(--quiet)!important;margin:0!important;border-radius:0!important;width:100%!important;overflow:visible!important}
      [data-jc-diagram-bar] :is(div,span):not(.jc-diagram-btn *),[data-jc-diagram-bar] :is(div,span)[data-jc-paper]{width:auto!important;max-width:none!important;min-width:0!important;overflow:visible!important;display:inline-flex!important;align-items:center!important;gap:4px!important;background:transparent!important;border:0!important;box-shadow:none!important;padding:0!important}
      [data-jc-diagram-bar] svg:not(.jc-icon){display:none!important}
      [data-jc-diagram-bar] :not(.jc-diagram-btn):not(.jc-diagram-btn *){color:var(--quiet)!important;background:transparent!important}
      [data-jc-diagram-bar] :not(.jc-diagram-btn)+.jc-diagram-btn{margin-inline-start:auto}
      [data-jc-diagram-card]>:not([data-jc-diagram-bar]){padding:14px!important;background:transparent!important}
      [data-jc-diagram-card] pre{margin:0!important;padding:0!important;background:transparent!important;border:0!important;font:13px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace!important;color:var(--ink)!important}
      .answer-file{box-sizing:border-box;display:flex;align-items:center;gap:11px;width:fit-content;min-width:220px;max-width:100%;margin:10px 0;padding:10px 14px;border:1px solid var(--line);border-radius:17px;background:var(--field);color:var(--ink);font:500 14px/1.35 var(--jc-font);text-align:start;box-shadow:var(--tool-shadow);transition:background-color 120ms ease,border-color 120ms ease}
      .answer-file:hover{background:var(--tone)}
      .answer-file.answer-file-link{display:inline;min-width:0;margin:0;padding:0;border:0;background:transparent;box-shadow:none;color:var(--water);font:inherit;text-decoration:underline;text-underline-offset:2px;overflow-wrap:anywhere}
      .answer-file-icon{flex:none;display:grid;place-items:center;width:32px;height:32px;border-radius:50%;background:var(--tone);color:var(--ink)}
      .answer-file-icon .jc-icon{width:17px;height:17px}
      .answer-file-body{display:flex;flex-direction:column;gap:2px;min-width:0;flex:1}
      .answer-file-title{font-weight:550;color:var(--ink);overflow-wrap:anywhere}
      .answer-file-meta{font-size:12px;font-weight:400;color:var(--quiet)}
      .answer-file-open{flex:none;color:var(--quiet)}
      :host([data-opening-file]) .answer-file{opacity:.65;cursor:progress}
      button:not(.answer-file):not(.jc-copy-btn):not(.jc-diagram-btn):not(.diagram-btn):not(:disabled):hover,[role=button]:not([aria-disabled=true]):hover,[role=tab]:not([aria-disabled=true]):hover{filter:brightness(.94)}
      button:not(:disabled):active,[role=button]:not([aria-disabled=true]):active{transform:scale(.985)}
      [data-jc-control]:is(button,[role=button],[role=tab],[role=radio]):not(:disabled,[aria-disabled=true],.jc-diagram-btn):active{filter:brightness(.8)!important}
      [data-jc-default-control][data-jc-paper], [data-embedded-widget] :is(button,[role=button],[role=tab])[data-jc-paper]{border-radius:999px!important;border:1px solid var(--jc-outline,var(--line))!important;box-shadow:var(--tool-shadow)!important;padding:6px 12px!important;font:500 13px/1.35 var(--jc-font)!important}
      [data-jc-table] th :is(button,button[data-jc-paper],button[data-jc-default-control]){background:transparent!important;border:0!important;box-shadow:none!important;padding:2px 4px!important;color:var(--quiet)!important;font:inherit!important;border-radius:5px!important}
      [data-jc-table] th :is(button,button[data-jc-paper],button[data-jc-default-control]):hover{background:var(--tone)!important;color:var(--ink)!important}
      :is(input:is([type=text],[type=search],[type=number]),textarea,select):not([data-jc-paper=disabled]){font:500 13px/1.35 var(--jc-font)!important;color:var(--ink)!important;background:var(--field)!important;border:1px solid var(--line)!important;border-radius:12px!important;padding:6px 10px!important;height:auto!important;min-height:32px!important;max-width:100%}
      select:not([data-jc-paper=disabled]){width:auto!important;min-width:max-content!important;padding-inline-end:26px!important}
      :is(input:is([type=text],[type=search],[type=number]),textarea,select):focus{border-color:var(--water)!important}
      textarea{min-height:64px;resize:vertical}
      input:is([type=checkbox],[type=radio],[type=range]){accent-color:var(--water)!important;background:transparent!important}
      .diagram-view{box-sizing:border-box;inset:var(--diagram-top) 12px 12px;width:auto;height:auto;max-width:none;max-height:none;margin:0;padding:0;color:var(--ink);background:var(--field);border:1px solid var(--line);border-radius:12px;box-shadow:0 20px 60px var(--shadow);overflow:hidden;-webkit-app-region:no-drag}
      .diagram-view[open]{display:flex;flex-direction:column;align-items:stretch}
      .diagram-view::backdrop{background:var(--backdrop)}
      .diagram-head{display:flex;align-items:center;gap:8px;flex:none;padding:8px 14px;background:var(--control-fill);border-bottom:1px solid var(--line);-webkit-app-region:no-drag}
      .diagram-title{font:600 13px/1.3 var(--jc-font);color:var(--ink);margin-inline-end:auto;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .diagram-zoom{gap:2px;padding:2px;background:var(--control-fill);order:1}
      .diagram-btn{min-height:32px;padding:5px 11px;-webkit-app-region:no-drag}
      .diagram-close{order:2}
      .diagram-zoom .diagram-btn{min-height:28px;min-width:30px;padding:3px 8px;border:0;background:transparent;box-shadow:none}
      button[data-jc-image-button]{background:transparent!important;border:0!important;padding:0!important;box-shadow:none!important}
      .diagram-stage{flex:1;min-height:0;overflow:auto;display:grid;place-items:safe center;padding:18px;background:var(--field)}
      .diagram-stage>svg{width:calc(100% * var(--zoom,1))!important;height:calc(100% * var(--zoom,1))!important;min-height:0!important;min-width:0!important;max-width:none!important;max-height:none!important;pointer-events:none}
      .diagram-stage>img{width:calc(100% * var(--zoom,1))!important;max-height:calc(100% * var(--zoom,1))!important;height:auto!important;min-height:0!important;min-width:0!important;max-width:none!important;object-fit:contain!important;border-radius:8px;pointer-events:none}
      @media(prefers-reduced-motion:reduce){*{transition:none!important}button:active,[role=button]:active{transform:none!important}}`);
    shadow.adoptedStyleSheets = [sheet];
  }

  const actions = new Map<Element, number>();
  const links = new Set<HTMLAnchorElement>();
  // Styles are shared among many nodes in one snapshot. Keep their signatures
  // on the local elements so a streamed text change doesn't rewrite every box.
  const styles = layout.styles.map(values => ({ values, signature: JSON.stringify(values) }));
  let paintedNodes = 0;

  function patch(
    parent: ParentNode,
    existing: ChildNode | null | undefined,
    item: WidgetTreeNode,
    depth: number,
  ): ChildNode {
    if (++paintedNodes > MAX_WIDGET_NODES || depth > MAX_WIDGET_DEPTH) {
      throw new Error('Unsupported layout');
    }
    if (typeof item === 'string') {
      if (existing instanceof Text) {
        if (existing.data !== item) existing.data = item;
        return existing;
      }
      const textNode = document.createTextNode(item);
      if (existing) existing.replaceWith(textNode);
      else parent.append(textNode);
      return textNode;
    }
    const { attrs, children, input } = item;
    const file = typeof item.file === 'string' && item.file ? item.file : null;
    const codeBlock =
      item.tag === 'pre' && typeof item.codeBlock === 'string' && item.codeBlock
        ? item.codeBlock
        : null;
    if (codeBlock) {
      let wrap: HTMLDivElement | null =
        existing instanceof HTMLDivElement && existing.classList.contains('jc-code')
          ? existing
          : null;
      if (!wrap) {
        wrap = document.createElement('div');
        wrap.className = 'jc-code';
        const head = document.createElement('div');
        head.className = 'jc-code-head chat-code-head';
        const lang = document.createElement('span');
        lang.className = 'jc-code-lang';
        const copy = document.createElement('button');
        copy.type = 'button';
        copy.className = 'jc-copy-btn';
        copy.innerHTML = `${jcIcon('copy')}<span>Copy code</span>`;
        const currentWrap = wrap;
        copy.onclick = () => {
          void copyLocalText(
            copy,
            () => currentWrap.querySelector('pre')?.textContent ?? '',
            'Copy code',
          );
        };
        head.append(lang, copy);
        const preEl = document.createElement('pre');
        wrap.append(head, preEl);
        if (existing) existing.replaceWith(wrap);
        else parent.append(wrap);
      }
      const langEl = wrap.querySelector('.jc-code-lang');
      if (langEl && langEl.textContent !== codeBlock) langEl.textContent = codeBlock;
      const pre = wrap.querySelector('pre');
      if (pre) {
        for (const key of widgetAttributes) {
          const value = attrs[key];
          if (typeof value === 'string') {
            setAttribute(pre, key, value);
          } else {
            pre.removeAttribute(key);
          }
        }
        children.forEach((child, i) => patch(pre, pre.childNodes[i], child, depth + 1));
        while (pre.childNodes.length > children.length) pre.lastChild?.remove();
      }
      return wrap;
    }

    if (item.embedded && layout.liveFrameHeight) {
      // The matching sandbox is positioned over this space by the shell.
      // Nothing from its document is inserted into the local DOM.
      let marker: HTMLDivElement;
      if (existing instanceof HTMLDivElement && existing.hasAttribute('data-live-frame')) {
        marker = existing;
      } else {
        marker = document.createElement('div');
        marker.setAttribute('data-embedded-widget', '');
        marker.setAttribute('data-live-frame', '');
        marker.style.height = 'var(--live-frame-height)';
        if (existing) existing.replaceWith(marker);
        else parent.append(marker);
      }
      return marker;
    }

    const tag = file ? 'button' : item.tag;
    if (depth > 60 || !(widgetHTML.includes(tag) || widgetSVG.includes(tag) || tag === 'input')) {
      throw new Error('Unsupported layout');
    }
    let el: Element;
    if (
      existing instanceof Element &&
      existing.localName === tag &&
      !existing.hasAttribute('data-live-frame') &&
      existing.hasAttribute('data-jc-source-chip') === (item.sourceChip === true) &&
      !existing.classList.contains('jc-code')
    ) {
      el = existing;
    } else {
      el = widgetSVG.includes(tag)
        ? document.createElementNS(svgNS, tag)
        : document.createElement(tag);
      if (existing) existing.replaceWith(el);
      else parent.append(el);
    }

    el.toggleAttribute('data-standard-prose', item.standardProse === true);
    if (el instanceof HTMLButtonElement && el.type !== 'button') el.type = 'button';
    if (file && el instanceof HTMLButtonElement) {
      const link = attrs['role'] === 'link';
      setAttribute(el, 'class', link ? 'answer-file answer-file-link' : 'answer-file');
      if (attrs['id']) setAttribute(el, 'id', attrs['id']);
      else el.removeAttribute('id');
      const meta = typeof item.fileMeta === 'string' && item.fileMeta ? item.fileMeta : 'HTML';
      if (link) {
        const label = `Preview ${file}`;
        if (el.textContent !== label) el.textContent = label;
      } else if (
        el.dataset['jcFileTitle'] !== file ||
        el.dataset['jcFileMeta'] !== meta ||
        !el.querySelector('.answer-file-title')
      ) {
        el.dataset['jcFileTitle'] = file;
        el.dataset['jcFileMeta'] = meta;
        el.replaceChildren();
        const iconWrap = document.createElement('span');
        iconWrap.className = 'answer-file-icon';
        iconWrap.setAttribute('aria-hidden', 'true');
        iconWrap.innerHTML = jcIcon('file');
        const body = document.createElement('span');
        body.className = 'answer-file-body';
        const titleEl = document.createElement('span');
        titleEl.className = 'answer-file-title';
        titleEl.textContent = file;
        const metaEl = document.createElement('span');
        metaEl.className = 'answer-file-meta';
        metaEl.textContent = meta;
        body.append(titleEl, metaEl);
        const openEl = document.createElement('span');
        openEl.className = 'answer-file-open';
        openEl.setAttribute('aria-hidden', 'true');
        openEl.innerHTML = jcIcon('open');
        el.append(iconWrap, body, openEl);
      }
      el.removeAttribute('style');
      el.removeAttribute('aria-disabled');
      elementWidgetStyles.delete(el);
      el.toggleAttribute(
        'disabled',
        typeof attrs['disabled'] === 'string' || attrs['aria-disabled'] === 'true',
      );
      actions.set(el, item.control);
      return el;
    }

    el.classList.toggle('answer-file', false);
    el.toggleAttribute('data-embedded-widget', item.embedded === true);
    el.toggleAttribute('data-jc-table', item.jcTable === true);
    el.toggleAttribute('data-jc-table-wrap', item.jcTableWrap === true);
    el.toggleAttribute('data-jc-diagram-card', item.diagramCard === true);
    el.toggleAttribute('data-jc-default-control', item.jcDefaultControl === true);
    el.toggleAttribute('data-jc-border', item.jcBorder === true);
    if (
      typeof item.jcPaper === 'string' &&
      ['page', 'card', 'control', 'selected', 'disabled'].includes(item.jcPaper)
    ) {
      setAttribute(el, 'data-jc-paper', item.jcPaper);
    } else {
      el.removeAttribute('data-jc-paper');
    }
    if (typeof item.jcText === 'string' && ['ink', 'muted'].includes(item.jcText)) {
      setAttribute(el, 'data-jc-text', item.jcText);
    } else {
      el.removeAttribute('data-jc-text');
    }
    if (typeof item.diagramBar === 'string')
      setAttribute(el, 'data-jc-diagram-bar', item.diagramBar);
    else el.removeAttribute('data-jc-diagram-bar');
    el.classList.toggle('jc-citation', item.citation === true);

    for (const key of widgetAttributes) {
      const value = attrs[key];
      if (
        typeof value === 'string' &&
        (!['clip-path', 'mask', 'marker-start', 'marker-mid', 'marker-end'].includes(key) ||
          localPaint.test(value))
      ) {
        setAttribute(el, key, value);
      } else {
        el.removeAttribute(key);
      }
    }

    if (item.diagramAction && el instanceof HTMLElement) {
      setAttribute(el, 'class', 'jc-diagram-btn');
      setAttribute(el, 'data-jc-diagram-action', item.diagramAction);
      el.toggleAttribute('data-jc-active', item.diagramPressed === true);
      for (const attr of [
        'style',
        'data-jc-default-control',
        'data-jc-paper',
        'data-jc-text',
        'data-jc-border',
      ]) {
        el.removeAttribute(attr);
      }
      elementWidgetStyles.delete(el);
      const [iconName, textLabel] = diagramLabels[item.diagramAction];
      if (el.dataset['jcDiagramRendered'] !== item.diagramAction) {
        el.dataset['jcDiagramRendered'] = item.diagramAction;
        el.innerHTML =
          jcIcon(iconName) + (item.diagramAction === 'expand' ? '' : `<span>${textLabel}</span>`);
      }
      if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', textLabel);
      if (!el.getAttribute('title')) {
        el.title = firstNonEmpty(el.getAttribute('aria-label'), textLabel);
      }
      if (item.control) {
        actions.set(el, item.control);
        setAttribute(el, 'data-jc-control', String(item.control));
        if (!['button', 'input', 'textarea', 'select', 'summary'].includes(tag)) {
          if (el.tabIndex !== 0) el.tabIndex = 0;
        }
      } else {
        el.removeAttribute('data-jc-control');
      }
      return el;
    }

    el.classList.toggle('jc-diagram-btn', false);
    el.removeAttribute('data-jc-diagram-action');
    el.removeAttribute('data-jc-active');
    const styleEntry = styles[item.style];
    if (!styleEntry) throw new Error('Unsupported layout');
    const { values, signature } = styleEntry;
    if (
      isStyledElement(el) &&
      (elementWidgetStyles.get(el) !== signature || elementWidgetGlyphs.get(el) !== item.glyph)
    ) {
      elementWidgetStyles.set(el, signature);
      elementWidgetGlyphs.set(el, item.glyph);
      for (let i = 0; i < widgetStyles.length; i++) {
        const key = widgetStyles[i];
        if (!key) continue;
        const rawVal = values[i];
        let value = safeValue(rawVal) ? rawVal : '';
        if (key === 'position' && value === 'fixed') value = 'absolute';
        if (el.style.getPropertyValue(key) !== value) el.style.setProperty(key, value);
      }
      // Use the glyph as a mask inside themed controls. An earlier reply
      // can switch palettes without receiving another provider layout.
      const glyph =
        typeof item.glyph === 'string' &&
        /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(item.glyph)
          ? item.glyph
          : '';
      if (glyph) el.style.setProperty('--jc-glyph', `url("${glyph}")`);
      else if (el.hasAttribute('data-icon-glyph')) el.style.removeProperty('--jc-glyph');
      el.toggleAttribute('data-icon-glyph', Boolean(glyph));
    }
    if (tag === 'use' && typeof item.href === 'string' && /^#[\w:.-]+$/.test(item.href)) {
      setAttribute(el, 'href', item.href);
    }
    if (el instanceof HTMLAnchorElement) {
      if (item.href) links.add(el);
      const url = !item.file ? sourceURL(item.href) : undefined;
      if (url) {
        setAttribute(el, 'href', url);
        el.onclick = event => {
          event.preventDefault();
          void window.justChat.invoke('source', { url }).catch(() => undefined);
        };
      } else {
        el.removeAttribute('href');
        el.onclick = null;
      }
    }
    if (el instanceof HTMLImageElement) {
      if (
        typeof item.raster !== 'string' ||
        !/^data:image\/(?:png|webp);base64,[A-Za-z0-9+/=]+$/.test(item.raster)
      ) {
        throw new Error('Unsupported image');
      }
      if (el.getAttribute('src') !== item.raster) el.src = item.raster;
    }
    if (
      el instanceof HTMLOptionElement &&
      typeof item.selected === 'boolean' &&
      el.selected !== item.selected
    ) {
      el.selected = item.selected;
    }
    if (el instanceof HTMLTextAreaElement) {
      const nextVal = input?.value ?? '';
      if (el.value !== nextVal && shadow.activeElement !== el) el.value = nextVal;
    }
    if (el instanceof HTMLInputElement) {
      if (
        !input ||
        input.type === 'textarea' ||
        !('checked' in input) ||
        !['checkbox', 'radio', 'range', 'text', 'search', 'number', 'button'].includes(input.type)
      ) {
        throw new Error('Unsupported input');
      }
      setAttribute(el, 'type', input.type);
      if (el.min !== input.min) el.min = input.min;
      if (el.max !== input.max) el.max = input.max;
      if (el.step !== input.step) el.step = input.step;
      if (el.value !== input.value && shadow.activeElement !== el) el.value = input.value;
      if (el.checked !== input.checked) el.checked = input.checked;
    }
    if (item.control) {
      actions.set(el, item.control);
      setAttribute(el, 'data-jc-control', String(item.control));
      if (
        (el instanceof HTMLElement || el instanceof SVGElement) &&
        !['button', 'input', 'textarea', 'select', 'summary'].includes(tag)
      ) {
        if (el.tabIndex !== 0) el.tabIndex = 0;
      }
    } else {
      el.removeAttribute('data-jc-control');
    }
    children.forEach((child, i) => patch(el, el.childNodes[i], child, depth + 1));
    while (el.childNodes.length > children.length) el.lastChild?.remove();
    // Keep the provider's arrows and lazy loading in sync with a trackpad
    // scroll, even when the two carousels have different viewport widths.
    const progress = item.carouselProgress;
    if (el instanceof HTMLElement && progress !== undefined) {
      if (el.dataset['jcScroll'] !== String(progress)) {
        el.scrollLeft = progress * (el.scrollWidth - el.clientWidth);
        el.dataset['jcScroll'] = String(progress);
      }
      el.onscrollend = () => {
        const range = el.scrollWidth - el.clientWidth;
        if (item.control && range > 0 && Math.abs(el.scrollLeft - progress * range) > 1) {
          void activate(item.control, String(el.scrollLeft / range), el);
        }
      };
    } else if (el instanceof HTMLElement && el.hasAttribute('data-jc-scroll')) {
      el.onscrollend = null;
      delete el.dataset['jcScroll'];
    }
    // ChatGPT's map controls refer to an SVG sprite outside the reply.
    if (tag === 'button' && el.querySelector('svg:empty')) {
      if (el.ariaLabel === 'Expand map') el.innerHTML = jcIcon('expand');
      if (el.ariaLabel === 'Map attribution') el.innerHTML = jcIcon('info');
    }
    const imageButton =
      tag === 'button' && !el.textContent.trim() && Boolean(el.querySelector('img'));
    el.toggleAttribute('data-jc-image-button', imageButton);
    if (imageButton && !el.getAttribute('aria-label')) {
      el.setAttribute('aria-label', 'Open image');
    }
    if (
      el instanceof HTMLButtonElement &&
      item.sourceChip &&
      !el.closest('[data-embedded-widget]')
    ) {
      el.setAttribute('data-jc-source-chip', '');
      el.title = 'Show links in this reply';
      el.setAttribute('aria-label', [el.textContent.trim(), el.title].filter(Boolean).join('. '));
      el.setAttribute('aria-haspopup', 'dialog');
      el.removeAttribute('aria-expanded');
    }
    return el;
  }

  patch(shadow, shadow.firstChild, layout.tree, 0);

  // Gemini's chip has no URL. Let the reader choose from this reply's links
  // without guessing which destination belongs to the chip.
  function showReplyLinks(): void {
    if (shadow.querySelector('.reply-links[open]')) return;
    const dialog = document.createElement('dialog');
    dialog.className = 'reply-links';
    const title = document.createElement('strong');
    title.textContent = 'Links in this reply';
    dialog.setAttribute('aria-label', title.textContent);
    dialog.append(title);
    const dismiss = () => {
      dialog.close();
    };
    const seen = new Set<string>();
    for (const anchor of links) {
      if (anchor.closest('[data-embedded-widget]')) continue;
      const url = sourceURL(anchor.getAttribute('href'));
      if (!url || seen.has(url)) continue;
      seen.add(url);
      const link = document.createElement('a');
      link.href = url;
      link.textContent = [anchor.textContent.trim(), new URL(url).hostname]
        .filter(Boolean)
        .join(' · ');
      link.onclick = anchor.onclick;
      link.addEventListener('click', dismiss);
      dialog.append(link);
    }
    if (!seen.size) {
      const empty = document.createElement('p');
      empty.textContent = 'No links are available here. Check the reply in Original view.';
      dialog.append(empty);
      dialog.ariaDescribedByElements = [empty];
    }
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.onclick = dismiss;
    dialog.append(close);
    dialog.onclose = () => {
      dialog.remove();
    };
    shadow.append(dialog);
    dialog.showModal();
  }

  function openDiagramModal(el: HTMLElement, diagram: Element): void {
    const dialog = document.createElement('dialog');
    dialog.className = 'diagram-view';
    const head = document.createElement('div');
    head.className = 'diagram-head';
    const title = document.createElement('span');
    title.className = 'diagram-title';
    const isImage = diagram.localName === 'img';
    const barTitle = el
      .closest('[data-jc-diagram-card]')
      ?.querySelector('[data-jc-diagram-bar]')
      ?.getAttribute('data-jc-diagram-bar');
    const rawAlt = isImage
      ? (diagram.getAttribute('alt') ?? '').replace(/^[\s,·•-]+|[\s,·•-]+$/g, '')
      : '';
    const imageTitle = rawAlt && !/^ai generated$/i.test(rawAlt) ? rawAlt : 'Image';
    title.textContent = isImage
      ? imageTitle
      : firstNonEmpty(barTitle, el.getAttribute('aria-label'), el.title, 'Diagram');
    // Keep Back as the first button in DOM order so keyboard and test focus land on closing cleanly.
    const back = document.createElement('button');
    back.type = 'button';
    back.className = 'diagram-btn diagram-close';
    back.textContent = document.querySelector('#close-panel')?.textContent ?? 'Return to chat';
    back.onclick = () => {
      dialog.close();
    };
    const zoomGroup = document.createElement('div');
    zoomGroup.className = 'diagram-zoom';
    zoomGroup.setAttribute('role', 'group');
    zoomGroup.setAttribute('aria-label', 'Zoom');
    let zoom = 1;
    const stage = document.createElement('div');
    stage.className = 'diagram-stage';
    const zoomOut = document.createElement('button');
    zoomOut.type = 'button';
    zoomOut.className = 'diagram-btn';
    zoomOut.textContent = '−';
    zoomOut.setAttribute('aria-label', 'Zoom out');
    const zoomReset = document.createElement('button');
    zoomReset.type = 'button';
    zoomReset.className = 'diagram-btn';
    zoomReset.textContent = '100%';
    zoomReset.setAttribute('aria-label', 'Reset zoom');
    const zoomIn = document.createElement('button');
    zoomIn.type = 'button';
    zoomIn.className = 'diagram-btn';
    zoomIn.textContent = '+';
    zoomIn.setAttribute('aria-label', 'Zoom in');
    const applyZoom = (next: number): void => {
      zoom = Math.min(3, Math.max(0.5, Math.round(next * 100) / 100));
      stage.style.setProperty('--zoom', String(zoom));
      zoomReset.textContent = `${String(Math.round(zoom * 100))}%`;
    };
    zoomOut.onclick = () => {
      applyZoom(zoom - 0.25);
    };
    zoomReset.onclick = () => {
      applyZoom(1);
    };
    zoomIn.onclick = () => {
      applyZoom(zoom + 0.25);
    };
    zoomGroup.append(zoomOut, zoomReset, zoomIn);
    head.append(title, back, zoomGroup);
    const media = diagram.cloneNode(true);
    if (isImage && media instanceof Element) media.removeAttribute('style');
    stage.append(media);
    const toolbar = document.querySelector('.shell-bar');
    const toolbarBottom = toolbar ? toolbar.getBoundingClientRect().bottom : 48;
    dialog.style.setProperty('--diagram-top', `${String(Math.ceil(toolbarBottom + 8))}px`);
    dialog.setAttribute('aria-label', title.textContent);
    dialog.append(head, stage);
    dialog.addEventListener(
      'close',
      () => {
        dialog.remove();
        if (el.isConnected) el.focus({ preventScroll: true });
      },
      { once: true },
    );
    shadow.append(dialog);
    dialog.showModal();
  }
  function action(event: Event): void {
    const path = event.composedPath();
    // Links can also have tabindex or sit inside a button. Only the local
    // link handler may open them, even when it rejects the destination.
    if (path.some(node => node instanceof HTMLAnchorElement && links.has(node))) return;
    const chip = path.find(
      node => node instanceof HTMLButtonElement && node.hasAttribute('data-jc-source-chip'),
    );
    if (chip instanceof HTMLButtonElement) {
      if (
        event.type === 'click' &&
        !chip.disabled &&
        chip.getAttribute('aria-disabled') !== 'true'
      ) {
        event.preventDefault();
        showReplyLinks();
      }
      return;
    }
    const largePhoto = (node: Element | undefined): HTMLImageElement | null => {
      if (!node || node.closest('a[href], dialog')) return null;
      const imgs: HTMLImageElement[] =
        node instanceof HTMLImageElement
          ? [node]
          : [...node.querySelectorAll('img')].filter(
              (el): el is HTMLImageElement => el instanceof HTMLImageElement,
            );
      return (
        imgs.find(img => {
          const box = img.getBoundingClientRect();
          return box.width >= 120 && box.height >= 120;
        }) ?? null
      );
    };
    // The carousel handle relays scroll positions only. Its cards handle
    // their own clicks and the browser handles keyboard scrolling.
    const targetNode = path.find(
      (n): n is Element =>
        n instanceof Element && actions.has(n) && !n.matches('[data-d-component=carousel]'),
    );
    if (!targetNode) {
      if (event.type === 'click') {
        const imgNode = path.find((n): n is HTMLImageElement => n instanceof HTMLImageElement);
        const photo = largePhoto(imgNode);
        if (photo) {
          event.preventDefault();
          openDiagramModal(photo, photo);
        }
      }
      return;
    }
    const disabled =
      (targetNode instanceof HTMLButtonElement ||
        targetNode instanceof HTMLInputElement ||
        targetNode instanceof HTMLSelectElement ||
        targetNode instanceof HTMLTextAreaElement) &&
      targetNode.disabled;
    if (disabled || targetNode.getAttribute('aria-disabled') === 'true') return;
    if (targetNode.classList.contains('answer-file') && host.hasAttribute('data-opening-file')) {
      return;
    }
    const editable =
      targetNode instanceof HTMLSelectElement ||
      targetNode instanceof HTMLTextAreaElement ||
      (targetNode instanceof HTMLInputElement &&
        ['range', 'text', 'search', 'number'].includes(targetNode.type));
    if (editable ? event.type !== 'input' : event.type === 'input') return;
    if (
      event instanceof KeyboardEvent &&
      (['button', 'input', 'textarea', 'summary'].includes(targetNode.localName) ||
        !['Enter', ' '].includes(event.key))
    ) {
      return;
    }
    if (event.type !== 'input') event.preventDefault();
    // A search result puts its transparent open button above the image,
    // as a sibling. Use the same local viewer as other image buttons.
    if (
      targetNode instanceof HTMLButtonElement &&
      targetNode.matches('[data-d-component=pressable]')
    ) {
      const frame = targetNode.closest('[data-d-image-frame]');
      if (frame) {
        const photo = frame.querySelector('img');
        if (photo?.naturalWidth) openDiagramModal(targetNode, photo);
        // Never open the provider's hidden viewer while the image loads.
        return;
      }
    }
    if (
      targetNode instanceof HTMLElement &&
      !targetNode.textContent.trim() &&
      !targetNode.querySelector('input,select,textarea')
    ) {
      const photo = largePhoto(targetNode);
      if (photo) {
        openDiagramModal(targetNode, photo);
        return;
      }
    }
    if (targetNode instanceof HTMLElement && targetNode.dataset['jcDiagramAction'] === 'copy') {
      const card = targetNode.closest('[data-jc-diagram-card]');
      const code = card?.querySelector('pre')?.textContent;
      const vector = card?.querySelector('svg[viewBox]')?.outerHTML;
      const copyPayload = firstNonEmpty(code, vector);
      if (copyPayload) {
        void copyLocalText(targetNode, copyPayload, 'Copy');
        return;
      }
    }
    if (
      targetNode instanceof HTMLElement &&
      (targetNode.dataset['jcDiagramAction'] === 'expand' ||
        /^(expand preview|full\s?screen)$/i.test(
          firstNonEmpty(targetNode.getAttribute('aria-label'), targetNode.title),
        ))
    ) {
      for (let parent = targetNode.parentElement; parent; parent = parent.parentElement) {
        const diagram = [...parent.querySelectorAll('svg[viewBox]')].find(
          svgEl => svgEl.getBoundingClientRect().width >= 80,
        );
        if (diagram) {
          openDiagramModal(targetNode, diagram);
          return;
        }
        if (parent === shadow.firstElementChild) break;
      }
    }
    const controlId = actions.get(targetNode);
    if (controlId === undefined) return;
    const value =
      targetNode instanceof HTMLSelectElement ||
      targetNode instanceof HTMLTextAreaElement ||
      targetNode instanceof HTMLInputElement
        ? targetNode.value
        : undefined;
    void activate(controlId, editable ? value : undefined, targetNode);
  }

  for (const type of ['click', 'input', 'keydown']) {
    if (host.widgetAction) shadow.removeEventListener(type, host.widgetAction);
    shadow.addEventListener(type, action);
  }
  host.widgetAction = action;
  host.controlHandles = actions;
}
