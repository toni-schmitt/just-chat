import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import { installedStoragePaths, projectStoragePaths } from '../src/desktop/storage.ts';

const home = path.resolve('fixture-home');

void test('installed builds keep archives, settings, and persistent profiles under separate XDG roots', () => {
  const config = path.join(home, 'custom-config');
  const data = path.join(home, 'custom-data');
  const state = path.join(home, 'custom-state');
  const paths = installedStoragePaths({
    home,
    env: {
      XDG_CONFIG_HOME: config,
      XDG_DATA_HOME: data,
      XDG_STATE_HOME: state,
    },
  });

  assert.deepEqual(paths, {
    userData: path.join(config, 'just-chat', 'app'),
    chats: path.join(data, 'just-chat', 'chats'),
    sessionData: path.join(state, 'just-chat', 'browser'),
    logs: path.join(state, 'just-chat', 'logs'),
    crashDumps: path.join(state, 'just-chat', 'crash-dumps'),
  });
});

void test('installed builds use home defaults for unset, empty, or relative XDG paths', () => {
  const paths = installedStoragePaths({
    home,
    env: {
      XDG_DATA_HOME: 'relative-data',
      XDG_STATE_HOME: '',
    },
  });
  assert.deepEqual(paths, {
    userData: path.join(home, '.config', 'just-chat', 'app'),
    chats: path.join(home, '.local', 'share', 'just-chat', 'chats'),
    sessionData: path.join(home, '.local', 'state', 'just-chat', 'browser'),
    logs: path.join(home, '.local', 'state', 'just-chat', 'logs'),
    crashDumps: path.join(home, '.local', 'state', 'just-chat', 'crash-dumps'),
  });
});

void test('Windows builds split configuration and machine-local files between app-data folders', () => {
  const roaming = path.join(home, 'AppData', 'Roaming');
  const local = path.join(home, 'custom-local-app-data');
  const paths = installedStoragePaths({
    home,
    windowsAppData: roaming,
    env: { LOCALAPPDATA: local },
  });
  assert.equal(paths.userData, path.join(roaming, 'Just Chat', 'app'));
  assert.equal(paths.chats, path.join(local, 'Just Chat', 'chats'));
  assert.equal(paths.sessionData, path.join(local, 'Just Chat', 'browser'));
});

void test('source runs keep the existing archive and isolate smoke-test data', () => {
  const project = path.resolve('fixture-project');
  const source = projectStoragePaths(project, false);
  const smoke = projectStoragePaths(project, true);
  assert.equal(source.chats, path.join(project, 'local-data', 'chats'));
  assert.equal(source.sessionData, path.join(project, 'local-data', 'browser'));
  assert.equal(smoke.chats, path.join(project, 'tooling', 'smoke-data', 'chats'));
  assert.equal(smoke.sessionData, path.join(project, 'tooling', 'smoke-data', 'browser'));
});
