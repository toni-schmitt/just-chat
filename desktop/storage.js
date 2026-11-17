import path from 'node:path';

function storagePaths(config, data, state) {
  return {
    userData: path.join(config, 'app'),
    chats: path.join(data, 'chats'),
    sessionData: path.join(state, 'browser'),
    logs: path.join(state, 'logs'),
    crashDumps: path.join(state, 'crash-dumps'),
  };
}

export function projectStoragePaths(developmentRoot, smoke) {
  const root = path.join(developmentRoot, smoke ? 'tooling/smoke-data' : 'local-data');
  return storagePaths(root, root, root);
}

export function installedStoragePaths({ home, windowsAppData, env = process.env }) {
  const directory = (name, ...fallback) => path.isAbsolute(env[name] ?? '') ? env[name] : path.join(home, ...fallback);
  if (windowsAppData) {
    const roaming = path.join(windowsAppData, 'Just Chat');
    const local = path.join(directory('LOCALAPPDATA', 'AppData', 'Local'), 'Just Chat');
    return storagePaths(roaming, local, local);
  }

  return storagePaths(
    path.join(directory('XDG_CONFIG_HOME', '.config'), 'just-chat'),
    path.join(directory('XDG_DATA_HOME', '.local', 'share'), 'just-chat'),
    path.join(directory('XDG_STATE_HOME', '.local', 'state'), 'just-chat'),
  );
}
