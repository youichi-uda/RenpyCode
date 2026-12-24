/**
 * Ren'Py rename provider (Pro feature).
 * Safely renames labels, characters, and screens across the project.
 * Ported from MCP rename_character / rename_label.
 */

import * as vscode from 'vscode';
import { ProjectIndex } from '../parser/types';
import { findRenamePlaces, RenameKind } from '../edit/rename';
import { localize } from './i18n';
import { LicenseManager } from '../license/license-manager';

export class RenpyRenameProvider implements vscode.RenameProvider {
  constructor(
    private getIndex: () => ProjectIndex,
    private licenseManager: LicenseManager,
  ) {}

  prepareRename(
    document: vscode.TextDocument,
    position: vscode.Position,
    _token: vscode.CancellationToken,
  ): vscode.Range | { range: vscode.Range; placeholder: string } | undefined {
    const range = document.getWordRangeAtPosition(position, /\w+/);
    if (!range) return undefined;

    const word = document.getText(range);
    const index = this.getIndex();

    // Only allow renaming labels, characters, screens
    if (index.labels.has(word) || index.characters.has(word) || index.screens.has(word)) {
      return { range, placeholder: word };
    }

    return undefined;
  }

  async provideRenameEdits(
    document: vscode.TextDocument,
    position: vscode.Position,
    newName: string,
    _token: vscode.CancellationToken,
  ): Promise<vscode.WorkspaceEdit | undefined> {
    // Pro feature gate
    if (!(await this.licenseManager.requirePro('refactoring'))) {
      return undefined;
    }

    const range = document.getWordRangeAtPosition(position, /\w+/);
    if (!range) return undefined;

    const oldName = document.getText(range);
    const index = this.getIndex();
    const kind: RenameKind | undefined = index.labels.has(oldName) ? 'label'
      : index.characters.has(oldName) ? 'character'
        : index.screens.has(oldName) ? 'screen' : undefined;
    if (!kind || newName === oldName) return undefined;
    if (!/^[^\W\d]\w*$/.test(newName)) {
      throw new Error(localize(`"${newName}" cannot be used as a name.`, `「${newName}」は名前に使えません。`));
    }
    const taken = { label: index.labels, character: index.characters, screen: index.screens }[kind];
    if (taken.has(newName)) {
      throw new Error(localize(`"${newName}" already exists.`, `「${newName}」はすでにあります。`));
    }

    // Look in the text of every file as it is now. The index can be older than
    // the file (after a git pull, say), and its positions would then be wrong.
    const edit = new vscode.WorkspaceEdit();
    const unsure: string[] = [];
    const open = new Map(vscode.workspace.textDocuments.map(d => [d.uri.fsPath, d]));
    const files = await vscode.workspace.findFiles('**/*.{rpy,rpym}', '{**/node_modules/**,**/_mcp/**}');
    for (const uri of files) {
      const text = open.get(uri.fsPath)?.getText()
        ?? new TextDecoder('utf-8').decode(await vscode.workspace.fs.readFile(uri));
      const found = findRenamePlaces(text.split(/\r?\n/), kind, oldName);
      for (const p of found.places) {
        edit.replace(uri, new vscode.Range(p.line, p.column, p.line, p.column + oldName.length), newName);
      }
      for (const p of found.unsure) unsure.push(`${vscode.workspace.asRelativePath(uri)}:${p.line + 1}`);
    }

    if (unsure.length > 0) {
      const list = unsure.slice(0, 5).join(', ') + (unsure.length > 5 ? ', …' : '');
      vscode.window.showWarningMessage(localize(
        `"${oldName}" is also used in Python code, which was not renamed. Please check ${unsure.length} place(s): ${list}`,
        `「${oldName}」は Python のコードでも使われています。そこは変更していません。${unsure.length} か所を確認してください: ${list}`,
      ));
    }
    return edit;
  }
}
