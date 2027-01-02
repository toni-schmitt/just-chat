import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import {
  assembleSnapshotPayload,
  dockIconSchema,
  dockPhotoSize,
  historyActionArgsSchema,
  historyToggleArgsSchema,
  parseActionRequest,
  parseActionResult,
  providerBlockedPayloadSchema,
  providerBoundsArgsSchema,
  providerCommandRequestSchema,
  providerFlushedPayloadSchema,
  providerFocusWidgetSchema,
  providerFrameConfirmArgsSchema,
  providerFrameRequestArgsSchema,
  providerImageRequestSchema,
  providerReplyArgsSchema,
  providerResultClosedPayloadSchema,
  providerResultHeightArgsSchema,
  providerSnapshotPayloadSchema,
  providerStatePayloadSchema,
  providerWidgetLayoutArgsSchema,
  widgetFocusArgsSchema,
  widgetOffsetsArgsSchema,
} from '../src/shared/ipc.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

void test('ChatGPT image recovery accepts only its HTTPS image service', () => {
  const image = (url: string) =>
    providerImageRequestSchema.safeParse({ key: 'reply', url }).success;
  assert.ok(image('https://images.openai.com/static-rsc-4/example?size=512'));
  for (const host of [
    'images.openai.com.example',
    'user@images.openai.com',
    'images.openai.com:444',
    'localhost',
  ]) {
    assert.ok(!image(`https://${host}/static-rsc-4/example`));
  }
  assert.ok(!image('http://images.openai.com/static-rsc-4/example'));
  assert.ok(!image('https://images.openai.com/static-rsc-4/../account'));
  assert.ok(!image('data:image/png;base64,AAAA'));
});

void test('Dock landscapes accept only bundled scene, style and theme names', () => {
  const scene = { scene: 'coast', style: 'painting', theme: 'dusk', motion: true };
  assert.ok(dockIconSchema.safeParse(scene).success);
  for (const invalid of [
    { scene: '../icon' },
    { style: '../stillwater' },
    { theme: 'night' },
    { motion: 1 },
    { path: '/tmp/photo' },
  ]) {
    assert.ok(!dockIconSchema.safeParse({ ...scene, ...invalid }).success);
  }
});

void test('Dock photos require exactly one square of RGBA bytes and no file metadata', () => {
  const length = dockPhotoSize ** 2 * 4;
  const photo = { scene: 'photo', pixels: new Uint8Array(length), motion: false };
  assert.ok(dockIconSchema.safeParse(photo).success);
  for (const pixels of [
    new Uint8Array(length - 1),
    new Uint8Array(length + 1),
    new Uint16Array(length / 2),
    new ArrayBuffer(length),
  ]) {
    assert.ok(!dockIconSchema.safeParse({ ...photo, pixels }).success);
  }
  assert.ok(!dockIconSchema.safeParse({ ...photo, name: 'portrait.png' }).success);
});

// The fixture protocol answers before Chromium adds Accept-Language, so the smoke
// run cannot observe this header. Until it can, this reads the one line that sets it.
void test('provider sessions ask for English pages', async () => {
  const mainSrc = await readFile(path.join(root, 'src/desktop/main.ts'), 'utf8');
  const providerSession = /function getSession\(.*?\n\}/s.exec(mainSrc)?.[0] ?? '';
  assert.ok(providerSession.includes('const ses = session.fromPartition(partition,'));
  assert.ok(providerSession.includes("ses.setUserAgent(ses.getUserAgent(), 'en-US,en')"));
});

void test('Renderer HTML documents enforce strict Content-Security-Policy meta tags', async () => {
  const [indexHtml, historyHtml] = await Promise.all([
    readFile(path.join(root, 'src/renderer/index.html'), 'utf8'),
    readFile(path.join(root, 'src/renderer/history.html'), 'utf8'),
  ]);

  for (const [name, html] of [
    ['index.html', indexHtml],
    ['history.html', historyHtml],
  ] as const) {
    const cspMatch = /<meta\s+http-equiv="Content-Security-Policy"\s+content="([^"]+)"/i.exec(html);
    assert.ok(cspMatch?.[1], `${name} defines a Content-Security-Policy meta tag`);
    const csp = cspMatch[1];
    assert.match(csp, /default-src 'self'/, `${name} restricts default-src`);
    assert.match(csp, /connect-src 'none'/, `${name} blocks network connect-src`);
    assert.match(csp, /object-src 'none'/, `${name} blocks object-src`);
    assert.match(csp, /base-uri 'none'/, `${name} blocks base-uri`);
    assert.match(csp, /form-action 'none'/, `${name} blocks form-action`);
    assert.doesNotMatch(csp, /unsafe-inline|unsafe-eval/, `${name} disallows unsafe CSP keywords`);
  }
});

