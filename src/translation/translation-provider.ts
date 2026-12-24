/**
 * Ren'Py translation dashboard provider (Pro feature).
 * Shows translation completion rates, generates missing translation stubs.
 */

import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { Dialogue, findDialogue, translatedIds } from '../edit/translate-id';
import { localize } from '../language/i18n';

type DialogueLine = Dialogue & { file: string };

interface GenerationResult { generated: number; repaired: number; skipped: number }

interface LanguageStats {
  language: string;
  translated: number;
  total: number;
  percentage: number;
  files: string[];  // relative paths of translation .rpy files
}

/** What the last stub generation did to each file, for undo. */
interface GenerationSnapshot {
  /** Absolute path → text before (null = the file did not exist) and after. */
  files: Map<string, { before: string | null; after: string }>;
}

export class TranslationProvider {
  private _panel?: vscode.WebviewPanel;
  /** Per-language snapshots for undo. */
  private _snapshots = new Map<string, GenerationSnapshot>();

  async show(): Promise<void> {
    if (this._panel) {
      this._panel.reveal();
      return;
    }

    this._panel = vscode.window.createWebviewPanel(
      'renpyCode.translation',
      localize('RenPy Code: Translation Dashboard', 'RenPy Code: 翻訳ダッシュボード'),
      vscode.ViewColumn.One,
      { enableScripts: true, retainContextWhenHidden: true },
    );

    this._panel.onDidDispose(() => { this._panel = undefined; });
    this._panel.webview.onDidReceiveMessage(msg => this.handleMessage(msg));

    await this.refresh();
  }

  private async refresh(): Promise<void> {
    if (!this._panel) return;
    const sourceDialogue = await this.collectSourceDialogue();
    const stats = await this.analyzeTranslations(sourceDialogue);
    this._panel.webview.html = this.renderHtml(stats, sourceDialogue.length);
  }

  /**
   * Collect all dialogue lines from source .rpy files.
   */
  private async collectSourceDialogue(): Promise<DialogueLine[]> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return [];

    const sourceFiles = await vscode.workspace.findFiles('game/**/*.rpy', '{**/tl/**,**/_mcp/**}');
    sourceFiles.sort((a, b) => (a.fsPath < b.fsPath ? -1 : 1));
    const dialogue: DialogueLine[] = [];
    const used = new Set<string>();

    for (const file of sourceFiles) {
      try {
        const content = fs.readFileSync(file.fsPath, 'utf-8');
        const relPath = vscode.workspace.asRelativePath(file, false);
        for (const d of findDialogue(content, used)) dialogue.push({ ...d, file: relPath });
      } catch { /* ignore */ }
    }

