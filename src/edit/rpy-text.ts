/**
 * Text-level helpers for editing .rpy files.
 *
 * Every function works on the text the user has right now, never on line
 * numbers remembered from an earlier index, and knows about strings and
 * brackets that run over several lines.
 */

/**
 * For each line: true when it starts inside a string or bracket opened on an
 * earlier line, so it is not the start of a statement.
 */
export function continuationLines(lines: string[]): boolean[] {
  const result: boolean[] = new Array(lines.length).fill(false);
  let quote = '';
  let depth = 0;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    result[i] = quote !== '' || depth > 0;

    for (let c = 0; c < line.length; c++) {
      const ch = line[c];
      if (quote) {
        if (ch === '\\') { c++; continue; }
        if (line.startsWith(quote, c)) {
          c += quote.length - 1;
          quote = '';
        }
        continue;
      }
      if (ch === '#') break;
      if (ch === '"' || ch === "'" || ch === '`') {
        const triple = ch.repeat(3);
        quote = line.startsWith(triple, c) ? triple : ch;
        c += quote.length - 1;
        continue;
      }
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if ((ch === ')' || ch === ']' || ch === '}') && depth > 0) depth--;
    }

    // An ordinary string may run over several lines, but only when it is closed
    // later on. Otherwise it is a typo, and must not swallow the rest of the file.
    if (quote.length === 1 && !lines.slice(i + 1).some(l => l.includes(quote))) quote = '';
  }
  return result;
}

export function indentOf(line: string): number {
  return line.length - line.trimStart().length;
}

/** True for a line that is empty or holds only a comment. */
export function isFiller(line: string): boolean {
  const t = line.trim();
  return t === '' || t.startsWith('#');
}

export interface LabelBlock {
  /** Line of the `label` statement. */
  start: number;
  /** Line after the last statement in the label. */
  end: number;
  indent: number;
  /** Indentation of the statements in the label. */
  bodyIndent: string;
}

export function isLabelName(name: string): boolean {
  return /^[\p{L}_][\p{L}\p{N}_]*(\.[\p{L}_][\p{L}\p{N}_]*)?$/u.test(name);
}

/** Find a label and everything indented under it. */
export function findLabel(lines: string[], name: string, cont = continuationLines(lines)): LabelBlock | undefined {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const header = new RegExp(`^\\s*label\\s+${escaped}(?![\\p{L}\\p{N}_.])`, 'u');
  const start = lines.findIndex((l, i) => !cont[i] && header.test(l));
  if (start < 0) return undefined;

  const indent = indentOf(lines[start]);
  let end = start + 1;
  let bodyIndent = '';
  for (let i = start + 1; i < lines.length; i++) {
    if (cont[i]) { end = i + 1; continue; }
    if (isFiller(lines[i])) continue;
    if (indentOf(lines[i]) <= indent) break;
    if (!bodyIndent) bodyIndent = lines[i].slice(0, indentOf(lines[i]));
    end = i + 1;
  }
  return { start, end, indent, bodyIndent: bodyIndent || ' '.repeat(indent + 4) };
}

/** Line after the statement that starts at `line`, including its block. */
export function statementEnd(lines: string[], line: number, cont = continuationLines(lines)): number {
  let end = line + 1;
  while (end < lines.length && cont[end]) end++;
  return end;
}

/** True when `line` is the only statement in its block. */
export function isOnlyStatement(lines: string[], line: number, cont = continuationLines(lines)): boolean {
  const indent = indentOf(lines[line]);
  for (let i = line - 1; i >= 0; i--) {
    if (cont[i] || isFiller(lines[i])) continue;
    if (indentOf(lines[i]) >= indent) return false;
    break;
  }
  for (let i = statementEnd(lines, line, cont); i < lines.length; i++) {
    if (cont[i] || isFiller(lines[i])) continue;
    return indentOf(lines[i]) < indent;
  }
  return true;
}

/** Quote text as a Ren'Py string. */
export function quoteText(text: string): string {
  return `"${text.replace(/\\(?!["'\\n ])/g, '\\\\').replace(/(^|[^\\])((?:\\\\)*)"/g, '$1$2\\"').replace(/(^|[^\\])((?:\\\\)*)"/g, '$1$2\\"')}"`;
}

/** First words of statements that can be followed by a string but are not dialogue. */
const NOT_A_SPEAKER = new Set([
  'add', 'at', 'bar', 'button', 'call', 'camera', 'default', 'define', 'elif', 'else', 'image', 'if', 'imagebutton',
  'init', 'input', 'jump', 'key', 'label', 'menu', 'new', 'nvl', 'old', 'on', 'pass', 'pause', 'play', 'python',
  'queue', 'return', 'rpy', 'scene', 'screen', 'show', 'hide', 'stop', 'style', 'sustain', 'testcase', 'text',
  'textbutton', 'transform', 'translate', 'use', 'voice', 'while', 'window', 'with', 'for', 'in', 'not', 'and', 'or',
]);

const SAY = /^((?:[^\W\d][\w.]*)(?:\s+[-@\w]+)*\s+)?("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(?:\s*\([^#]*\))?(?:\s+(?:nointeract|id\s+\w+|with\s+[^#:]+?))*\s*(#.*)?$/;

/** True for a say statement written on one line: `e happy "Hi" with dissolve`. */
export function isSayLine(line: string): boolean {
  const t = line.trim();
  const m = t.match(SAY);
  return !!m && !(m[1] && NOT_A_SPEAKER.has(m[1].trim().split(/\s+/)[0]));
}

export interface SayLine { line: number; text: string }

/** The one-line say statements in a label, in order. */
export function sayLines(lines: string[], block: LabelBlock, cont = continuationLines(lines)): SayLine[] {
  const result: SayLine[] = [];
  let pythonIndent = -1;
  for (let i = block.start + 1; i < block.end; i++) {
    if (cont[i] || isFiller(lines[i])) continue;
    const indent = indentOf(lines[i]);
    if (pythonIndent >= 0 && indent > pythonIndent) continue;
    pythonIndent = -1;
    if (/^(init\b.*)?python\b.*:\s*(#.*)?$/.test(lines[i].trim())) { pythonIndent = indent; continue; }
    if (!cont[i + 1] && isSayLine(lines[i])) result.push({ line: i, text: lines[i].trim() });
  }
  return result;
}