void test('app actions with an unknown name or a malformed payload are refused', () => {
  // app:action
  assert.throws(() => parseActionRequest('unknown-action', {}), /Unknown action/);
  assert.throws(() => parseActionRequest(null, {}), /Unknown action/);
  assert.throws(() => parseActionRequest('new', { provider: 'evil' }), /Unknown provider/);
  assert.throws(() => parseActionRequest('appearance', { mode: 'neon' }), /Use system setting/);
  assert.throws(() => parseActionRequest('read', { id: '../etc/passwd' }), /Invalid conversation/);
  assert.throws(() => parseActionRequest('screen', { screen: 'setup' }), /Invalid screen/);
  assert.throws(() => parseActionRequest('send', { id: 'bad', text: 'hi' }), /Check your message/);
  for (const context of [
    { count: 2 },
    { count: -1, sessionId: 'a' },
    { count: 2001, sessionId: 'a' },
    { count: 0.5, sessionId: 'a' },
  ]) {
    assert.throws(
      () =>
        parseActionRequest('send', {
          id: '00000000-0000-4000-8000-000000000000',
          text: 'hi',
          context,
        }),
      /Check your message/,
    );
  }
  assert.throws(() =>
    parseActionRequest('stop', { id: '00000000-0000-4000-8000-000000000000', key: '' }),
  );
  assert.equal(
    providerCommandRequestSchema.safeParse({
      id: '1',
      action: 'stop',
      value: { key: 'stop' },
      expiresAt: 0,
    }).success,
    false,
  );
  assert.equal(
    providerStatePayloadSchema.safeParse({
      verified: true,
      evidence: 'Temporary',
      interruption: 'yes',
    }).success,
    false,
  );
  assert.equal(
    providerStatePayloadSchema.safeParse({
      verified: true,
      evidence: 'Temporary',
      interruption: true,
    }).success,
    false,
  );
  assert.throws(
    () => parseActionRequest('panel', { id: '00000000-0000-4000-8000-000000000000', mode: 'file' }),
    /Invalid panel/,
  );
  assert.throws(
    () =>
      parseActionRequest('panel', { id: '00000000-0000-4000-8000-000000000000', mode: 'webpage' }),
    /Invalid panel/,
  );
  const validOriginalPanel = parseActionRequest('panel', {
    id: '00000000-0000-4000-8000-000000000000',
    mode: 'original',
  });
  assert.equal(validOriginalPanel.action, 'panel');
  assert.equal(validOriginalPanel.payload.mode, 'original');

  // Valid app:action parses cleanly
  const validNew = parseActionRequest('new', { provider: 'claude' });
  assert.equal(validNew.action, 'new');
  assert.equal(validNew.payload.provider, 'claude');
});

void test('provider bounds need a view and finite numbers', () => {
  // app:provider-bounds
  assert.equal(
    providerBoundsArgsSchema.safeParse(['', { x: 0, y: 0, width: 100, height: 100 }]).success,
    false,
  );
  assert.equal(
    providerBoundsArgsSchema.safeParse(['view-1', { x: Number.NaN, y: 0, width: 10, height: 10 }])
      .success,
    false,
  );
  assert.equal(
    providerBoundsArgsSchema.safeParse(['view-1', { x: 1, y: 2, width: 300, height: 400 }]).success,
    true,
  );
});

void test('History accepts only its own messages with valid values', () => {
  // app:history-toggle & app:history-action
  assert.equal(historyToggleArgsSchema.safeParse(['true', 40]).success, false);
  assert.equal(historyToggleArgsSchema.safeParse([true, Number.POSITIVE_INFINITY]).success, false);
  assert.equal(historyToggleArgsSchema.safeParse([true, 48]).success, true);

  assert.equal(historyActionArgsSchema.safeParse(['search', 'Oslo']).success, true);
  assert.equal(historyActionArgsSchema.safeParse(['search', 12]).success, false);
  assert.equal(historyActionArgsSchema.safeParse(['search', 'x'.repeat(1025)]).success, false);
  assert.equal(historyActionArgsSchema.safeParse(['select', undefined]).success, false);
  assert.equal(historyActionArgsSchema.safeParse(['delete', undefined]).success, false);
  assert.equal(historyActionArgsSchema.safeParse(['select', '../bad']).success, false);
  assert.equal(
    historyActionArgsSchema.safeParse(['select', '11111111-1111-4111-8111-111111111111']).success,
    true,
  );
  assert.equal(historyActionArgsSchema.safeParse(['close', undefined]).success, true);
});

