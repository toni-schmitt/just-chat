import assert from 'node:assert/strict';
import { app, ipcMain, webContents, type WebContents } from 'electron';
import { z } from 'zod';
import { type LiveSession, type SmokeContext } from '../src/desktop/test-hooks.ts';
import {
  historyActionArgsSchema,
  IPC_CHANNELS,
  providerBlockedPayloadSchema,
  providerSnapshotPayloadSchema,
  providerStatePayloadSchema,
} from '../src/shared/ipc.ts';

const hardened = z.object({
  nodeIntegration: z.literal(false),
  contextIsolation: z.literal(true),
  sandbox: z.literal(true),
  webSecurity: z.literal(true),
});

// Electron keeps the settings each page was created with. The typed API does
// not expose them, so a missing method fails the check instead of passing it.
function createdWith(contents: WebContents): unknown {
  const read: unknown = Reflect.get(contents, 'getLastWebPreferences');
  if (typeof read !== 'function') throw new Error('Electron no longer reports page settings.');
  const settings: unknown = Reflect.apply(read, contents, []);
  return settings;
}

// Checks every page the app has open or opens later, whichever view creates it.
// The returned function fails if any of them was not isolated and sandboxed.
export function watchPageSettings(): () => void {
  const pages = new Map<number, string>();
  const inspect = (contents: WebContents): void => {
    if (contents.isDestroyed()) return;
    const result = hardened.safeParse(createdWith(contents));
    const where = `${contents.getType()} ${contents.getURL() || '(not loaded)'}`;
    pages.set(contents.id, result.success ? '' : `${where}: ${z.prettifyError(result.error)}`);
  };
  const created = (_event: unknown, contents: WebContents): void => {
    inspect(contents);
    contents.once('did-start-loading', () => {
      inspect(contents);
    });
  };
  for (const contents of webContents.getAllWebContents()) inspect(contents);
  app.on('web-contents-created', created);
  return () => {
    app.off('web-contents-created', created);
    for (const contents of webContents.getAllWebContents()) inspect(contents);
    assert.deepEqual(
      [...pages.values()].filter(Boolean),
      [],
      'every page is isolated and sandboxed',
    );
    // The app shell, the sign-in view, History and at least one provider page.
    assert.ok(pages.size >= 4, `only ${String(pages.size)} pages were checked`);
  };
}

// The provider channels must act only on messages from the open provider page.
// Each message is valid, so only the check of its sender can keep it from taking effect.
export function checkForgedProviderMessages(
  session: LiveSession,
  { shellContents, state }: Pick<SmokeContext, 'shellContents' | 'state'>,
): void {
  const forged = { sender: shellContents, senderFrame: shellContents.mainFrame };
  const read = () => ({
    verified: session.verified,
    evidence: session.evidence,
    messages: session.sessionMessages.length,
    notice: state().notice,
  });
  const before = read();
  assert.equal(before.verified, true);
  const messages: readonly (readonly [string, unknown])[] = [
    [
      IPC_CHANNELS.providerState,
      providerStatePayloadSchema.parse({ verified: false, evidence: 'Forged' }),
    ],
    [IPC_CHANNELS.providerBlocked, providerBlockedPayloadSchema.parse('Forged')],
    [
      IPC_CHANNELS.providerSnapshot,
      providerSnapshotPayloadSchema.parse({
        routeKey: session.nativeKey,
        messages: [{ role: 'user', content: 'Forged' }],
      }),
    ],
  ];
  for (const [channel, payload] of messages) {
    assert.ok(ipcMain.listenerCount(channel) > 0, channel);
    ipcMain.emit(channel, forged, payload);
    assert.deepEqual(read(), before, `${channel} ignores a message from another page`);
  }
}

// History must act only on messages from its own panel.
export function checkForgedHistoryMessage({
  shellContents,
  historyView,
}: Pick<SmokeContext, 'shellContents' | 'historyView'>): void {
  assert.ok(ipcMain.listenerCount(IPC_CHANNELS.appHistoryAction) > 0);
  ipcMain.emit(
    IPC_CHANNELS.appHistoryAction,
    { sender: shellContents, senderFrame: shellContents.mainFrame },
    ...historyActionArgsSchema.parse(['close', undefined]),
  );
  assert.equal(historyView()?.getVisible(), true, 'History ignores a message from another page');
}
