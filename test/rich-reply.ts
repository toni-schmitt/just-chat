import assert from 'node:assert/strict';
import { type SmokeContext } from '../src/desktop/test-hooks.ts';
import { CHATGPT_ID } from '../src/shared/ids.ts';
import { evalBool, evalNumber, evalUnknown, evalVoid } from './eval-helpers.ts';
import { type UntilFn } from './inline-result.ts';
import { holdNavigations, navigationHeld, releaseNavigations } from './navigation-gate.ts';

// Written for this test using the component structure of a fresh museum search.
// The image is served by the smoke protocol without cross-origin canvas access.
const reply = `<div data-message-author-role="user">Plan a day out.</div>
<div data-message-author-role="assistant"><div class="markdown" style="overflow-wrap:anywhere">
  <div>
  <div data-d-component="carousel" role="list" style="display:flex;width:220px;overflow-x:auto">
    <div data-d-component="carousel-item" role="listitem" style="flex:none">
      <div data-d-image-frame data-d-component="box" style="width:200px;height:150px;position:relative">
        <div data-d-component="image"><img alt="" width="200" height="150"></div>
        <div style="position:absolute;inset:0">
          <button id="photo" data-d-component="pressable" aria-label="Open exhibit" style="background:transparent;border:0;width:100%;height:100%"></button>
        </div>
      </div>
    </div>
    <div data-d-component="carousel-item" role="listitem" style="flex:none;width:200px">Atrium</div>
    <div data-d-component="carousel-item" role="listitem" style="flex:none;width:200px">Studio</div>
    <div data-d-component="carousel-item" role="listitem" style="flex:none;width:200px">Greenhouse</div>
  </div>
  <button id="next" aria-label="Next carousel items">›</button>
  <button id="prev" aria-label="Previous carousel items">‹</button>
  </div>
  <div data-d-component="row" style="display:flex">
    <div data-d-image-frame style="position:relative;width:88px;height:88px">
      <img id="thumbnail" width="88" height="88" alt="">
      <button data-d-component="pressable" aria-label="Open gallery" style="position:absolute;inset:0;background:transparent"></button>
    </div>
    <p>Glass gallery</p>
  </div>
  <h3><span data-d-component="pressable" data-d-inline role="button" tabindex="0" id="place"><span>Glass Gallery</span></span></h3>
  <div data-d-component="card">
    <div data-d-component="row" style="display:flex;justify-content:space-between">
      <p data-d-component="text" style="font-size:12px;margin:0"><span>Observatory</span></p>
      <p data-d-component="text" style="font-size:12px;margin:0"><span>45 min</span></p>
    </div>
    <div style="background:teal;height:8px;width:75%"></div>
  </div>
  <div data-d-component="table"><div data-d-table-viewport>
    <table style="width:100%"><tbody><tr>
      <td data-d-component="table-cell"><p style="margin:0">Workshop</p></td>
      <td data-d-component="table-cell"><p style="margin:0">Robotics</p></td>
    </tr></tbody></table>
  </div></div>
  <button id="more" aria-expanded="false">More times</button>
  <span data-d-component="popover-trigger" aria-haspopup="dialog" role="button" id="source">Museum</span>
  <span data-d-component="pressable" data-d-inline role="button" id="inactive">Closed gallery</span>
  <span data-d-component="pressable" data-d-inline role="button" tabindex="0" id="moved">Annex</span>
  <div style="height:920px"></div>
  <div data-testid="chatgpt-map-canvas">
    <canvas id="map" width="320" height="160" aria-label="Map"></canvas>
    <button id="pin" aria-label="Observatory" aria-haspopup="dialog">1</button>
  </div>
  <button id="expand-map" aria-label="Expand map"><svg width="16" height="16"></svg></button>
  <div style="height:860px"></div>
</div></div>`;
const root = "document.querySelector('.inline-result[data-live] .widget-content')?.shadowRoot";