void test('provider state, blocked, snapshot and flush messages need the expected shape', () => {
  // provider:* payloads
  assert.equal(
    providerStatePayloadSchema.safeParse({ verified: 'yes', evidence: 'x' }).success,
    false,
  );
  assert.equal(
    providerStatePayloadSchema.safeParse({ verified: true, evidence: 'Incognito chat' }).success,
    true,
  );
  assert.equal(
    providerStatePayloadSchema.safeParse({ verified: false, evidence: '', pageIssue: 'ready' })
      .success,
    false,
  );
  assert.equal(
    providerStatePayloadSchema.safeParse({ verified: false, evidence: 'x', overlay: 'other' })
      .success,
    false,
  );
  assert.equal(providerBlockedPayloadSchema.safeParse(123).success, false);
  assert.equal(
    providerSnapshotPayloadSchema.safeParse([{ role: 'system', content: 'prompt injection' }])
      .success,
    false,
  );
  assert.equal(
    providerFlushedPayloadSchema.safeParse({ flushId: 'f1', sentSnapshot: true }).success,
    true,
  );
});

void test('a widget layout, result height or closed result with the wrong shape is refused', () => {
  assert.equal(
    providerWidgetLayoutArgsSchema.safeParse(['key', 'x'.repeat(1_600_001)]).success,
    false,
  );
  assert.ok(providerWidgetLayoutArgsSchema.safeParse(['key', { liveFrameHeight: 640 }]).success);
  for (const update of [
    { liveFrameHeight: 0 },
    { liveFrameHeight: 32769 },
    { liveFrameHeight: '640px' },
    { liveFrameHeight: 640, tree: {} },
  ]) {
    assert.equal(providerWidgetLayoutArgsSchema.safeParse(['key', update]).success, false);
  }
  assert.equal(providerResultHeightArgsSchema.safeParse(['key', Number.NaN]).success, false);
  assert.ok(providerResultClosedPayloadSchema.safeParse({ key: 'finished' }).success);
  assert.ok(
    providerResultClosedPayloadSchema.safeParse({ key: 'previous', detached: true }).success,
  );
  assert.ok(
    providerResultClosedPayloadSchema.safeParse({ key: 'loading', retained: 'earlier' }).success,
  );
  for (const invalid of [
    { key: '' },
    { key: 'loading', retained: '' },
    { key: 'loading', retained: 'x'.repeat(257) },
    { key: 'loading', retained: true },
    { key: 'loading', detached: 'true' },
    { key: 'loading', retained: 'earlier', layout: {} },
  ]) {
    assert.equal(providerResultClosedPayloadSchema.safeParse(invalid).success, false);
  }
});

void test('a widget focus request must name the chat, the version and the preview', () => {
  assert.ok(widgetFocusArgsSchema.safeParse(['chat', 2, 'first']).success);
  assert.ok(providerFocusWidgetSchema.safeParse({ key: 'first', slot: 'binding' }).success);
  const checkFocus = {
    id: 'check',
    action: 'prepare-widget-focus',
    value: { key: 'first', slot: 'binding' },
    expiresAt: 123,
  };
  assert.ok(providerCommandRequestSchema.safeParse(checkFocus).success);
  assert.ok(providerReplyArgsSchema.safeParse(['check', '', { canFocusWidget: false }]).success);
  assert.equal(
    providerReplyArgsSchema.safeParse(['check', '', { canFocusWidget: 'true' }]).success,
    false,
  );
  for (const slot of [undefined, '', 'x'.repeat(61), 42]) {
    assert.equal(providerFocusWidgetSchema.safeParse({ key: 'first', slot }).success, false);
    assert.equal(
      providerCommandRequestSchema.safeParse({ ...checkFocus, value: { key: 'first', slot } })
        .success,
      false,
    );
  }
  for (const invalid of [
    ['', 2, 'first'],
    ['chat', -1, 'first'],
    ['chat', 1.5, 'first'],
    ['chat', 2, ''],
    ['chat', 2, 'x'.repeat(257)],
    ['chat', 2, { key: 'first' }],
  ]) {
    assert.equal(widgetFocusArgsSchema.safeParse(invalid).success, false);
  }
});

