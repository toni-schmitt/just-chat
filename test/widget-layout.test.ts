import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import {
  collectWidget,
  createWidgetIdRegistry,
  type EmbeddedFrameState,
} from '../src/preload/widget-layout.ts';
import {
  type WidgetLayout,
  type WidgetTreeElement,
  type WidgetTreeNode,
  widgetStyles,
} from '../src/shared/widget-constants.ts';

// All markup in this file is written for the tests. linkedom has no layout, so
// each element's `style` attribute stands in for the style a browser would
// compute, `specified` for the value its author wrote, and `before` and
// `after` for the content of its generated boxes.
function declarations(text: string | null): Map<string, string> {
  const declared = new Map<string, string>();
  for (const part of (text ?? '').split(';')) {
    const at = part.indexOf(':');
    if (at > 0) declared.set(part.slice(0, at).trim(), part.slice(at + 1).trim());
  }
  return declared;
}

function specifiedValue(text: string): object {
  const size = /^(-?[\d.]+)(px|%)$/.exec(text);
  if (size) {
    return {
      value: Number(size[1]),
      unit: size[2] === '%' ? 'percent' : 'px',
      toString: () => text,
    };
  }
  return text === 'auto' ? { value: 'auto', toString: () => text } : { toString: () => text };
}

function page(html: string): { document: Document; body: HTMLElement } {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  Object.defineProperty(window, 'getComputedStyle', {
    configurable: true,
    value(node: Element, pseudo: string | undefined) {
      const side = pseudo?.slice(2);
      const declared = declarations(side ? null : node.getAttribute('style'));
      const read = (key: string): string => declared.get(key) ?? '';
      return {
        display: read('display') || 'block',
        visibility: 'visible',
        content: side ? (node.getAttribute(side) ?? 'none') : 'none',
        maskImage: 'none',
        cursor: '',
        color: 'rgb(0, 0, 0)',
        fontFamily: read('font-family'),
        fontSize: read('font-size') || '16px',
        fontStyle: 'normal',
        fontWeight: '400',
        gridAutoRows: read('grid-auto-rows') || 'auto',
        getPropertyValue: read,
      };
    },
  });
  for (const node of document.querySelectorAll('[specified]')) {
    const specified = declarations(node.getAttribute('specified'));
    Object.defineProperty(node, 'computedStyleMap', {
      value: () => ({
        get(name: string) {
          const text = specified.get(name);
          return text === undefined ? undefined : specifiedValue(text);
        },
      }),
    });
  }
  return { document, body: document.body };
}

function find(node: WidgetTreeNode, id: string): WidgetTreeElement | undefined {
  if (typeof node === 'string') return undefined;
  if (node.attrs['id'] === id) return node;
  for (const child of node.children) {
    const hit = find(child, id);
    if (hit) return hit;
  }
  return undefined;
}

function byId(layout: WidgetLayout, id: string): WidgetTreeElement {
  const node = find(layout.tree, id);
  assert.ok(node, `the layout keeps #${id}`);
  return node;
}

function styleOf(layout: WidgetLayout, node: WidgetTreeElement, key: string): string | undefined {
  return layout.styles[node.style]?.[widgetStyles.indexOf(key)];
}

function layoutOf(
  root: Element,
  embedded?: (node: HTMLIFrameElement) => EmbeddedFrameState | null,
): WidgetLayout {
  const result = collectWidget(root, createWidgetIdRegistry(), embedded);
  assert.ok(result && !result.pending);
  return result.layout;
}

function frameState(
  node: HTMLIFrameElement,
  extra: Partial<EmbeddedFrameState>,
): EmbeddedFrameState {
  return {
    node,
    url: 'about:srcdoc',
    slot: 'slot',
    live: false,
    handles: new Map(),
    attempts: 0,
    ...extra,
  };
}

void test('the boxes around a live preview give up their fixed size and its neighbours keep theirs', () => {
  const { document } = page(
    `<div id="reply"><p id="above" style="height:20px">Above</p>` +
      `<section id="panel" style="display:flex;position:absolute;width:320px;height:300px">` +
      `<div id="holder" style="height:260px;min-height:260px;max-width:320px"><iframe title="Gesture guide"></iframe></div>` +
      `<p id="beside" style="width:100px;height:24px">Beside</p></section></div>`,
  );
  const reply = document.querySelector('#reply');
  assert.ok(reply);
  const layout = layoutOf(reply, node => frameState(node, { live: true, liveHeight: 450 }));
  assert.equal(layout.liveFrameHeight, 450);

  // The preview stays in the provider page. The chat gets an empty box in its place.
  const holder = byId(layout, 'holder');
  assert.equal(holder.children.length, 1);
  const [place] = holder.children;
  assert.ok(place !== undefined && typeof place !== 'string');
  assert.equal(place.embedded, true);
  assert.deepEqual(place.attrs, { title: 'Gesture guide' });
  assert.deepEqual(place.children, []);
  assert.equal(place.control, 0);

  for (const key of ['height', 'min-height', 'max-width']) {
    assert.equal(styleOf(layout, holder, key), '', `the holder drops its ${key}`);
  }
  const panel = byId(layout, 'panel');
  for (const key of ['height', 'width', 'position']) {
    assert.equal(styleOf(layout, panel, key), '', `the panel drops its ${key}`);
  }
  assert.equal(styleOf(layout, panel, 'display'), 'block');

  assert.equal(styleOf(layout, byId(layout, 'above'), 'height'), '20px');
  const beside = byId(layout, 'beside');
  assert.equal(styleOf(layout, beside, 'height'), '24px');
  assert.equal(styleOf(layout, beside, 'width'), '100px');
});