    return dialogue;
  }

  /**
   * The identifiers that have a translate block in a language's files.
   */
  private async collectTranslatedIds(language: string): Promise<Set<string>> {
    const ids = new Set<string>();
    for (const file of await this.languageFiles(language)) {
      try {
        for (const id of translatedIds(fs.readFileSync(file.fsPath, 'utf-8'), language)) ids.add(id);
      } catch { /* ignore */ }
    }
    return ids;
  }

  private async languageFiles(language: string): Promise<vscode.Uri[]> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return [];
    const langDir = path.join(workspaceFolder.uri.fsPath, 'game', 'tl', language);
    if (!fs.existsSync(langDir)) return [];
    return vscode.workspace.findFiles(new vscode.RelativePattern(langDir, '**/*.rpy'));
  }

  /**
   * Analyze translation completeness.
   */
  private async analyzeTranslations(sourceDialogue: DialogueLine[]): Promise<LanguageStats[]> {
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return [];

    const tlDir = path.join(workspaceFolder.uri.fsPath, 'game', 'tl');
    if (!fs.existsSync(tlDir)) return [];

    const total = sourceDialogue.length || 1;
    const languages: LanguageStats[] = [];
    const entries = fs.readdirSync(tlDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === 'None') continue;

      const translated = await this.collectTranslatedIds(entry.name);
      const coveredCount = sourceDialogue.filter(d => d.id !== undefined && translated.has(d.id)).length;

      // Collect translation file paths
      const tlFiles = (await this.languageFiles(entry.name)).map(f => vscode.workspace.asRelativePath(f));
      tlFiles.sort();

      languages.push({
        language: entry.name,
        translated: coveredCount,
        total: sourceDialogue.length,
        percentage: Math.round((coveredCount / total) * 100),
        files: tlFiles,
      });
    }

    return languages.sort((a, b) => b.percentage - a.percentage);
  }

  /**
   * Generate translation stubs for missing dialogue. A stub starts with the
   * original text, like the ones Ren'Py writes, so the game never shows an empty line.
   */
  private async generateStubs(language: string): Promise<GenerationResult> {
    const result: GenerationResult = { generated: 0, repaired: 0, skipped: 0 };
    const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
    if (!workspaceFolder) return result;

    const translated = await this.collectTranslatedIds(language);
    let missing = (await this.collectSourceDialogue()).filter(d => !(d.id !== undefined && translated.has(d.id)));
    result.skipped = missing.filter(d => d.id === undefined).length;
    missing = missing.filter(d => d.id !== undefined);
    if (missing.length === 0) return result;

    // Texts of the files as they will be. Nothing is written until all is ready.
    const texts = new Map<string, { before: string | null; after: string }>();
    const load = (file: string) => {
      let t = texts.get(file);
      if (!t) {
        const before = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
        t = { before, after: before ?? '' };
        texts.set(file, t);
      }
      return t;
    };

    // Up to 1.2.8 the stubs had identifiers the game does not know, so what was
    // translated in them was never shown. Give those blocks the right one.
    const oldBlocks = new Map<string, string>();
    for (const file of await this.languageFiles(language)) {
      for (const id of translatedIds(fs.readFileSync(file.fsPath, 'utf-8'), language)) oldBlocks.set(id, file.fsPath);
    }
    const left: DialogueLine[] = [];
    for (const d of missing) {
      const file = d.oldId ? oldBlocks.get(d.oldId) : undefined;
      const t = file ? load(file) : undefined;
      const header = new RegExp(`^([ \\t]*translate\\s+${language}\\s+)${d.oldId}(?=\\s*:)`, 'mu');
      if (t && header.test(t.after)) {
        t.after = t.after.replace(header, `$1${d.id}`);
        result.repaired++;
      } else {
        left.push(d);
      }
    }

    const langDir = path.join(workspaceFolder.uri.fsPath, 'game', 'tl', language);
    for (const d of left) {
      // tl/<language>/ mirrors the game folder, as in Ren'Py: two script.rpy do not meet.
      const t = load(path.join(langDir, ...d.file.replace(/^game\//, '').split('/')));
      if (t.after === '') t.after = `# TODO: ${language} translation for ${d.file}\n\n`;
      else if (!t.after.endsWith('\n\n')) t.after += t.after.endsWith('\n') ? '\n' : '\n\n';
      t.after += `# ${d.file}:${d.line + 1}\ntranslate ${language} ${d.id}:\n\n`
        + d.code.map(c => `    # ${c}\n`).join('')
        + d.code.map(c => `    ${c}\n`).join('') + '\n';
      result.generated++;
    }

    const dirty = vscode.workspace.textDocuments.filter(doc => doc.isDirty && texts.has(doc.uri.fsPath));
    if (dirty.length > 0) {
      throw new Error(localize(
        `Save these files first: ${dirty.map(d => vscode.workspace.asRelativePath(d.uri)).join(', ')}`,
        `先にこのファイルを保存してください: ${dirty.map(d => vscode.workspace.asRelativePath(d.uri)).join(', ')}`,
      ));
    }
    for (const [file, t] of texts) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, t.after, 'utf-8');
    }
    this._snapshots.set(language, { files: texts });
    return result;
  }

  /**
   * Undo the last stub generation. A file that was changed after it, by the
   * translator, is left as it is. Returns the files that were left.
   */
  private undoGenerate(language: string): string[] {
    const snapshot = this._snapshots.get(language);
    if (!snapshot) return [];
    const kept: string[] = [];

    for (const [file, { before, after }] of snapshot.files) {
      const dirty = vscode.workspace.textDocuments.some(d => d.isDirty && d.uri.fsPath === file);
      const now = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8') : null;
      if (dirty || now !== after) {
        if (now !== before) kept.push(vscode.workspace.asRelativePath(file));
      } else if (before === null) {
        fs.unlinkSync(file);
      } else {
        fs.writeFileSync(file, before, 'utf-8');
      }
    }

    this._snapshots.delete(language);
    return kept;
  }

  private async handleMessage(msg: { command: string; language?: string; path?: string }): Promise<void> {
    if (msg.command === 'openFile' && msg.path) {
      const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
      if (workspaceFolder) {
        const fileUri = vscode.Uri.joinPath(workspaceFolder.uri, msg.path);
        await vscode.commands.executeCommand('vscode.open', fileUri);
      }
      return;
    }
    if (msg.command === 'undoGenerate' && msg.language) {
      const kept = this.undoGenerate(msg.language);
      if (kept.length > 0) {
        vscode.window.showWarningMessage(localize(
          `These files were edited after the stubs were generated, so they were left as they are: ${kept.join(', ')}`,
          `スタブの生成後に編集されているため、次のファイルはそのまま残しました: ${kept.join(', ')}`,
        ));
      } else {
        vscode.window.showInformationMessage(
          vscode.l10n.t('Stub generation for {0} reverted.', msg.language),
        );
      }
      await this.refresh();
      return;
    }
    if (msg.command === 'generateStubs' && msg.language) {
      await vscode.window.withProgress(
        {
          location: vscode.ProgressLocation.Notification,
          title: vscode.l10n.t('Generating translation stubs for {0}...', msg.language),
        },
        async () => {
          let result: GenerationResult;
          try {
            result = await this.generateStubs(msg.language!);
          } catch (e) {
            vscode.window.showErrorMessage(e instanceof Error ? e.message : String(e));
            return;
          }
          if (result.generated > 0) {
            vscode.window.showInformationMessage(
              vscode.l10n.t('{0} translation stubs generated for {1}.', result.generated, msg.language!),
            );
          }
          if (result.repaired > 0) {
            vscode.window.showInformationMessage(localize(
              `${result.repaired} stubs from an older version of RenPy Code had identifiers Ren'Py does not use. They were corrected; your translations in them now appear in the game.`,
              `古い版の RenPy Code が作ったスタブ ${result.repaired} 件の識別子が Ren'Py の物と違っていたため、直しました。書いてあった訳がゲームに出るようになります。`,
            ));
          }
          if (result.skipped > 0) {
            vscode.window.showWarningMessage(localize(
              `${result.skipped} lines have arguments this dashboard cannot handle. Use "Generate Translations" in the Ren'Py launcher for them.`,
              `引数付きなどの ${result.skipped} 行は、ここでは作れません。Ren'Py ランチャーの「翻訳を生成」を使ってください。`,
            ));
          }
          if (result.generated + result.repaired + result.skipped === 0) {
            vscode.window.showInformationMessage(
              vscode.l10n.t('No missing translations found for {0}.', msg.language!),
            );
          }
          await this.refresh();
        },
      );
    }
  }

  private renderHtml(stats: LanguageStats[], totalDialogue: number): string {
    return `<!DOCTYPE html>
<html>
<head>
<style>
  body { padding: 16px; font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-editor-background); }
  h2 { font-size: 14px; }
  .total-info { font-size: 12px; color: var(--vscode-descriptionForeground); margin-bottom: 16px; }
  .lang-card { background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px; padding: 12px; margin-bottom: 12px; }
  .lang-header { display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px; }
  .lang-name { font-weight: bold; font-size: 14px; }
  .lang-pct { font-size: 20px; font-weight: bold; color: var(--vscode-foreground); }
  .progress-bar { height: 8px; background: var(--vscode-editor-background); border: 1px solid var(--vscode-panel-border); border-radius: 4px; overflow: hidden; }
  .progress-fill { height: 100%; border-radius: 4px; transition: width 0.3s; }
  .pct-high { background: #4CAF50; }
  .pct-med { background: #FF9800; }
  .pct-low { background: #f44336; }
  .stats-row { display: flex; gap: 16px; margin-top: 8px; font-size: 12px; color: var(--vscode-descriptionForeground); align-items: center; }
  .btn { padding: 4px 12px; background: var(--vscode-button-background); color: var(--vscode-button-foreground); border: none; border-radius: 3px; cursor: pointer; font-size: 11px; }
  .btn:hover { background: var(--vscode-button-hoverBackground); }
  .btn-undo { background: #d32f2f; color: #fff; }
  .btn-undo:hover { background: #b71c1c; }
  .file-list { margin-top: 8px; padding: 0; list-style: none; }
  .file-list li { font-size: 11px; padding: 2px 0; }
  .file-link { color: var(--vscode-textLink-foreground); cursor: pointer; text-decoration: none; }
  .file-link:hover { text-decoration: underline; }
  .file-toggle { font-size: 11px; color: var(--vscode-textLink-foreground); cursor: pointer; background: none; border: none; padding: 0; }
  .file-toggle:hover { text-decoration: underline; }
  .no-langs { text-align: center; padding: 40px; color: var(--vscode-descriptionForeground); }
</style>
</head>
<body>
  <h2>${localize('Translation Dashboard', '翻訳ダッシュボード')}</h2>
  <div class="total-info">${localize(
    `${totalDialogue} translatable dialogue lines detected`,
    `${totalDialogue} 件の翻訳対象テキストを検出`,
  )}</div>

  ${stats.length === 0 ? `<div class="no-langs">
    <p>${localize('No translations found.', '翻訳が見つかりません。')}</p>
    <p style="font-size:12px">${localize(
      'Translations should be in <code>game/tl/&lt;language&gt;/</code>',
      '翻訳は <code>game/tl/&lt;language&gt;/</code> に配置してください',
    )}</p>
  </div>` : ''}

  ${stats.map(s => {
    const pctClass = s.percentage >= 80 ? 'pct-high' : s.percentage >= 40 ? 'pct-med' : 'pct-low';
    const missing = s.total - s.translated;
    return `<div class="lang-card">
      <div class="lang-header">
        <span class="lang-name">${s.language}</span>
        <span class="lang-pct">${s.percentage}%</span>
      </div>
      <div class="progress-bar"><div class="progress-fill ${pctClass}" style="width:${s.percentage}%"></div></div>
      <div class="stats-row">
        <span>${s.translated} / ${s.total} ${localize('strings', '件')}</span>
        ${missing > 0 ? `<span>${missing} ${localize('missing', '件不足')}</span>` : ''}
        ${this._snapshots.has(s.language)
          ? `<button class="btn btn-undo" onclick="undoGenerate('${s.language}')">${localize('Undo Generate', '生成を元に戻す')}</button>`
          : missing > 0 ? `<button class="btn" onclick="generate('${s.language}')">${localize(`Generate ${missing} Stubs`, `${missing} 件のスタブを生成`)}</button>` : ''}
      </div>
      ${s.files.length > 0 ? `<button class="file-toggle" onclick="toggleFiles('${s.language}')">${s.files.length} ${localize('translation files', '翻訳ファイル')} ▸</button>
      <ul class="file-list" id="files-${s.language}" style="display:none">
        ${s.files.map(f => {
          const basename = f.replace(/^.*[/\\]/, '');
          const escaped = f.replace(/\\/g, '/');
          return `<li><a class="file-link" onclick="openFile('${escaped}')">${basename}</a></li>`;
        }).join('\n        ')}
      </ul>` : ''}
    </div>`;
  }).join('\n')}

  <script>
    const vscode = acquireVsCodeApi();
    function generate(lang) {
      vscode.postMessage({ command: 'generateStubs', language: lang });
    }
    function undoGenerate(lang) {
      vscode.postMessage({ command: 'undoGenerate', language: lang });
    }
    function openFile(filePath) {
      vscode.postMessage({ command: 'openFile', path: filePath });
    }
    function toggleFiles(lang) {
      const list = document.getElementById('files-' + lang);
      const btn = list.previousElementSibling;
      if (list.style.display === 'none') {
        list.style.display = '';
        btn.textContent = btn.textContent.replace('▸', '▾');
      } else {
        list.style.display = 'none';
        btn.textContent = btn.textContent.replace('▾', '▸');
      }
    }
  </script>
</body>
</html>`;
  }

  dispose(): void {
    this._panel?.dispose();
  }
}
