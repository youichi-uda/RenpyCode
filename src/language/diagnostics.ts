/**
 * Ren'Py diagnostics provider.
 * Real-time linting for undefined labels, characters, invalid jumps, mixed indentation.
 */

import * as vscode from 'vscode';
import { ProjectIndex, RenpyNode, CommandNode, DialogueNode, NodeType, LABEL_REF_COMMANDS } from '../parser/types';
import { Parser } from '../parser/parser';
import { localize } from './i18n';

/**
 * Check if an asset file path exists in the indexed set,
 * handling path separator differences (Windows backslash vs forward slash),
 * case-insensitive matching, and game/ prefix variations.
 */
function hasAssetFile(filePath: string, assetFiles: Set<string>): boolean {
  const normalized = filePath.replace(/\\/g, '/').toLowerCase();
  for (const asset of assetFiles) {
    const normalizedAsset = asset.replace(/\\/g, '/').toLowerCase();
    if (normalizedAsset === normalized) return true;
    // Try stripping game/ prefix from the indexed asset
    if (normalizedAsset.startsWith('game/') && normalizedAsset.slice(5) === normalized) return true;
    // Try adding game/ prefix to the script path
    if (normalizedAsset === 'game/' + normalized) return true;
  }
  return false;
}

export interface DiagnosticsConfig {
  enable: boolean;
  undefinedLabel: boolean;
  undefinedCharacter: boolean;
  invalidJump: boolean;
  indentation: boolean;
  unusedLabel: boolean;
  missingResource: boolean;
  unreachableCode: boolean;
}

export class RenpyDiagnosticsProvider {
  readonly collection: vscode.DiagnosticCollection;
  private parser: Parser;

  constructor(
    private getIndex: () => ProjectIndex,
    private getConfig: () => DiagnosticsConfig,
  ) {
    this.collection = vscode.languages.createDiagnosticCollection('renpy');
    this.parser = new Parser('');
  }

  /**
   * Analyze a document and publish diagnostics.
   */
  analyzeDocument(document: vscode.TextDocument): void {
    const config = this.getConfig();
    if (!config.enable) {
      this.collection.delete(document.uri);
      return;
    }

    const fileName = vscode.workspace.asRelativePath(document.uri);
    this.parser = new Parser(fileName);
    const parsed = this.parser.parse(document.getText());
    const index = this.getIndex();
    const diagnostics: vscode.Diagnostic[] = [];

    // Report parse errors (filter indentation warnings if disabled)
    for (const error of parsed.errors) {
      if (!config.indentation && error.message.includes('indentation')) continue;

      const range = new vscode.Range(
        error.range.start.line, error.range.start.column,
        error.range.end.line, error.range.end.column,
      );
      const severity = error.severity === 'error' ? vscode.DiagnosticSeverity.Error
        : error.severity === 'warning' ? vscode.DiagnosticSeverity.Warning
        : vscode.DiagnosticSeverity.Information;
      diagnostics.push(new vscode.Diagnostic(range, error.message, severity));
    }

    // Walk AST for semantic diagnostics
    this.checkNodes(parsed.nodes, index, config, diagnostics, false);

    // ── Unused label check (project-wide) ──
    if (config.unusedLabel) {
      // Collect all label references across the whole project
      const referencedLabels = new Set<string>();
      for (const [, parsedFile] of index.files) {
        this.collectLabelRefs(parsedFile.nodes, referencedLabels);
      }

      // Check labels in the current file
      for (const [, labelNode] of parsed.labels) {
        const name = labelNode.name;
        if (name.startsWith('_')) continue;
        if (RenpyDiagnosticsProvider.SPECIAL_LABELS.has(name)) continue;
        if (referencedLabels.has(name)) continue;

        const range = new vscode.Range(
          labelNode.nameRange.start.line, labelNode.nameRange.start.column,
          labelNode.nameRange.end.line, labelNode.nameRange.end.column,
        );
        diagnostics.push(new vscode.Diagnostic(
          range,
          localize(
            `Label '${name}' is never referenced by jump or call`,
            `ラベル '${name}' はjump/callで参照されていません`,
          ),
          vscode.DiagnosticSeverity.Hint,
        ));
      }
    }

    this.collection.set(document.uri, diagnostics);
  }

  /** Node types where dialogue-like lines are actually properties/commands, not real dialogue. */
  private static readonly NON_DIALOGUE_CONTEXTS: ReadonlySet<NodeType> = new Set([
    'screen', 'style_def', 'testcase', 'init_block', 'python_block', 'transform_def', 'image_def', 'translate',
  ]);

  /** Ren'Py special labels that should not trigger unused-label warnings. */
  private static readonly SPECIAL_LABELS: ReadonlySet<string> = new Set([
    'start', 'main_menu', 'splashscreen', 'before_main_menu', 'after_load', 'after_warp',
  ]);

  /** Names that should never trigger an undefined-character warning (built-in narrators & keywords). */
  private static readonly SKIP_CHAR_NAMES: ReadonlySet<string> = new Set([
    'narrator', 'extend', 'centered', 'nvl_narrator', 'voice_sustain',
    'if', 'elif', 'else', 'for', 'while', 'pass', 'return',
    'menu', 'jump', 'call', 'show', 'scene', 'hide', 'with',
    'play', 'stop', 'queue', 'python', 'init', 'define', 'default',
    'label', 'screen', 'image', 'transform', 'style', 'translate',
    'window', 'voice', 'testcase',
  ]);

