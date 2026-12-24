/**
 * Shift+E ("open the current line in the editor") is handled inside Ren'Py: it
 * loads the editor definition named by RENPY_EDIT_PY. The Ren'Py launcher sets
 * that variable for the games it starts, so the extension has to do the same.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'events';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as vscode from 'vscode';

const { spawnMock } = vi.hoisted(() => ({ spawnMock: vi.fn() }));
vi.mock('child_process', () => ({ spawn: spawnMock }));

import { RenpyRunner } from '../src/runner/renpy-runner';
import { RenpyDebugSession } from '../src/debugger/debug-adapter';

const extensionRoot = path.resolve(__dirname, '..');
let tmp: string;
let sdk: string;
let project: string;
let appRoot: string;

function write(file: string, text = ''): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function spawnedEnv(): NodeJS.ProcessEnv {
  expect(spawnMock).toHaveBeenCalledTimes(1);
  // Without an explicit env, the child inherits this process's environment.
  return spawnMock.mock.calls[0][2].env ?? process.env;
}

beforeEach(() => {
  // A space and Japanese characters, as in many real install paths.
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'renpy code 日本語 '));
  sdk = path.join(tmp, 'sdk');
  project = path.join(tmp, 'project');
  appRoot = path.join(tmp, 'Some Editor', 'resources', 'app');
  write(path.join(sdk, 'renpy.sh'));
  write(path.join(sdk, 'renpy.exe'));
  write(path.join(project, 'game', 'script.rpy'));
  write(path.join(appRoot, 'out', 'cli.js'));
  write(path.join(appRoot, 'bin', 'some-editor'));
  write(path.join(appRoot, 'product.json'), '{"applicationName": "some-editor"}');

  vi.stubEnv('RENPY_EDIT_PY', undefined);
  vi.stubEnv('RENPY_SDK', sdk);
  (vscode.env as any).appRoot = appRoot;
  (vscode.workspace as any).workspaceFolders = [{ uri: vscode.Uri.file(project) }];

  spawnMock.mockReset();
  spawnMock.mockImplementation(() => Object.assign(new EventEmitter(), {
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
    unref() {},
    kill() {},
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  delete (vscode.env as any).appRoot;
  (vscode.workspace as any).workspaceFolders = [];
  fs.rmSync(tmp, { recursive: true, force: true });
});

const launches: [string, () => unknown][] = [
  ['Launch Game', () => new RenpyRunner(extensionRoot).launchGame()],
  ['Warp to Line', () => new RenpyRunner(extensionRoot).warpTo('script.rpy:1')],
  ['the debugger', () => {
    const session = new RenpyDebugSession(extensionRoot) as any;
    session._sdkPath = sdk;
    session._gameRoot = project;
    session.launchGame();
  }],
];

describe.each(launches)('Shift+E in a game started by %s', (_name, launch) => {
  it('is given an editor definition that exists', async () => {
    await launch();
    const file = spawnedEnv().RENPY_EDIT_PY;
    expect(file).toBeTruthy();
    expect(fs.existsSync(file!)).toBe(true);
  });

  it('is given the command line of the editor the extension runs in', async () => {
    await launch();
    const json = spawnedEnv().RENPY_CODE_EDITOR_COMMAND ?? '[]';
    expect(json).toMatch(/^[ -~]*$/); // Python 2.7 cannot decode anything else
    const command = JSON.parse(json);
    expect(command).toEqual(process.platform === 'darwin'
      ? [path.join(appRoot, 'bin', 'some-editor')]
      : [process.execPath, path.join(appRoot, 'out', 'cli.js')]);
  });

  it('keeps a RENPY_EDIT_PY the user has set', async () => {
    vi.stubEnv('RENPY_EDIT_PY', '/home/me/my.edit.py');
    await launch();
    expect(spawnedEnv().RENPY_EDIT_PY).toBe('/home/me/my.edit.py');
    expect(spawnedEnv().RENPY_CODE_EDITOR_COMMAND).toBeUndefined();
  });

  it('leaves the environment alone when the editor has no command line', async () => {
    fs.rmSync(appRoot, { recursive: true });
    await launch();
    expect(spawnedEnv().RENPY_EDIT_PY).toBeUndefined();
    expect(spawnedEnv().PATH ?? spawnedEnv().Path).toBeTruthy();
  });
});
