/**
 * Applies Story Editor operations to the .rpy files.
 *
 * The edits themselves are in ../edit/story-edits.ts. They work on the text of
 * the document at this moment, so a file that changed since it was indexed is
 * not edited at the wrong lines.
 */

import * as vscode from 'vscode';
import { ProjectIndex } from '../parser/types';
import * as edits from '../edit/story-edits';
import { findLabel } from '../edit/rpy-text';

/** What one operation did to one file. */
interface FileChange { uri: vscode.Uri; before: string; after: string }

export class NodeEditorCodegen {
  private _undo: FileChange[][] = [];
  private _redo: FileChange[][] = [];

  constructor(private getIndex: () => ProjectIndex) {}

  /** Create a new label after another one, or at the end of the first file that has labels. */
  async createLabel(name: string, afterLabel?: string): Promise<void> {
    if (this.getIndex().labels.has(name)) throw new edits.StoryEditError('nameTaken', name);
    const file = afterLabel ? this.fileOf(afterLabel) : [...this.getIndex().labels.values()].find(e => e.length > 0)?.[0].file ?? 'game/script.rpy';
    await this.change([file], lines => edits.addLabel(lines, name, afterLabel));
  }

  async createMenu(parentLabel: string, choices: string[]): Promise<void> {
    await this.change([this.fileOf(parentLabel)], lines => edits.addMenu(lines, parentLabel, choices));
  }

  async connect(from: string, to: string, edgeType: 'jump' | 'call'): Promise<void> {
    await this.change([this.fileOf(from)], lines => edits.connectLabels(lines, from, to, edgeType));
  }

  async disconnect(from: string, to: string): Promise<void> {
    await this.change([this.fileOf(from)], lines => edits.disconnectLabels(lines, from, to));
  }

  /** Delete labels with their content, and the jumps and calls to them, as one operation. */
  async deleteNodes(names: string[]): Promise<void> {
    const owners = new Map(names.map(n => [n, this.fileOf(n)]));
    const files = new Set<string>();
    for (const entries of this.getIndex().labels.values()) for (const e of entries) files.add(e.file);
    await this.change([...files], (lines, file) => {
      let out = lines;
      for (const name of names) if (owners.get(name) === file) out = edits.removeLabel(out, name);
      for (const name of names) out = edits.removeLinksTo(out, name);
      return out;
    });
  }

  /** Every one-line say statement in the label, as written. */
  async readDialogue(name: string): Promise<string[]> {
    const doc = await vscode.workspace.openTextDocument(this.uri(this.fileOf(name)));
    return edits.readDialogue(doc.getText().split(/\r?\n/), name);
  }

  async editDialogue(name: string, before: string[], after: string[]): Promise<void> {
    await this.change([this.fileOf(name)], lines => edits.writeDialogue(lines, name, before, after));
  }

  /** How many lines a label has, for the question before it is deleted. */
  async lineCount(name: string): Promise<number> {
    const doc = await vscode.workspace.openTextDocument(this.uri(this.fileOf(name)));
    const block = findLabel(doc.getText().split(/\r?\n/), name);
    return block ? block.end - block.start : 0;
  }

  /**
   * Take back the last operation in the files. Refuses, and changes nothing,
   * when one of the files was edited after it. Returns false when there is nothing to undo.
   */
  async undo(): Promise<boolean> { return this.step(this._undo, this._redo, 'before'); }
  async redo(): Promise<boolean> { return this.step(this._redo, this._undo, 'after'); }

  private async step(from: FileChange[][], to: FileChange[][], want: 'before' | 'after'): Promise<boolean> {
    const last = from[from.length - 1];
    if (!last) return false;
    const have = want === 'before' ? 'after' : 'before';
    const edit = new vscode.WorkspaceEdit();
    for (const c of last) {
      const doc = await vscode.workspace.openTextDocument(c.uri);
      if (doc.getText() !== c[have]) throw new edits.StoryEditError('changed', vscode.workspace.asRelativePath(c.uri));
      this.addEdit(edit, doc, c[want]);
    }
    await this.apply(edit);
    from.pop();
    to.push(last);
    return true;
  }

  /** Run a text edit over files, apply it in one go, and remember it for undo. */
  private async change(files: string[], fn: (lines: string[], file: string) => string[]): Promise<void> {
    const edit = new vscode.WorkspaceEdit();
    const changes: FileChange[] = [];
    for (const file of files) {
      const uri = this.uri(file);
      const doc = await vscode.workspace.openTextDocument(uri);
      const before = doc.getText();
      const eol = doc.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
      const after = fn(before.split(/\r?\n/), file).join(eol);
      if (after === before) continue;
      this.addEdit(edit, doc, after);
      changes.push({ uri, before, after });
    }
    if (changes.length === 0) return;
    await this.apply(edit);
    this._undo.push(changes);
    if (this._undo.length > 50) this._undo.shift();
    this._redo = [];
  }

  /** Replace only the part of the document that differs. */
  private addEdit(edit: vscode.WorkspaceEdit, doc: vscode.TextDocument, after: string): void {
    const before = doc.getText();
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let end = 0;
    while (end < before.length - start && end < after.length - start && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
    // Do not cut a CRLF in two: VS Code would move the position.
    while (start > 0 && before[start - 1] === '\r') start--;
    while (end > 0 && before[before.length - end] === '\n' && before[before.length - end - 1] === '\r') end--;
    edit.replace(doc.uri, new vscode.Range(doc.positionAt(start), doc.positionAt(before.length - end)), after.slice(start, after.length - end));
  }

  private async apply(edit: vscode.WorkspaceEdit): Promise<void> {
    if (!(await vscode.workspace.applyEdit(edit))) throw new Error('VS Code did not apply the edit.');
  }

  private fileOf(name: string): string {
    const entry = this.getIndex().labels.get(name)?.[0];
    if (!entry) throw new edits.StoryEditError('noLabel', name);
    return entry.file;
  }

  private uri(file: string): vscode.Uri {
    const ws = vscode.workspace.workspaceFolders?.[0];
    if (!ws) throw new Error('No folder is open.');
    return vscode.Uri.joinPath(ws.uri, file);
  }
}