void test('a placeholder gives up its fixed height only when none of its previews can be shown', () => {
  const { body } = page(
    `<div id="lost" style="height:400px"><iframe title="Sales chart"></iframe></div>` +
      `<div id="mixed" style="height:400px"><iframe title="Map"></iframe><iframe title="Legend"></iframe></div>` +
      `<p id="text" style="height:20px">Text</p>`,
  );
  const map: WidgetLayout = {
    tree: { tag: 'div', attrs: {}, style: 0, control: 0, input: null, children: ['Map of Oslo'] },
    styles: [widgetStyles.map(() => '')],
    partial: false,
    width: 320,
  };
  const layout = layoutOf(body, node =>
    node.title === 'Map' ? frameState(node, { layout: map }) : null,
  );
  assert.equal(layout.partial, true, 'the reply says that part of it stayed in the provider page');

  const lost = byId(layout, 'lost');
  assert.deepEqual(lost.children, ['Sales chart'], 'the title stands in for the missing preview');
  assert.equal(styleOf(layout, lost, 'height'), '');

  const mixed = byId(layout, 'mixed');
  assert.equal(styleOf(layout, mixed, 'height'), '400px');
  const [shown, missing] = mixed.children;
  assert.equal(missing, 'Legend');
  assert.ok(shown !== undefined && typeof shown !== 'string');
  assert.deepEqual(shown.children, ['Map of Oslo']);
  // A copied preview keeps the chat's page colours after its frame stops sending layouts.
  assert.equal(shown.embedded, true);
  assert.equal(shown.jcPaper, 'page');
  assert.equal(shown.jcText, 'ink');

  assert.equal(styleOf(layout, byId(layout, 'text'), 'height'), '20px');
});

void test('text that sets no height of its own can grow, and fixed artwork keeps its size', () => {
  const { body } = page(
    `<div id="caption" style="height:48px" specified="height:auto">A caption that may wrap</div>` +
      `<div id="art" style="height:120px" specified="height:120px">Fixed artwork</div>` +
      `<div id="unknown" style="height:64px">No author value</div>` +
      `<div id="rows" style="display:grid;height:96px;grid-template-rows:48px 48px" specified="height:auto;grid-template-rows:auto 1fr">Rows</div>` +
      `<div id="fixed-rows" style="display:grid;height:96px;grid-template-rows:48px 48px" specified="height:96px;grid-template-rows:auto 1fr">Rows</div>` +
      `<div id="sized-rows" style="display:grid;height:96px;grid-template-rows:48px 48px;grid-auto-rows:48px" specified="height:auto;grid-template-rows:auto 1fr">Rows</div>`,
  );
  const layout = layoutOf(body);
  assert.equal(styleOf(layout, byId(layout, 'caption'), 'height'), 'auto');
  assert.equal(styleOf(layout, byId(layout, 'art'), 'height'), '120px');
  assert.equal(styleOf(layout, byId(layout, 'unknown'), 'height'), '64px');

  // A browser reports even automatic grid rows in pixels. The author's rows let captions grow.
  const rows = byId(layout, 'rows');
  assert.equal(styleOf(layout, rows, 'height'), 'auto');
  assert.equal(styleOf(layout, rows, 'grid-template-rows'), 'auto 1fr');
  const fixedRows = byId(layout, 'fixed-rows');
  assert.equal(styleOf(layout, fixedRows, 'height'), '96px');
  assert.equal(styleOf(layout, fixedRows, 'grid-template-rows'), '48px 48px');
  assert.equal(styleOf(layout, byId(layout, 'sized-rows'), 'grid-template-rows'), '48px 48px');
});