export async function checkRichReply(
  { dispatch, current, shellContents: shell }: SmokeContext,
  until: UntilFn,
): Promise<void> {
  await dispatch('new', { provider: CHATGPT_ID });
  const session = current();
  assert.ok(session);
  const guest = session.contents;
  await until(() => session.verified && session.composerReady, 'temporary chat ready');
  await evalVoid(
    guest,
    `
    document.querySelector('#messages').innerHTML = ${JSON.stringify(reply)};
    document.querySelector('#more').onclick = e => e.currentTarget.ariaExpanded = String(e.currentTarget.ariaExpanded !== 'true');
    document.querySelector('#next').onclick = () => document.querySelector('[data-d-component=carousel]').scrollBy(200, 0);
    document.querySelector('#prev').onclick = () => document.querySelector('[data-d-component=carousel]').scrollBy(-200, 0);
    function openDetails(id) {
      const panel = document.createElement('div');
      panel.setAttribute('role','complementary');
      panel.id = id + '-details';
      panel.style.cssText = 'position:fixed;top:0;right:0';
      panel.innerHTML = '<button aria-label="Close details">×</button>';
      if (id === 'expand-map') hideIndicators();
      panel.querySelector('button').onclick = () => {
        if (id === 'expand-map') window.restoreIndicators();
        panel.remove();
      };
      document.body.append(panel);
    }
    for (const id of ['photo','pin','expand-map','source']) document.getElementById(id).onclick = () => openDetails(id);
    document.querySelector('#more').onkeydown = event => {
      if (event.key === 'Enter') openDetails('wrong');
    };
    // ChatGPT ignores synthetic click and keyboard events on inline places.
    document.querySelector('#place').onkeydown = event => {
      if (event.isTrusted && event.key === 'Enter') openDetails('place');
    };
    void 0;
  `,
  );
  await until(() => evalBool(shell, `Boolean(${root}?.querySelector('#pin'))`), 'the map appears');
  await evalVoid(shell, `${root}.querySelector('#photo').click()`);
  await evalVoid(
    guest,
    `(async () => {
    const img = document.querySelector('#messages img');
    img.src = 'https://images.openai.com/static-rsc-4/fixture-reference.png';
    await img.decode();
  })()`,
  );
  await evalVoid(shell, `${root}.querySelector('#more').click()`);
  await until(
    () => evalBool(shell, `${root}?.querySelector('#more')?.ariaExpanded === 'true'`),
    'ordinary buttons still act inline',
  );
  assert.ok(
    await evalBool(guest, "!document.querySelector('#photo-details')"),
    'an unloaded photo cannot open a hidden viewer',
  );
  assert.deepEqual(
    await evalUnknown(
      shell,
      `(() => {
    const r = ${root};
    const lines = [...r.querySelectorAll('p > span')].map(e => e.getClientRects().length);
    return {
      lines,
      compact: r.querySelector('td').getBoundingClientRect().height <= 40,
      clearPhoto: getComputedStyle(r.querySelector('#photo')).backgroundColor === 'rgba(0, 0, 0, 0)',
      sameFont: getComputedStyle(r.querySelector('#place')).fontSize === getComputedStyle(r.querySelector('h3')).fontSize,
    };
  })()`,
    ),
    { lines: [1, 1], compact: true, clearPhoto: true, sameFont: true },
  );
  await until(
    () =>
      evalBool(
        shell,
        `(() => {
    const img = ${root}?.querySelector('[data-d-image-frame] img');
    return img?.naturalWidth > 0 && img.src.startsWith('data:image/') && img.checkVisibility({opacityProperty:true});
  })()`,
      ),
    'the late photo appears in Unified as local pixels',
  );
  await evalVoid(shell, `${root}.querySelector('#photo').click()`);
  await until(
    () => evalBool(shell, `${root}?.querySelector('dialog:modal img')?.naturalWidth > 0`),
    'the photo opens in the image viewer',
  );
  await evalVoid(shell, `${root}.querySelector('.diagram-close').click()`);
  // Painting tiles doesn't change the DOM or the dimensions of the map.
  const paintMap = () =>
    evalVoid(
      guest,
      `{
      const tiles = document.querySelector('#map').getContext('2d');
      tiles.fillStyle = 'blue';
      tiles.fillRect(0,0,tiles.canvas.width,tiles.canvas.height);
    }`,
    );
  const mapPainted = () =>
    evalBool(
      shell,
      `(() => {
        const map = ${root}?.querySelector('img#map');
        if (!map?.naturalWidth) return false;
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(map, 0, 0);
        return ctx.getImageData(1,1,1,1).data[2] > 220;
      })()`,
    );
  await paintMap();
  await until(mapPainted, 'the map has a background');
  // WebGL can discard its drawing buffer after the map has been displayed.
  await evalVoid(guest, "document.querySelector('#map').getContext('2d').clearRect(0,0,320,160)");
  await evalVoid(shell, `${root}.querySelector('#next').click()`);
  await until(
    () => evalBool(shell, `${root}?.querySelector('[data-d-component=carousel]')?.scrollLeft > 0`),
    'the next card scrolls into view in Unified',
  );
  const gallery = `${root}.querySelector('[data-d-component=carousel]')`;
  assert.ok(
    await evalBool(
      shell,
      `${gallery}.dispatchEvent(new KeyboardEvent('keydown', {key:' ', bubbles:true, cancelable:true}))`,
    ),
    'the carousel leaves Space available for scrolling',
  );
  assert.ok(await mapPainted(), 'a carousel update keeps the map under the pins');
  // Non-overlay scrollbars can give the two carousels different widths.
  // Both should reach the midpoint, allowing for whole-pixel rounding.
  const middle = await evalNumber(shell, `(${gallery}.scrollWidth - ${gallery}.clientWidth) / 2`);
  await evalVoid(shell, `${gallery}.scrollTo(${String(middle)}, 0)`);
  await until(
    () =>
      evalBool(
        guest,
        `(() => {
          const carousel = document.querySelector('[data-d-component=carousel]');
          return Math.abs(carousel.scrollLeft - (carousel.scrollWidth - carousel.clientWidth) / 2) <= 1;
        })()`,
      ),
    "manual scrolling updates the provider's carousel",
  );
  await evalVoid(shell, `${root}.querySelector('#next').click()`);
  await until(
    () => evalBool(shell, `${gallery}.scrollLeft > ${String(middle + 1)}`),
    'Next continues from the manual scroll position',
  );
  await evalVoid(shell, `${root}.querySelector('#prev').click()`);
  await until(
    () => evalBool(shell, `Math.abs(${gallery}.scrollLeft - ${String(middle)}) <= 1`),
    'Previous returns to the manual scroll position',
  );
  assert.ok(
    await evalBool(shell, `Boolean(${root}?.querySelector('#expand-map svg path'))`),
    'the map has an expand icon',
  );
  await evalVoid(
    shell,
    `{
    const draft = document.querySelector('#chat-draft');
    draft.value = 'Next stop';
    draft.dispatchEvent(new Event('input'));
  }`,
  );
  for (const id of ['inactive', 'moved', 'dropped']) {
    const expanded = await evalBool(
      guest,
      "document.querySelector('#more').ariaExpanded === 'true'",
    );
    if (id !== 'inactive') {
      // The key may be redirected to another control or never reach the page.
      const saved = Object.getOwnPropertyDescriptor(guest, 'sendInputEvent');
      const held: Parameters<typeof guest.sendInputEvent>[0][] = [];
      guest.sendInputEvent = event => {
        held.push(event);
      };
      try {
        await evalVoid(shell, `${root}.querySelector('#moved').click()`);
        await until(() => held.some(event => event.type === 'keyUp'), 'activation requested');
        await evalVoid(guest, "document.querySelector('#more').focus()");
      } finally {
        if (saved) Object.defineProperty(guest, 'sendInputEvent', saved);
        else Reflect.deleteProperty(guest, 'sendInputEvent');
      }
      if (id === 'moved') {
        for (const event of held) guest.sendInputEvent(event);
      } else {
        await until(() => !session.activatingKey, 'the dropped key request expires', 15000);
      }
    } else {
      await evalVoid(shell, `${root}.querySelector('#inactive').click()`);
    }
    await evalVoid(shell, `${root}.querySelector('#more').click()`);
    await until(
      () =>
        evalBool(shell, `${root}?.querySelector('#more')?.ariaExpanded === '${String(!expanded)}'`),
      'another control remains available',
    );
    assert.equal(session.panel, 'inline');
    assert.ok(await evalBool(guest, "!document.querySelector('#wrong-details')"));
  }
  holdNavigations();
  try {
    await evalVoid(
      guest,
      `(async () => {
      const thumb = document.querySelector('#thumbnail');
      thumb.src='https://images.openai.com/static-rsc-4/fixture-reference.png?hold';
      await thumb.decode();
    })()`,
    );
    await until(
      navigationHeld,
      'ChatGPT has loaded the thumbnail and Unified is waiting for its copy',
    );
    for (const id of ['place', 'pin', 'expand-map', 'source']) {
      await evalVoid(
        shell,
        `${root}.querySelector('#${id}').scrollIntoView({block:'center',behavior:'instant'})`,
      );
      const position = await evalNumber(shell, "document.querySelector('.chat-scroll').scrollTop");
      await evalVoid(shell, `${root}.querySelector('#${id}').click()`);
      await until(
        async () =>
          (await evalBool(
            shell,
            "document.querySelector('#view-toggle [data-mode=original]')?.ariaPressed === 'true'",
          )) &&
          evalBool(
            guest,
            `document.querySelector('#${id}-details')?.checkVisibility() && !document.querySelector('[data-just-chat-result]')`,
          ),
        `the ${id} opens its details outside the reply`,
      );
      if (id === 'expand-map') {
        await until(() => !session.verified, 'expanded map covers the temporary chat indicator');
      }
      await evalVoid(guest, `document.querySelector('#${id}-details button').click()`);
      if (id === 'place') releaseNavigations();
      if (id === 'expand-map') {
        await until(
          () => session.verified,
          'private mode is verified again after collapsing the map',
        );
        // Collapsing the full map can replace its inline WebGL surface.
        await evalVoid(
          guest,
          `{
          const map = document.querySelector('#map');
          map.replaceWith(map.cloneNode());
        }`,
        );
      }
      await evalVoid(shell, "document.querySelector('#view-toggle [data-mode=unified]').click()");
      await until(
        () =>
          session.panel === 'inline' &&
          evalBool(
            shell,
            `${root}?.querySelector('[data-d-image-frame] img')?.naturalWidth > 0 && document.querySelector('#chat-draft').value === 'Next stop' && document.querySelector('.chat-scroll').scrollTop === ${String(position)}`,
          ),
        `return from ${id} keeps the photo, draft and reading position`,
      );
      await until(
        () => evalBool(shell, `${root}?.querySelector('#thumbnail')?.naturalWidth > 0`),
        'returning after interrupted recovery shows the thumbnail',
      );
      await until(mapPainted, `return from ${id} keeps the map`);
    }
    await evalVoid(guest, "document.querySelector('#pin').ariaLabel = 'Another exhibition'");
    await until(
      () =>
        evalBool(
          shell,
          `${root}?.querySelector('#pin')?.ariaLabel === 'Another exhibition' && !${root}?.querySelector('img#map')`,
        ),
      'a different map cannot inherit the previous background',
    );
  } finally {
    releaseNavigations();
  }
  // Let the first capture expire on the guest clock before resizing the
  // same canvas. New tiles can arrive without another DOM change.
  guest.debugger.attach('1.3');
  try {
    const advance = (budget: number) =>
      guest.debugger.sendCommand('Emulation.setVirtualTimePolicy', { policy: 'advance', budget });
    const now = await evalNumber(guest, 'Date.now()');
    await advance(12000);
    await until(
      async () => (await evalNumber(guest, 'Date.now()')) >= now + 10000,
      'the map is idle',
    );
    await evalVoid(
      guest,
      "document.querySelector('#map').width = 360; document.querySelector('#pin').ariaLabel = 'Studio'",
    );
    await until(async () => {
      await advance(200);
      return evalBool(shell, `${root}?.querySelector('#pin')?.ariaLabel === 'Studio'`);
    }, 'the map has resized');
    await paintMap();
    await until(async () => {
      await advance(200);
      return mapPainted();
    }, 'new tiles appear after resizing an idle map');
  } finally {
    guest.debugger.detach();
  }
}
