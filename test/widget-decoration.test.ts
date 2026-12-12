import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { collectWidget, createWidgetIdRegistry } from '../src/preload/widget-layout.ts';
import {
  MAX_WIDGET_NODES,
  parseFrameLayout,
  widgetStyles,
} from '../src/shared/widget-constants.ts';

function frame(html: string): HTMLElement {
  const { document, window } = parseHTML(`<html><body>${html}</body></html>`);
  Object.defineProperty(window, 'getComputedStyle', {
    configurable: true,
    value(node: Element, pseudo: string | undefined) {
      const side = pseudo?.slice(2);
      return {
        display: 'block',
        fontSize: '16px',
        visibility: 'visible',
        content: side ? node.getAttribute(side) : 'none',
        maskImage: node.hasAttribute('masked') && side ? 'url("#mask")' : 'none',
        getPropertyValue(key: string) {
          if (side && key === 'pointer-events') return 'none';
          return side && key === 'color' ? 'rgb(1, 2, 3)' : '';
        },
      };
    },
  });
  return document.body;
}

void test('generated icons and boxes share the passive style and control boundaries', () => {
  const body = frame(
    `<button before='"←"' after='""'>Left</button><i before='url("https://example.com/image")'></i><i before='"x"' masked></i><i after='"a long generated label"'></i>`,
  );
  const result = collectWidget(body, createWidgetIdRegistry());
  assert.ok(result && !result.pending);
  assert.equal(result.controls.size, 1);
  const layout = parseFrameLayout(result.layout);
  assert.ok(layout && typeof layout.tree !== 'string');
  const [button, ...others] = layout.tree.children;
  assert.ok(button && typeof button !== 'string');
  assert.equal(result.controls.get(button.control), body.firstElementChild);
  const [icon, label, box] = button.children;
  assert.equal(label, 'Left');
  assert.ok(icon && typeof icon !== 'string' && box && typeof box !== 'string');
  assert.deepEqual(icon.children, ['←']);
  assert.deepEqual(box.children, []);
  for (const part of [icon, box]) {
    assert.equal(part.tag, 'span');
    assert.equal(part.control, 0);
    assert.deepEqual(part.attrs, { 'aria-hidden': 'true' });
    assert.equal(layout.styles[part.style]?.[widgetStyles.indexOf('color')], 'rgb(1, 2, 3)');
    assert.equal(layout.styles[part.style]?.[widgetStyles.indexOf('pointer-events')], 'none');
  }
  for (const item of others) {
    assert.ok(typeof item !== 'string');
    assert.deepEqual(item.children, []);
  }
});

void test('generated boxes and their text count against the widget node limit', () => {
  const body = frame(`<button before='"x"'></button>`.repeat(Math.floor(MAX_WIDGET_NODES / 3)));
  const ids = createWidgetIdRegistry();
  assert.ok(collectWidget(body, ids)?.layout);
  body.append(body.ownerDocument.createElement('i'));
  assert.equal(collectWidget(body, ids), null);
});

void test('icons before and after the same label reuse their own cached pixels', () => {
  const body = frame(`<button before='"\uE001"' after='"\uE002"'>\uE003</button>`);
  const doc = body.ownerDocument;
  let draws = 0;
  Object.defineProperty(doc, 'fonts', { value: { check: () => true } });
  Object.defineProperty(doc, 'createElement', {
    value: () => ({
      getContext: () => ({
        scale: () => undefined,
        measureText: () => ({ actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }),
        fillText: () => {
          draws++;
        },
        getImageData: () => ({ data: [0, 0, 0, 255] }),
      }),
      toDataURL: () => 'data:image/png;base64,QQ==',
    }),
  });
  const ids = createWidgetIdRegistry();
  assert.ok(collectWidget(body, ids)?.layout);
  assert.equal(draws, 3);
  assert.ok(collectWidget(body, ids)?.layout);
  assert.equal(draws, 3);
});
