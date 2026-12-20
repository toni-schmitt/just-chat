import assert from 'node:assert/strict';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import { createAdapter } from '../src/preload/dom-adapter.ts';
import {
  CHATGPT_ID,
  CLAUDE_ID,
  GEMINI_ID,
  MISTRAL_ID,
  type ProviderId,
} from '../src/shared/ids.ts';
import { refusedChoice, unavailableChoice } from '../src/shared/strings.ts';
import { virtualTime } from './virtual-time.ts';

function picker(
  provider: ProviderId,
  label: string,
  render: (menu: HTMLElement, trigger: HTMLElement) => void,
) {
  const marker =
    provider === MISTRAL_ID
      ? '<a href="/" aria-label="Exit temporary chat">Exit</a>'
      : `<span>${provider === CLAUDE_ID ? 'Incognito' : 'Temporary'} chat</span>`;
  const { document, window } = parseHTML(`<html><body><header>${marker}</header>
    <form><button aria-label="Select model" aria-haspopup="menu" aria-expanded="false">${label}</button></form>
    <div role="menu" hidden></div></body></html>`);
  const trigger = document.querySelector('button');
  const menu = document.querySelector('div');
  assert.ok(trigger && menu);
  function close(): void {
    trigger?.setAttribute('aria-expanded', 'false');
    menu?.setAttribute('hidden', '');
  }
  trigger.onclick = () => {
    if (!menu.hidden) {
      close();
      return;
    }
    trigger.setAttribute('aria-expanded', 'true');
    menu.hidden = false;
    render(menu, trigger);
  };
  class Key extends window.Event {
    readonly key: string;
    constructor(type: string, init?: KeyboardEventInit) {
      super(type, init);
      this.key = init?.key ?? '';
    }
  }
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') close();
  });
  const adapter = createAdapter(provider, document, {
    location: { pathname: provider === MISTRAL_ID ? '/work/temporary-chat' : '/' },
    Event: window.Event,
    KeyboardEvent: Key,
    PointerEvent: window.CustomEvent,
  });
  return { adapter, trigger, document, menu };
}

void test('Claude keeps current and older models after a reply and changes effort per model', async t => {
  virtualTime(t);
  let sent = false;
  const models = ['Opus 5.5', 'Sonnet 5.5', 'Haiku 5.5', 'Fable 5.2'];
  let selected = 'Opus 5.5';
  const levels = ['Low', 'Medium', 'High', 'Extra', 'Max'];
  const efforts = new Map([['Opus 5.5', 'Extra']]);
  const { adapter, document, trigger } = picker(CLAUDE_ID, 'Opus 5.5 Extra', (menu, button) => {
    const effort = efforts.get(selected) ?? 'Medium';
    const model = (name: string) => `<div role="menuitemradio" data-model-id="model">
      <span><span><span>${name}</span></span><span>For everyday tasks</span></span><span><span aria-hidden="true">✓</span></span>
    </div>`;
    menu.innerHTML =
      (sent ? model(selected) : models.map(model).join('')) +
      `<div id="effort" role="menuitem"><span>Effort</span><span>${effort}</span></div>
       <div id="more" role="menuitem">More models</div>`;
    function bindModels(): void {
      for (const row of menu.querySelectorAll('[data-model-id]')) {
        row.addEventListener('click', () => {
          selected = row.querySelector('span span')?.textContent ?? selected;
          button.textContent = selected + ' ' + (efforts.get(selected) ?? 'Medium');
        });
      }
    }
    bindModels();
    menu.querySelector('#more')?.addEventListener('click', () => {
      menu.innerHTML = [...(sent ? models.filter(name => name !== selected) : []), 'Opus 4.6']
        .map(model)
        .join('');
      bindModels();
    });
    menu.querySelector('#effort')?.addEventListener('click', () => {
      menu.innerHTML = levels
        .map(
          name =>
            `<div role="menuitemradio"><span>${name}</span>${name === 'Medium' ? '<span>Recommended</span>' : ''}</div>`,
        )
        .join('');
      for (const row of menu.querySelectorAll('[role="menuitemradio"]')) {
        row.addEventListener('click', () => {
          const value = row.firstElementChild?.textContent ?? '';
          efforts.set(selected, value);
          button.textContent = selected + ' ' + value;
        });
      }
    });
  });
  for (const afterReply of [false, true]) {
    sent = afterReply;
    if (sent)
      document.body.insertAdjacentHTML('beforeend', '<div class="font-claude-message">Reply</div>');
    const choices = await adapter.readControlOptions('model');
    assert.deepEqual(
      choices.map(option => option.label),
      [...models, 'Opus 4.6', ...levels],
    );
    assert.equal(choices[0]?.description, 'For everyday tasks');
    assert.deepEqual(
      choices.filter(option => option.selected).map(option => option.label),
      ['Opus 5.5', 'Extra'],
    );
    assert.deepEqual(
      choices.filter(option => option.kind === 'effort').map(option => option.label),
      levels,
    );
  }
  await adapter.selectControl('model', 'Sonnet 5.5');
  assert.equal(trigger.textContent, 'Sonnet 5.5 Medium');
  await adapter.selectControl('effort', 'High');
  assert.equal(trigger.textContent, 'Sonnet 5.5 High');
  trigger.textContent = 'Opus 5.5 Extra';
  assert.equal(adapter.composerControls()[0]?.label, 'Opus 5.5 Extra');
});