  private checkNodes(
    nodes: RenpyNode[],
    index: ProjectIndex,
    config: DiagnosticsConfig,
    diagnostics: vscode.Diagnostic[],
    inNonDialogueContext: boolean,
  ): void {
    let afterTerminator: string | null = null;

    for (const node of nodes) {
      // ── Unreachable code detection ──
      if (config.unreachableCode && afterTerminator !== null) {
        if (node.type !== 'comment' && node.type !== 'blank') {
          const range = new vscode.Range(node.line, 0, node.line, node.raw.length);
          diagnostics.push(new vscode.Diagnostic(
            range,
            localize(
              `Unreachable code after '${afterTerminator}'`,
              `'${afterTerminator}' の後の到達不能コード`,
            ),
            vscode.DiagnosticSeverity.Hint,
          ));
          afterTerminator = null;
        }
      } else {
        afterTerminator = null;
      }

      // Track jump/return for unreachable code
      if (node.type === 'command' && (node.command === 'jump' || node.command === 'return')) {
        afterTerminator = node.command;
      }

      // ── Undefined label (jump/call to non-existent label) ──
      if (config.undefinedLabel && node.type === 'command' && LABEL_REF_COMMANDS.has(node.command)) {
        const target = node.target;
        if (target && !target.includes('expression') && !index.labels.has(target)) {
          const range = node.targetRange
            ? new vscode.Range(
                node.targetRange.start.line, node.targetRange.start.column,
                node.targetRange.end.line, node.targetRange.end.column,
              )
            : new vscode.Range(node.line, 0, node.line, node.raw.length);

          diagnostics.push(new vscode.Diagnostic(
            range,
            localize(
              `Undefined label '${target}'`,
              `未定義のラベル '${target}'`,
            ),
            vscode.DiagnosticSeverity.Warning,
          ));
        }
      }

      // ── Missing resource detection ──
      if (config.missingResource && node.type === 'command') {
        const cmd = node.command;
        if ((cmd === 'scene' || cmd === 'show') && node.target) {
          const imageTag = node.target.split(/\s+/)[0];
          // Check both the full image name and the tag (first word).
          // Ren'Py indexes images by full name (e.g., "eileen happy"),
          // so we need to check if any indexed image shares the same tag.
          const hasImage = index.images.has(node.target)
            || index.images.has(imageTag)
            || Array.from(index.images.keys()).some(k => k.split(/\s+/)[0] === imageTag);
          if (imageTag && !hasImage) {
            const range = node.targetRange
              ? new vscode.Range(
                  node.targetRange.start.line, node.targetRange.start.column,
                  node.targetRange.end.line, node.targetRange.end.column,
                )
              : new vscode.Range(node.line, 0, node.line, node.raw.length);
            diagnostics.push(new vscode.Diagnostic(
              range,
              localize(
                `Image '${imageTag}' is not defined`,
                `画像 '${imageTag}' は定義されていません`,
              ),
              vscode.DiagnosticSeverity.Warning,
            ));
          }
        }

        if (cmd === 'play' || cmd === 'queue' || cmd === 'voice') {
          const match = node.raw.match(/"([^"]+)"|'([^']+)'/);
          if (match) {
            const filePath = match[1] || match[2];
            if (filePath && !hasAssetFile(filePath, index.assetFiles)) {
              const range = new vscode.Range(node.line, 0, node.line, node.raw.length);
              diagnostics.push(new vscode.Diagnostic(
                range,
                localize(
                  `Resource file '${filePath}' not found`,
                  `リソースファイル '${filePath}' が見つかりません`,
                ),
                vscode.DiagnosticSeverity.Warning,
              ));
            }
          }
        }
      }

      // ── Undefined character (dialogue with unknown variable) ──
      // Skip inside screens, styles, testcases, etc. where "word string" is a property, not dialogue
      if (config.undefinedCharacter && node.type === 'dialogue' && !inNonDialogueContext) {
        const char = node.character;
        if (!index.characters.has(char) && !index.variables.has(char)
            && !RenpyDiagnosticsProvider.SKIP_CHAR_NAMES.has(char)) {
          diagnostics.push(new vscode.Diagnostic(
            new vscode.Range(
              node.characterRange.start.line, node.characterRange.start.column,
              node.characterRange.end.line, node.characterRange.end.column,
            ),
            localize(
              `Undefined character '${char}' — did you forget to define it?`,
              `未定義のキャラクター '${char}' — defineを忘れていませんか？`,
            ),
            vscode.DiagnosticSeverity.Warning,
          ));
        }
      }

      // Recurse into children — once inside a non-dialogue context, stay in it
      if (node.children.length > 0) {
        const childContext = inNonDialogueContext || RenpyDiagnosticsProvider.NON_DIALOGUE_CONTEXTS.has(node.type);
        this.checkNodes(node.children, index, config, diagnostics, childContext);
      }
    }
  }

  /**
   * Recursively collect all label references (jump/call targets) from AST nodes.
   */
  private collectLabelRefs(nodes: RenpyNode[], refs: Set<string>): void {
    for (const node of nodes) {
      if (node.type === 'command' && LABEL_REF_COMMANDS.has(node.command) && node.target) {
        refs.add(node.target);
      }
      if (node.children.length > 0) {
        this.collectLabelRefs(node.children, refs);
      }
    }
  }

  dispose(): void {
    this.collection.dispose();
  }
}
