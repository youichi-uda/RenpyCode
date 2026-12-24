/**
 * Environment for games launched from the extension.
 *
 * Shift+E in a running game opens the current line in "the editor". Ren'Py
 * picks that editor from the file named by RENPY_EDIT_PY, which its launcher
 * sets for the games it starts. Without it, Ren'Py hands the .rpy file to the
 * operating system's file association, which usually does nothing.
 */

import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

/**
 * Command line of the editor the extension is running in (VS Code, VSCodium,
 * Cursor, ...), found without relying on PATH.
 */
function findEditorCommand(): string[] | undefined {
  const appRoot = vscode.env.appRoot;
  if (!appRoot) return undefined;

  if (process.platform === 'darwin') {
    // process.execPath is a helper app on macOS, so use the bundled script.
    try {
      const product = JSON.parse(fs.readFileSync(path.join(appRoot, 'product.json'), 'utf-8'));
      const script = path.join(appRoot, 'bin', product.applicationName);
      return fs.existsSync(script) ? [script] : undefined;
    } catch {
      return undefined;
    }
  }

  // What bin/code and code.cmd run. Going around code.cmd avoids cmd.exe
  // quoting problems with the file name.
  const cli = path.join(appRoot, 'out', 'cli.js');
  return fs.existsSync(cli) ? [process.execPath, cli] : undefined;
}

/**
 * Copy of the current environment that makes Shift+E open this editor.
 * An editor the user has already chosen through RENPY_EDIT_PY is kept.
 */
export function gameEnv(extensionPath: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (env.RENPY_EDIT_PY) return env;

  const definition = [
    path.join(extensionPath, 'bridge', 'renpy-code.edit.py'),
    path.join(extensionPath, 'src', 'bridge', 'renpy-code.edit.py'),
  ].find(p => fs.existsSync(p));
  const command = findEditorCommand();

  if (definition && command) {
    env.RENPY_EDIT_PY = definition;
    // ASCII only: Python 2.7 (Ren'Py 7) reads the variable in the ANSI code page.
    env.RENPY_CODE_EDITOR_COMMAND = JSON.stringify(command).replace(
      /[\u0080-\uffff]/g,
      c => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'),
    );
  }
  return env;
}