void test('widget positions must be whole, bounded and unique', () => {
  const positions = [
    { key: 'first', top: 0 },
    { key: 'second', top: 341 },
  ];
  assert.ok(widgetOffsetsArgsSchema.safeParse(['chat', 2, positions]).success);
  for (const invalid of [
    ['', 2, positions],
    ['chat', -1, positions],
    ['chat', 2, [...positions, { key: 'first', top: 500 }]],
    ['chat', 2, [{ key: 'one', top: 2_000_001 }]],
    ['chat', 2, [{ key: 'one', top: -5 }]],
    ['chat', 2, [{ key: 'one', top: 1.5 }]],
    ['chat', 2, [{ key: 'one', top: Number.NaN }]],
    ['chat', 2, [{ key: 'one', top: '1px' }]],
    ['chat', 2, [{ key: 'one', top: 3, html: '<div/>' }]],
  ]) {
    assert.equal(widgetOffsetsArgsSchema.safeParse(invalid).success, false);
  }
});

void test('a frame request must describe one frame exactly', () => {
  const binding = { live: true, wrapped: false, index: 0 };
  const frame = ['key', 'slot', 'about:srcdoc', null, 'Gesture guide'];
  assert.ok(providerFrameRequestArgsSchema.safeParse([...frame, binding]).success);
  for (const invalid of [
    true,
    { ...binding, live: 1 },
    { ...binding, wrapped: 'true' },
    { ...binding, index: -1 },
    { ...binding, index: 0.5 },
  ]) {
    assert.equal(providerFrameRequestArgsSchema.safeParse([...frame, invalid]).success, false);
  }
  assert.equal(
    providerFrameRequestArgsSchema.safeParse([
      'key',
      's'.repeat(61),
      'about:srcdoc',
      null,
      '',
      binding,
    ]).success,
    false,
  );
  assert.equal(providerFrameConfirmArgsSchema.safeParse(['key', 'slot', 42]).success, false);
  assert.equal(
    providerCommandRequestSchema.safeParse({ id: '1', action: 'evil', expiresAt: 0 }).success,
    false,
  );
});

void test('actions without a payload refuse one', () => {
  // No-payload actions reject unexpected payload values, extra keys, or non-plain objects
  assert.doesNotThrow(() => parseActionRequest('state', undefined));
  assert.doesNotThrow(() => parseActionRequest('state', {}));
  assert.throws(() => parseActionRequest('state', { unexpected: true }), /Invalid action payload/);
  assert.throws(() => parseActionRequest('check', 'bad'), /Invalid action payload/);
  assert.throws(() => parseActionRequest('state', new Date()), /Invalid action payload/);
  assert.throws(() => parseActionRequest('state', new Map()), /Invalid action payload/);
  assert.throws(() => parseActionRequest('state', /regex/), /Invalid action payload/);
  const symObj: Record<PropertyKey, unknown> = { [Symbol('k')]: 1 };
  assert.throws(() => parseActionRequest('state', symObj), /Invalid action payload/);
  const hiddenPropObj = Object.defineProperty({}, 'hidden', { value: 1, enumerable: false });
  assert.throws(() => parseActionRequest('state', hiddenPropObj), /Invalid action payload/);
});

void test('action results with the wrong shape are refused', () => {
  // Action result validators enforce expected return shapes and never throw raw format errors
  assert.doesNotThrow(() => {
    parseActionResult('source', undefined);
  });
  assert.throws(() => {
    parseActionResult('source', { leaked: true });
  }, /Unexpected IPC reply/);
  assert.throws(() => parseActionResult('control-options', { options: 'bad' }), /Invalid control/);
  assert.throws(() => parseActionResult('state', { screen: 'home' }), /Invalid application state/);
  assert.throws(
    () =>
      parseActionResult('read', {
        version: 1,
        id: '11111111-1111-4111-8111-111111111111',
        provider: 'claude',
        title: 'Bad format',
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
        messages: [
          {
            role: 'assistant',
            content: 'Hello',
            format: [{ tag: 'script', children: ['alert(1)'] }],
          },
        ],
      }),
    /Invalid conversation record reply/,
  );
});

