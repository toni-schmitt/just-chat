import { WebContentsView } from 'electron';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function createHistory(win, shellContents, root, readRecords, onSelect, openFolder) {
  const pagePath = path.join(root, 'renderer/history.html');
  const pageURL = pathToFileURL(pagePath).href;
  let view;
  let ready;
  let open = false;
  let top = 0;
  let hideTimer;

  function update() {
    if (!view || !open) return;
    const [width, height] = win.getContentSize();
    const y = Math.round(top * shellContents.getZoomFactor());
    const panelWidth = Math.min(350, width);
    view.setBounds({ x: width - panelWidth, y, width: panelWidth, height: Math.min(548, Math.max(1, height - y)) });
    view.webContents.send('app:history-records', readRecords());
  }

  async function setOpen(visible, { anchor = top, restoreFocus = false } = {}) {
    if (open === visible) {
      if (open && view?.getVisible()) view.webContents.focus();
      return;
    }
    open = visible;
    top = anchor;
    clearTimeout(hideTimer);
    shellContents.send('app:history-visibility', open);
    if (!visible) {
      if (view) {
        view.webContents.send('app:history-panel', false);
        hideTimer = setTimeout(() => { if (!win.isDestroyed()) view.setVisible(false); }, 180);
      }
      if (restoreFocus) {
        shellContents.focus();
        shellContents.send('app:shortcut', 'toolbar');
      }
      return;
    }
    if (!view) {
      view = new WebContentsView({ webPreferences: {
        preload: path.join(root, 'desktop/preload.cjs'), nodeIntegration: false, contextIsolation: true, sandbox: true,
      } });
      view.setBackgroundColor('#00000000');
      view.setVisible(false);
      view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      view.webContents.on('will-navigate', event => event.preventDefault());
      ready = view.webContents.loadFile(pagePath).then(() => view);
    }
    try {
      await ready;
      if (!open || win.isDestroyed()) return;
      win.contentView.addChildView(view);
      update();
      view.setVisible(true);
      view.webContents.focus();
      view.webContents.send('app:history-panel', true);
    } catch {
      view.webContents.close();
      view = null;
      if (!win.isDestroyed()) await setOpen(false, { restoreFocus: true });
    }
  }

  function action(event, name, id) {
    if (!open || !view || event.sender !== view.webContents || event.senderFrame !== view.webContents.mainFrame || event.senderFrame.url !== pageURL) return;
    if (name === 'select' && typeof id === 'string') {
      void setOpen(false, { restoreFocus: true });
      onSelect(id);
    } else if (name === 'close') {
      void setOpen(false, { restoreFocus: true });
    } else if (name === 'folder') {
      void openFolder();
    }
  }

  win.on('resize', update);
  win.on('closed', () => {
    clearTimeout(hideTimer);
    if (view && !view.webContents.isDestroyed()) view.webContents.close();
  });

  return { setOpen, action, update, view: () => view };
}