void test('Claude can open More models on hover in a separate popup', async t => {
  virtualTime(t);
  const { adapter, trigger } = picker(CLAUDE_ID, 'Opus 5.5 Extra', (menu, button) => {
    menu.innerHTML =
      '<div role="menuitemradio">Opus 5.5</div><div role="menuitem">More models</div>';
    menu.lastElementChild?.addEventListener('pointermove', () => {
      const popup = menu.ownerDocument.createElement('div');
      popup.setAttribute('role', 'menu');
      popup.innerHTML = '<div role="menuitemradio">Sonnet 5.5</div>';
      popup.firstElementChild?.addEventListener('click', () => {
        button.textContent = 'Sonnet 5.5 Medium';
      });
      popup.addEventListener('keydown', event => {
        if (event.key === 'Escape') popup.remove();
      });
      menu.ownerDocument.body.append(popup);
    });
  });
  assert.deepEqual(
    (await adapter.readControlOptions('model')).map(o => o.label),
    ['Opus 5.5', 'Sonnet 5.5'],
  );
  await adapter.selectControl('model', 'Sonnet 5.5');
  assert.equal(trigger.textContent, 'Sonnet 5.5 Medium');
});

void test('ChatGPT reveals actual models and adjusts Power without pressing reset or probing the slider', async t => {
  virtualTime(t);
  let resets = 0;
  let moves = 0;
  let power = 2;
  let selected = 'GPT-6';
  const names = ['Low', 'Medium', 'High', 'Max'];
  const models = ['Latest', 'GPT-6.2', 'GPT-6', 'GPT-5 Sol', 'Pro'];
  const { adapter, trigger } = picker(CHATGPT_ID, '6 Medium', (menu, button) => {
    const name = () =>
      (selected === 'Latest' ? '' : selected.replace('GPT-', '') + ' ') + (names[power - 1] ?? '');
    menu.innerHTML = `<div data-model-picker-view="simple">
      <div id="simple">
        <div role="menuitem" aria-label="Select model" data-model-picker-view-toggle="true">${name()}</div>
        <button role="menuitem" id="reset">Reset to default</button>
        <div><span role="status">${names[power - 1] ?? ''}, ${String(power)} of 4.</span>
          <div role="menuitem" aria-label="Power" data-reasoning-slider="true"><span role="slider" aria-hidden="true"></span></div>
        </div>
      </div>
      <div id="models" aria-hidden="true" inert>${models
        .map(
          model =>
            `<div role="menuitemradio" ${selected === model ? 'data-model-selected="true"' : ''} ${model === 'Pro' ? 'data-disabled' : ''}><span>${model}</span></div>`,
        )
        .join('')}
      </div></div>`;
    menu.querySelector('#reset')?.addEventListener('click', () => {
      resets++;
      selected = 'Latest';
    });
    menu.querySelector('[data-model-picker-view-toggle]')?.addEventListener('click', () => {
      menu.querySelector('#simple')?.setAttribute('inert', '');
      menu.querySelector('#models')?.removeAttribute('aria-hidden');
      menu.querySelector('#models')?.removeAttribute('inert');
    });
    menu.querySelector('[data-reasoning-slider]')?.addEventListener('keydown', event => {
      if (!('key' in event) || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
      moves++;
      power += event.key === 'ArrowLeft' ? -1 : 1;
      const status = menu.querySelector('[role="status"]');
      assert.ok(status);
      status.textContent = `${names[power - 1] ?? ''}, ${String(power)} of 4.`;
      button.textContent = name();
    });
    for (const row of menu.querySelectorAll('[role="menuitemradio"]')) {
      row.addEventListener('click', () => {
        selected = row.textContent;
        button.textContent = name();
      });
    }
  });
  const effort = trigger.ownerDocument.createElement('button');
  effort.setAttribute('aria-label', 'Thinking effort');
  effort.setAttribute('aria-haspopup', 'menu');
  effort.textContent = 'Instant';
  trigger.after(effort);
  assert.deepEqual(
    (await adapter.readControlOptions('model')).map(item => item.label),
    models,
    'Power levels cannot be selected through a separate effort control',
  );
  effort.remove();
  const choices = await adapter.readControlOptions('model');
  assert.deepEqual(
    choices.map(item => item.label),
    [...models, 'Level 1 of 4', 'Level 2 of 4', 'Level 3 of 4', 'Level 4 of 4'],
  );
  assert.deepEqual(
    choices.filter(item => item.selected).map(item => item.label),
    ['GPT-6', 'Level 2 of 4'],
  );
  assert.equal(
    choices.find(item => item.kind === 'effort' && item.selected)?.description,
    'Medium',
  );
  assert.equal(moves, 0);
  for (const label of ['Power', 'Reset to default', '6 Medium', 'Pro']) {
    await assert.rejects(adapter.selectControl('model', label), {
      message: unavailableChoice(label),
    });
  }
  await adapter.selectControl('effort', 'Level 4 of 4');
  assert.equal(moves, 2);
  assert.equal(trigger.textContent, '6 Max');
  await adapter.selectControl('model', 'Latest');
  assert.equal(trigger.textContent, 'Max');
  await adapter.selectControl('model', 'GPT-6.2');
  assert.equal(trigger.textContent, '6.2 Max');
  assert.equal(resets, 0);
});

void test('Gemini opens Thinking level inside the current mode and omits it on Auto', async t => {
  virtualTime(t);
  let level = 'Low';
  let auto = false;
  const { adapter, trigger } = picker(GEMINI_ID, 'Neon', (menu, button) => {
    menu.innerHTML = `<gem-menu role="menu" data-visible="true">
      <gem-menu-item role="menuitemradio" id="auto">Auto</gem-menu-item>
      <gem-menu-item role="menuitemradio"><gem-icon aria-label="Selected"></gem-icon><span>Deeper analysis</span><div>4 Neon</div></gem-menu-item>
      ${
        auto
          ? ''
          : `<gem-menu-item role="menuitem" id="levels">Thinking level</gem-menu-item>
      <gem-menu id="sub" role="menu" data-visible="false">
        ${['Low', 'Medium', 'High'].map(value => `<gem-menu-item role="menuitemradio" aria-checked="${String(value === level)}">${value}</gem-menu-item>`).join('')}
      </gem-menu>`
      }</gem-menu>`;
    menu.querySelector('#auto')?.addEventListener('click', () => {
      auto = true;
      button.textContent = 'Auto';
    });
    menu.querySelector('#levels')?.addEventListener('click', () => {
      menu.querySelector('#sub')?.setAttribute('data-visible', 'true');
    });
    for (const item of menu.querySelectorAll('#sub gem-menu-item')) {
      item.addEventListener('click', () => {
        level = item.textContent;
        button.textContent = level === 'Low' ? 'Neon' : 'Neon ' + level;
      });
    }
  });
  const options = await adapter.readControlOptions('model');
  assert.deepEqual(
    options.map(item => item.label),
    ['Auto', 'Deeper analysis', 'Low', 'Medium', 'High'],
  );
  assert.deepEqual(
    options.filter(item => item.selected).map(item => item.label),
    ['Deeper analysis', 'Low'],
  );
  await adapter.selectControl('effort', 'Medium');
  assert.equal(trigger.textContent, 'Neon Medium');
  await adapter.selectControl('effort', 'Low');
  assert.equal(trigger.textContent, 'Neon');
  await adapter.selectControl('model', 'Auto');
  assert.equal(
    (await adapter.readControlOptions('model')).some(item => item.kind === 'effort'),
    false,
  );
});

void test('Mistral exposes only modes, detects a refused choice and recovers when the same menu reopens', async t => {
  virtualTime(t);
  let refused = true;
  const { adapter, trigger } = picker(MISTRAL_ID, 'Fast', (menu, button) => {
    menu.innerHTML = ['Fast', 'Think']
      .map(
        name =>
          `<div role="menuitem"><div><div><span>${name}</span></div><span>Mode description</span></div>
        ${button.textContent === name ? '<svg aria-label="Selected"></svg>' : ''}</div>`,
      )
      .join('');
    for (const item of menu.querySelectorAll('[role="menuitem"]')) {
      item.addEventListener('click', () => {
        if (!refused) button.textContent = item.querySelector('span')?.textContent ?? '';
      });
    }
  });
  assert.equal(adapter.composerControls().length, 1);
  assert.equal(await adapter.selectControl('model', 'Fast'), false);
  await assert.rejects(adapter.selectControl('model', 'Think'), {
    message: refusedChoice('Think'),
  });
  refused = false;
  for (let i = 0; i < 3; i++) {
    assert.deepEqual(
      (await adapter.readControlOptions('model')).map(o => o.label),
      ['Fast', 'Think'],
    );
  }
  await adapter.selectControl('model', 'Think');
  assert.equal(trigger.textContent, 'Think');
  assert.equal(
    (await adapter.readControlOptions('model')).find(item => item.selected)?.label,
    'Think',
  );
});

void test('Mistral retries a dismissed picker when its trigger is still ignoring clicks', async t => {
  virtualTime(t);
  let readyAt = 0;
  const { adapter } = picker(MISTRAL_ID, 'Fast', (menu, button) => {
    if (Date.now() < readyAt) {
      button.setAttribute('aria-expanded', 'false');
      menu.hidden = true;
      return;
    }
    menu.innerHTML = '<div role="menuitem">Fast</div>';
    if (readyAt) menu.innerHTML += '<div role="menuitem">Think</div>';
    else readyAt = Date.now() + 1100;
  });
  const modes = async () => (await adapter.readControlOptions('model')).map(row => row.label);
  assert.deepEqual(await modes(), ['Fast']);
  assert.deepEqual(await modes(), ['Fast', 'Think']);
});

void test(
  'Mistral stops waiting for a mounted aria-controls popup at the dismissal deadline',
  { timeout: 5000 },
  async t => {
    let now = 0;
    t.mock.method(Date, 'now', () => now);
    const { adapter, trigger, menu } = picker(MISTRAL_ID, 'Fast', popup => {
      popup.innerHTML = '<button>Fast</button>';
    });
    menu.removeAttribute('role');
    menu.id = 'modes';
    trigger.setAttribute('aria-controls', menu.id);
    assert.equal((await adapter.readControlOptions('model')).length, 1);

    menu.hidden = false;
    menu.setAttribute('inert', '');
    let openedAt = -1;
    trigger.onclick = () => {
      openedAt = now;
      menu.removeAttribute('inert');
      menu.innerHTML = '<button>Fast</button><button>Think</button>';
    };
    now = 1199;
    const next = adapter.readControlOptions('model');
    await new Promise<void>(resolve => setImmediate(resolve));
    now = 1200;
    assert.deepEqual(
      (await next).map(row => row.label),
      ['Fast', 'Think'],
    );
    assert.equal(openedAt, 1200);
  },
);

void test('A menu can mask the page for screen readers, but removing the private marker blocks a choice', async t => {
  virtualTime(t);
  let removeMarker = false;
  const { adapter, document, trigger } = picker(MISTRAL_ID, 'Fast', (menu, button) => {
    const page = button.closest('main');
    assert.ok(page);
    page.setAttribute('data-aria-hidden', 'true');
    page.setAttribute('aria-hidden', 'true');
    if (removeMarker) page.querySelector('a')?.remove();
    menu.setAttribute('data-radix-menu-content', '');
    menu.setAttribute('data-state', 'open');
    menu.innerHTML = '<div role="menuitem">Fast</div><div role="menuitem">Think</div>';
    for (const row of menu.querySelectorAll('[role="menuitem"]')) {
      row.addEventListener('click', () => {
        button.textContent = row.textContent;
      });
    }
  });
  const page = document.createElement('main');
  const header = document.querySelector('header');
  const form = document.querySelector('form');
  const link = document.querySelector('a');
  assert.ok(header && form && link);
  Object.defineProperty(link, 'checkVisibility', { value: () => true });
  page.append(header, form);
  document.body.append(page);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape') page.removeAttribute('aria-hidden');
  });
  await adapter.selectControl('model', 'Think');
  assert.equal(trigger.textContent, 'Think');
  removeMarker = true;
  await assert.rejects(adapter.selectControl('model', 'Fast'), {
    message: unavailableChoice('Fast'),
  });
  assert.equal(trigger.textContent, 'Think');
  assert.equal(adapter.privateState().verified, false);
});