void test('a whole preview keeps percentage widths and automatic margins, and part of a reply keeps its pixels', () => {
  const { document, body } = page(
    `<main id="reply"><div id="half" style="width:320px;margin-left:160px;margin-right:160px" specified="width:50%;margin-left:auto;margin-right:auto">Centered</div>` +
      `<div id="art" style="width:200px;margin-left:8px" specified="width:200px;margin-left:8px">Fixed artwork</div>` +
      `<button>Refresh</button></main>`,
  );
  const preview = layoutOf(body);
  const half = byId(preview, 'half');
  assert.equal(styleOf(preview, half, 'width'), '50%');
  assert.equal(styleOf(preview, half, 'margin-left'), 'auto');
  assert.equal(styleOf(preview, half, 'margin-right'), 'auto');
  const art = byId(preview, 'art');
  assert.equal(styleOf(preview, art, 'width'), '200px');
  assert.equal(styleOf(preview, art, 'margin-left'), '8px');

  const reply = document.querySelector('#reply');
  assert.ok(reply);
  const part = layoutOf(reply);
  assert.equal(styleOf(part, byId(part, 'half'), 'width'), '320px');
  assert.equal(styleOf(part, byId(part, 'half'), 'margin-left'), '160px');
});

void test('an empty generated box is left out where the chat paints the control itself', () => {
  const { body } = page(
    `<button id="painted" data-d-component="Button" data-jc-paper="selected" before='""'>Dusk</button>` +
      `<button id="layered" data-jc-layers="before" before='""' after='""'>Dawn</button>` +
      `<button id="plain" before='""'>Noon</button>` +
      `<button id="icon" data-d-component="Button" data-jc-paper="selected" before='"→"'>Next</button>`,
  );
  const layout = layoutOf(body);
  const shape = (id: string): unknown[] =>
    byId(layout, id).children.map(child => (typeof child === 'string' ? child : child.children));
  assert.deepEqual(shape('painted'), ['Dusk']);
  assert.deepEqual(shape('layered'), ['Dawn', []], 'only the layer the chat paints is left out');
  assert.deepEqual(shape('plain'), [[], 'Noon']);
  assert.deepEqual(shape('icon'), [['→'], 'Next'], 'a generated icon is kept');
});

// The icon font draws a name such as "arrow_back" as one picture.
function iconPage(drawnWidth: number | null): WidgetLayout {
  const { document, body } = page(
    `<span id="back" style="font-family:'Material Symbols Outlined';font-size:20px">arrow_back</span>` +
      `<span id="settings" style="font-family:'Material Symbols Outlined';font-size:20px">settings</span>` +
      `<span id="hidden" aria-hidden="true" style="font-family:'Material Symbols Outlined';font-size:20px">arrow_forward</span>` +
      `<span id="named" aria-label="Go up" style="font-family:'Material Symbols Outlined';font-size:20px">arrow_upward</span>` +
      `<span id="word" style="font-family:Inter;font-size:20px">arrow_back</span><button>Go</button>`,
  );
  Object.defineProperty(document, 'fonts', { value: { check: () => drawnWidth !== null } });
  Object.defineProperty(document, 'createElement', {
    value: () => ({
      getContext: () => ({
        scale: () => undefined,
        measureText: () => ({
          width: drawnWidth,
          actualBoundingBoxAscent: 8,
          actualBoundingBoxDescent: 2,
        }),
        fillText: () => undefined,
        getImageData: () => ({ data: [0, 0, 0, 255] }),
      }),
      toDataURL: () => 'data:image/png;base64,QQ==',
    }),
  });
  return layoutOf(body);
}

void test('a drawn icon replaces its name with a blank cell and a spoken label', () => {
  const layout = iconPage(20);
  const back = byId(layout, 'back');
  assert.ok(back.glyph);
  assert.deepEqual(back.children, ['\u2003']);
  assert.equal(back.attrs['aria-label'], 'arrow back');
  assert.equal(byId(layout, 'settings').attrs['aria-label'], 'settings');
  assert.equal(byId(layout, 'hidden').attrs['aria-label'], undefined, 'a hidden icon stays silent');
  assert.equal(byId(layout, 'named').attrs['aria-label'], 'Go up', 'an existing label is kept');
  const word = byId(layout, 'word');
  assert.equal(word.glyph, undefined);
  assert.deepEqual(word.children, ['arrow_back'], 'the same word in a text font stays text');
});

for (const [name, width] of [
  ['is not loaded', null],
  ['falls back to letters wider than one icon', 120],
] as const) {
  void test(`when the icon font ${name}, a direction shows an arrow and other names stay text`, () => {
    const layout = iconPage(width);
    const back = byId(layout, 'back');
    assert.equal(back.glyph, undefined);
    assert.deepEqual(back.children, ['←']);
    assert.equal(back.attrs['aria-label'], undefined);
    assert.deepEqual(byId(layout, 'settings').children, ['settings']);
  });
}
