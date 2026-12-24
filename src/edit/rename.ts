/**
 * Finds the places a rename has to change, in the text as it is now.
 */

import { continuationLines, isSayLine } from './rpy-text';

export type RenameKind = 'label' | 'character' | 'screen';

export interface NamePlace { line: number; column: number }

export interface RenamePlaces {
  /** Places that name the symbol for certain. */
  places: NamePlace[];
  /** Other places where the same word is used as a name, for the user to check. */
  unsure: NamePlace[];
}

const CALLS: Record<'label' | 'screen', string> = {
  label: 'Jump|Call|Start|Replay|renpy\\.jump|renpy\\.call|renpy\\.call_in_new_context|renpy\\.jump_out_of_context|renpy\\.has_label',
  screen: 'Show|ShowTransient|Hide|ToggleScreen|ShowMenu|CloseScreen|renpy\\.(?:show|call|hide|get)_screen|renpy\\.has_screen',
};

/** Statements where the word is an image tag or another kind of name. */
const IMAGE_STATEMENT = /^\s*(?:show|hide|scene|image|label|jump|call|screen|transform|style|play|stop|queue|translate|extend)\b/;

/** The line with the inside of its strings and comments blanked out, same length. */
function codeOnly(line: string): string {
  return line.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|#.*$/g, m => m[0] === '#' ? ' '.repeat(m.length) : m[0] + ' '.repeat(m.length - 2) + m[0]);
}

export function findRenamePlaces(lines: string[], kind: RenameKind, name: string): RenamePlaces {
  const places: NamePlace[] = [];
  const unsure: NamePlace[] = [];
  if (!lines.some(l => l.includes(name))) return { places, unsure };

  const cont = continuationLines(lines);
  const statements: RegExp[] = kind === 'label'
    ? [new RegExp(`^(\\s*(?:label|jump|call)\\s+)${name}(?!\\w)`), new RegExp(`^(\\s*translate\\s+\\w+\\s+)${name}(?=_[0-9a-f]{8}(?:_\\d+)?\\s*:)`)]
    : kind === 'screen'
      ? [new RegExp(`^(\\s*(?:screen|use|(?:show|call|hide)\\s+screen)\\s+)${name}(?!\\w)`)]
      : [new RegExp(`^(\\s*(?:define|default)\\s+(?:-?\\d+\\s+)?)${name}(?=\\s*=)`)];
  const inCode = kind === 'character' ? undefined : new RegExp(`(?<![\\w.])((?:${CALLS[kind]})\\s*\\(\\s*(?:_screen_name\\s*=\\s*|label\\s*=\\s*)?["'])${name}(?=["'])`, 'g');
  const word = new RegExp(`(?<![\\w.])${name}(?!\\w)`, 'g');
  // `expression` makes the target a Python name, and a menu or say line is not a statement of this kind.
  const speaker = new RegExp(`^(\\s*)${name}(?=\\s)`);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.includes(name)) continue;
    const found = new Set<number>();

    if (!cont[i]) {
      for (const re of statements) {
        const m = line.match(re);
        if (m) found.add(m[1].length);
      }
      if (kind === 'character') {
        const m = line.match(speaker);
        // A say line that ends on this line, or one whose string goes on.
        const opens = cont[i + 1] && new RegExp(`^\\s*${name}(?:\\s+[-@\\w]+)*\\s+["']`).test(line);
        if (m && (isSayLine(line) || opens)) found.add(m[1].length);
      }
    }
    if (inCode) for (const m of line.matchAll(inCode)) if (!commented(line, m.index!)) found.add(m.index! + m[1].length);
    for (const column of [...found].sort((a, b) => a - b)) places.push({ line: i, column });

    if (kind === 'character' && !IMAGE_STATEMENT.test(line)) {
      for (const m of codeOnly(line).matchAll(word)) {
        const rest = line.slice(m.index! + name.length);
        // Used as a value: e("..."), e.name, [e], renpy.say(e, ...). Not `e=` (a keyword argument).
        if (!found.has(m.index!) && !/^\s*=(?!=)/.test(rest)) unsure.push({ line: i, column: m.index! });
      }
    }
  }
  return { places, unsure };
}

function commented(line: string, column: number): boolean {
  let quote = '';
  for (let c = 0; c < column; c++) {
    if (quote) { if (line[c] === '\\') c++; else if (line[c] === quote) quote = ''; }
    else if (line[c] === '"' || line[c] === "'") quote = line[c];
    else if (line[c] === '#') return true;
  }
  return false;
}
