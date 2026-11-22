import path from 'node:path';

export interface StoragePaths {
  readonly userData: string;
  readonly chats: string;
  readonly sessionData: string;
  readonly logs: string;
  readonly crashDumps: string;
}

export interface InstalledStorageOptions {
  readonly home: string;
  readonly windowsAppData?: string | undefined;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function storagePaths(config: string, data: string, state: string): StoragePaths {
  return {
    userData: path.join(config, 'app'),
    chats: path.join(data, 'chats'),
    sessionData: path.join(state, 'browser'),
    logs: path.join(state, 'logs'),
    crashDumps: path.join(state, 'crash-dumps'),
  };
}

export function projectStoragePaths(developmentRoot: string, smoke: boolean): StoragePaths {
  const root = path.join(developmentRoot, smoke ? 'tooling/smoke-data' : 'local-data');
  return storagePaths(root, root, root);
}

export function installedStoragePaths({
  home,
  windowsAppData,
  env = process.env,
}: InstalledStorageOptions): StoragePaths {
  const directory = (name: string, ...fallback: string[]): string => {
    const candidate = env[name];
    return candidate && path.isAbsolute(candidate) ? candidate : path.join(home, ...fallback);
  };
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
