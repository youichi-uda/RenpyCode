/**
 * Interactive node editor provider.
 * Replaces the Mermaid-based flow graph with a full visual editor.
 */

import * as vscode from 'vscode';
import { ProjectIndex, RenpyNode, LABEL_REF_COMMANDS } from '../parser/types';
import { EditorNode, EditorEdge, EditorGraph, WebViewMessage } from './node-editor-protocol';
import { autoLayout } from './node-editor-layout';
import { NodeEditorCodegen } from './node-editor-codegen';
import { renderNodeEditorHtml } from './node-editor-html';
import { StoryEditError } from '../edit/story-edits';
import { localize } from '../language/i18n';

export class NodeEditorProvider {
  private _panel?: vscode.WebviewPanel;
  private _currentGraph?: EditorGraph;
  private _codegen: NodeEditorCodegen;
  private _isUpdating = false;
  private _queue: Promise<void> = Promise.resolve();
  private _positions = new Map<string, { x: number; y: number }>();

  constructor(
    private getIndex: () => ProjectIndex,
    private extensionUri: vscode.Uri,
  ) {
    this._codegen = new NodeEditorCodegen(getIndex);
  }

  /**
   * Show or reveal the node editor panel.
   */
  async show(): Promise<void> {
    if (this._panel) {
      this._panel.reveal();
      this.refresh();
      return;
    }

    this._panel = vscode.window.createWebviewPanel(
      'renpyCode.nodeEditor',
      localize('RenPy Code: Story Editor', 'RenPy Code: ストーリーエディタ'),
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    this._panel.onDidDispose(() => { this._panel = undefined; });
    this._panel.webview.onDidReceiveMessage(msg => {
      // One at a time: an edit has to see the text the one before it left.
      this._queue = this._queue.then(() => this.handleMessage(msg)).catch(e => this.showError(e));
    });

    this.refresh();
  }

  /**
   * Rebuild graph from index and send to WebView.
   */
  refresh(): void {
    if (!this._panel) return;

    const graph = this.buildEditorGraph();
    this._currentGraph = graph;
    this._panel.webview.html = renderNodeEditorHtml(graph);
  }

  /**
   * Called when the project index updates (file changes).
   */
  onIndexUpdated(): void {
    if (this._isUpdating || !this._panel) return;

    const graph = this.buildEditorGraph();
    this._currentGraph = graph;
    this._panel.webview.postMessage({ type: 'fullGraph', graph });
  }

  /**
   * Build the editor graph from the project index.
   */
  private buildEditorGraph(): EditorGraph {
    const index = this.getIndex();
    const nodes: EditorNode[] = [];
    const edges: EditorEdge[] = [];
    const edgeSet = new Set<string>();
    const nodeNames = new Set<string>();

    for (const [name, entries] of index.labels) {
      const entry = entries[0];
      const labelNode = entry.node;
      nodeNames.add(name);

      let hasMenu = false;
      let hasReturn = false;
      let dialogueCount = 0;
      const dialoguePreview: string[] = [];
      const choices: { text: string; line: number }[] = [];

      this.walkNodes(labelNode.children, name, edges, edgeSet, choices, (node) => {
        if (node.type === 'menu') hasMenu = true;
        if (node.type === 'command' && node.command === 'return') hasReturn = true;
        if (node.type === 'dialogue') {
          dialogueCount++;
          if (dialoguePreview.length < 3) {
            dialoguePreview.push(`${node.character} "${node.text}"`);
          }
        }
        if (node.type === 'narration') {
          dialogueCount++;
          if (dialoguePreview.length < 3) {
            dialoguePreview.push(`"${node.text}"`);
          }
        }
      });

      // Use saved position or default
      const pos = this._positions.get(name) || { x: 0, y: 0 };

      nodes.push({
        id: name,
        label: name,
        type: hasMenu ? 'choice' : (name === 'start' ? 'start' : 'normal'),
        x: pos.x,
        y: pos.y,
        width: 200,
        height: 80,
        file: entry.file,
        line: entry.node.line,
        hasMenu,
        hasReturn,
        dialogueCount,
        dialoguePreview,
        choices,
        collapsed: false,
      });
    }

    // Build edge lookup sets for O(1) type determination
    const outgoingSet = new Set(edges.map(e => e.from));
    const incomingSet = new Set(edges.map(e => e.to));

    // Determine node types using Set lookups (O(1) per node)
    for (const node of nodes) {
      if (node.type === 'start' || node.type === 'choice') continue;
      if (!incomingSet.has(node.id) && node.id !== 'start') {
        node.type = 'orphan';
      } else if (!outgoingSet.has(node.id) && !node.hasReturn) {
        node.type = 'dead_end';
      }
    }

    // Auto-layout if no saved positions
    const needsLayout = nodes.every(n => n.x === 0 && n.y === 0);
    if (needsLayout && nodes.length > 0) {
      const positions = autoLayout(nodes, edges);
      const nodeMap = new Map(nodes.map(n => [n.id, n]));
      for (const pos of positions) {
        const node = nodeMap.get(pos.id);
        if (node) {
          node.x = pos.x;
          node.y = pos.y;
          this._positions.set(pos.id, { x: pos.x, y: pos.y });
        }
      }
    }

    return { nodes, edges };
  }

  private walkNodes(
    nodes: RenpyNode[],
    currentLabel: string,
    edges: EditorEdge[],
    edgeSet: Set<string>,
    choices: { text: string; line: number }[],
    visitor: (node: RenpyNode) => void,
    currentChoiceIndex?: number,
  ): void {
    for (const node of nodes) {
      visitor(node);

      if (node.type === 'command' && LABEL_REF_COMMANDS.has(node.command) && node.target) {
        const type = node.command === 'call' ? 'call' as const : 'jump' as const;
        const portSuffix = currentChoiceIndex !== undefined ? `:choice${currentChoiceIndex}` : '';
        const key = `${currentLabel}->${node.target}:${type}${portSuffix}`;
        if (!edgeSet.has(key)) {
          edgeSet.add(key);
          edges.push({
            id: key,
            from: currentLabel,
            to: node.target,
            fromPort: currentChoiceIndex !== undefined ? `choice:${currentChoiceIndex}` : 'bottom',
            toPort: 'top',
            type: currentChoiceIndex !== undefined ? 'choice' : type,
            choiceText: currentChoiceIndex !== undefined ? choices[currentChoiceIndex]?.text : undefined,
          });
        }
      }

      if (node.type === 'menu_choice') {
        const choiceIdx = choices.length;
        choices.push({ text: node.text, line: node.line });
        this.walkNodes(node.children, currentLabel, edges, edgeSet, choices, visitor, choiceIdx);
      }

      if (node.children.length > 0 && node.type !== 'menu_choice') {
        this.walkNodes(node.children, currentLabel, edges, edgeSet, choices, visitor, currentChoiceIndex);
      }
    }
  }

  /**
   * Handle messages from the WebView.
   */
  private async handleMessage(msg: WebViewMessage): Promise<void> {
    const ws = vscode.workspace.workspaceFolders?.[0];

    switch (msg.type) {
      case 'navigate': {
        if (!ws) return;
        const uri = vscode.Uri.joinPath(ws.uri, msg.file);
        const doc = await vscode.workspace.openTextDocument(uri);
        await vscode.window.showTextDocument(doc, {
          selection: new vscode.Range(msg.line, 0, msg.line, 0),
          viewColumn: vscode.ViewColumn.Beside,
        });
        break;
      }

      case 'warp': {
        if (!ws) return;
        const uri = vscode.Uri.joinPath(ws.uri, msg.file);
        const doc = await vscode.workspace.openTextDocument(uri);
        const line = doc.lineAt(msg.line);
        const relPath = msg.file.replace(/^game\//, '');
        const spec = `${relPath}:${msg.line + 1}`;
        vscode.commands.executeCommand('renpyCode.warpToLabel', spec);
        break;
      }

      case 'createLabel':
        await this.edit(() => this._codegen.createLabel(msg.name, msg.afterLabel));
        break;

      case 'createMenu':
        await this.edit(() => this._codegen.createMenu(msg.parentLabel, msg.choices));
        break;

      case 'connect':
        await this.edit(() => this._codegen.connect(msg.from, msg.to, msg.edgeType));
        break;

      case 'disconnect':
        await this.edit(() => this._codegen.disconnect(msg.from, msg.to));
        break;

      case 'deleteNodes': {
        if (msg.nodeIds.length === 0 || !(await this.confirmDelete(msg.nodeIds))) return;
        // The places stay known: Ctrl+Z puts the labels back where they were.
        await this.edit(() => this._codegen.deleteNodes(msg.nodeIds));
        break;
      }

      case 'requestDialogue': {
        try {
          const lines = await this._codegen.readDialogue(msg.nodeId);
          this._panel?.webview.postMessage({ type: 'dialogue', nodeId: msg.nodeId, lines });
        } catch (e) {
          this.showError(e);
        }
        break;
      }

      case 'editDialogue':
        await this.edit(() => this._codegen.editDialogue(msg.nodeId, msg.before, msg.lines));
        break;

      case 'renameLabel': {
        vscode.commands.executeCommand('renpyCode.renameSymbol');
        break;
      }

      case 'moveNodes': {
        for (const pos of msg.positions) {
          this._positions.set(pos.id, { x: pos.x, y: pos.y });
          const node = this._currentGraph?.nodes.find(n => n.id === pos.id);
          if (node) { node.x = pos.x; node.y = pos.y; }
        }
        break;
      }

      case 'requestAutoLayout': {
        if (!this._currentGraph) return;
        const positions = autoLayout(this._currentGraph.nodes, this._currentGraph.edges);
        for (const pos of positions) {
          this._positions.set(pos.id, { x: pos.x, y: pos.y });
        }
        this._panel?.webview.postMessage({ type: 'layoutResult', positions });
        break;
      }

      case 'requestRefresh': {
        this.onIndexUpdated();
        break;
      }

      case 'undo':
        await this.edit(() => this._codegen.undo());
        break;

      case 'redo':
        await this.edit(() => this._codegen.redo());
        break;
    }
  }

  /** Run one operation, redraw, and tell the user when it could not be done. */
  private async edit(operation: () => Promise<unknown>): Promise<void> {
    this._isUpdating = true;
    try {
      await operation();
    } catch (e) {
      this.showError(e);
    } finally {
      this._isUpdating = false;
      // Refresh after a delay to let the indexer catch up
      setTimeout(() => this.onIndexUpdated(), 500);
    }
  }

  private async confirmDelete(names: string[]): Promise<boolean> {
    let lines = 0;
    try {
      for (const name of names) lines += await this._codegen.lineCount(name);
    } catch (e) {
      this.showError(e);
      return false;
    }
    const button = localize('Delete', '削除');
    const list = names.length > 5 ? `${names.slice(0, 5).join(', ')}, …` : names.join(', ');
    const answer = await vscode.window.showWarningMessage(
      names.length === 1
        ? localize(`Delete the label "${list}"?`, `ラベル「${list}」を削除しますか？`)
        : localize(`Delete ${names.length} labels? (${list})`, `${names.length} 個のラベルを削除しますか？（${list}）`),
      {
        modal: true,
        detail: localize(
          `This removes ${lines} lines of script, and the jumps and calls to it. Ctrl+Z in the Story Editor brings them back.`,
          `スクリプト ${lines} 行と、ここへの jump・call を消します。ストーリーエディタの Ctrl+Z で戻せます。`,
        ),
      },
      button,
    );
    // The question took the keyboard; Ctrl+Z has to reach the editor again.
    this._panel?.reveal();
    return answer === button;
  }

  private showError(e: unknown): void {
    let message = e instanceof Error ? e.message : String(e);
    if (e instanceof StoryEditError) {
      const d = e.detail;
      message = {
        noLabel: localize(`The label "${d}" was not found in its file.`, `ラベル「${d}」がファイルに見つかりません。`),
        badName: localize(`"${d}" cannot be used as a label name.`, `「${d}」はラベル名に使えません。`),
        nameTaken: localize(`There is already a label named "${d}".`, `「${d}」というラベルはすでにあります。`),
        changed: localize(`"${d}" was changed in the meantime. Nothing was edited; please try again.`, `「${d}」はその後に変更されています。何も書き換えていません。もう一度お試しください。`),
        notDialogue: localize(`This is not a dialogue line: ${d}  (write: speaker "text", or "text")`, `セリフの行ではありません: ${d}（書き方: 話者 "本文" または "本文"）`),
      }[e.code];
    }
    vscode.window.showErrorMessage(localize(`Story Editor: ${message}`, `ストーリーエディタ: ${message}`));
  }

  dispose(): void {
    this._panel?.dispose();
  }
}