void test('a snapshot arrives in bounded chunks and never as a bare list', () => {
  // Snapshot transport accepts bounded chunked envelopes and rejects oversized payloads during assembly
  const snap2001 = Array.from({ length: 2001 }, (_, i) => ({
    role: i % 2 === 0 ? 'user' : 'assistant',
    content: 'm',
  }));
  // Raw arrays without an envelope or envelopes missing routeKey/batch fields are rejected.
  assert.equal(providerSnapshotPayloadSchema.safeParse(snap2001).success, false);
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({ messages: [{ role: 'user', content: 'ok' }] })
      .success,
    false,
  );
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({
      messages: [{ role: 'user', content: 'ok' }],
      routeKey: 'new',
      batchId: 'b-partial',
      batchIndex: 0,
    }).success,
    false,
  );
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({
      messages: [{ role: 'user', content: 'ok' }],
      routeKey: 'new',
      batchId: 'b-bad-total',
      batchIndex: 1,
      batchTotal: 1,
    }).success,
    false,
  );
  const chunk0 = {
    messages: snap2001.slice(0, 500),
    routeKey: 'new',
    batchId: 'b-1',
    batchIndex: 0,
    batchTotal: 2,
  };
  const chunk1 = {
    messages: snap2001.slice(500, 1000),
    routeKey: 'new',
    seq: 1,
    flushId: 'flush-1',
    batchId: 'b-1',
    batchIndex: 1,
    batchTotal: 2,
    truncated: true,
  };
  const step0 = assembleSnapshotPayload(chunk0, null);
  assert.equal(step0.status, 'pending');
  const step1 = assembleSnapshotPayload(chunk1, step0.batch);
  assert.equal(step1.status, 'ready');
  assert.equal(step1.messages.length, 1000);
  assert.equal(step1.flushId, 'flush-1');
  assert.equal(step1.seq, 1);
  assert.equal(step1.truncated, true);
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({
      routeKey: 'new',
      messages: snap2001.slice(0, 501),
    }).success,
    false,
  );
});

void test('oversized snapshot content is refused', () => {
  // Per-message, key, formatting, and aggregate size limits reject oversized snapshot payloads
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({
      routeKey: 'new',
      messages: [{ role: 'user', content: 'x'.repeat(5_000_000) }],
    }).success,
    false,
  );
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({
      routeKey: 'new',
      messages: [{ role: 'user', content: 'ok', turnKey: 'k'.repeat(300) }],
    }).success,
    false,
  );
  assert.equal(
    providerSnapshotPayloadSchema.safeParse({
      routeKey: 'new',
      messages: [
        {
          role: 'assistant',
          content: 'short',
          format: [{ tag: 'p', children: ['f'.repeat(4_600_000)] }],
        },
      ],
    }).success,
    false,
  );
  const bigChunk0 = assembleSnapshotPayload(
    {
      routeKey: 'new',
      messages: [{ role: 'user', content: 'x'.repeat(3_000_000) }],
      batchId: 'b-big',
      batchIndex: 0,
      batchTotal: 2,
    },
    null,
  );
  assert.equal(bigChunk0.status, 'pending');
  assert.throws(
    () =>
      assembleSnapshotPayload(
        {
          routeKey: 'new',
          messages: [{ role: 'assistant', content: 'y'.repeat(3_000_000) }],
          batchId: 'b-big',
          batchIndex: 1,
          batchTotal: 2,
        },
        bigChunk0.batch,
      ),
    /Invalid conversation/,
  );
});

const enginesSchema = z.object({ engines: z.object({ node: z.string().min(1) }) });

void test('the lockfile and the manifest require the same Node version', async () => {
  const read = async (name: string): Promise<unknown> =>
    JSON.parse(await readFile(path.join(root, name), 'utf8'));
  const manifest = enginesSchema.parse(await read('package.json'));
  const lock = z
    .object({ packages: z.object({ '': enginesSchema }) })
    .parse(await read('package-lock.json'));
  assert.equal(lock.packages[''].engines.node, manifest.engines.node);
});

void test('the required Node version can run the TypeScript scripts directly', async () => {
  const manifest = enginesSchema.parse(
    JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')),
  );
  // Node runs .ts files without a flag from 22.18 on. The build, launch and
  // packaging scripts and the tests rely on that.
  const floor = /^>=(\d+)\.(\d+)(?:\.\d+)?$/.exec(manifest.engines.node);
  assert.ok(floor, `engines.node is a single lower bound: ${manifest.engines.node}`);
  const [major, minor] = [Number(floor[1]), Number(floor[2])];
  assert.ok(major > 22 || (major === 22 && minor >= 18), manifest.engines.node);
});
