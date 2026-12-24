/**
 * Finds the dialogue of a .rpy file and the identifier Ren'Py gives each line,
 * so that a translation written for it is really used by the game.
 *
 * Follows renpy/translation (Restructurer) and Say.get_code: the identifier is
 * the label, `_`, and the start of the MD5 of the statement in its canonical form.
 */

import * as crypto from 'crypto';
import { continuationLines, indentOf, isFiller, isSayLine } from './rpy-text';

export interface Dialogue {
  /** 0-based line. */
  line: number;
  label: string;
  /** Identifier in Ren'Py; undefined for a line this extension cannot work out. */
  id?: string;
  /** The identifier RenPy Code 1.2.8 and earlier wrote, which the game never used. */
  oldId?: string;
  /** The statements to put in the translate block, in canonical form. */
  code: string[];
}

/** Decode the inside of a string like Ren'Py's lexer. */
function decode(s: string): string {
  return s.replace(/[ \n]+/g, ' ').replace(/\\(?:u([0-9a-fA-F]{1,4})|([\s\S]))/g, (_m, hex, c) => {
    if (hex) return String.fromCharCode(parseInt(hex, 16));
    return c === '{' ? '{{' : c === '[' ? '[[' : c === '%' ? '%%' : c === 'n' ? '\n' : c;
  });
}

function encode(s: string): string {
  return `"${s.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/"/g, '\\"').replace(/(?<= ) /g, '\\ ')}"`;
}

const SAY = /^(?:([^\W\d][\w.]*)((?:\s+-?[^\W\d]\w*)*)(?:\s*@((?:\s+-?[^\W\d]\w*)+))?\s*)?("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')\s*(.*)$/;

/** The canonical form of a one-line say statement, or undefined when it has parts we do not handle. */
export function sayCode(statement: string, inMenu = false): { code: string; id?: string } | undefined {
  const m = statement.trim().match(SAY);
  if (!m) return undefined;
  const parts = [m[1], ...words(m[2])].filter(Boolean) as string[];
  if (m[3]) parts.push('@', ...words(m[3]));
  parts.push(encode(decode(m[4].slice(1, -1))));

  let rest = m[5].replace(/\s*#.*$/, '').trim();
  let nointeract = inMenu;
  let with_: string | undefined;
  let id: string | undefined;
  while (rest) {
    let k: RegExpMatchArray | null;
    if ((k = rest.match(/^nointeract\b\s*/))) nointeract = true;
    else if ((k = rest.match(/^id\s+(\w+)\s*/))) id = k[1];
    else if (!with_ && (k = rest.match(/^with\s+([^\W\d][\w.]*(?:\([^()]*\))?)\s*/))) with_ = k[1];
    else return undefined;
    rest = rest.slice(k[0].length);
  }
  if (nointeract) parts.push('nointeract');
  if (id) parts.push('id', id);
  if (with_) parts.push('with', with_);
  return { code: parts.join(' '), id };
}

function words(s: string | undefined): string[] {
  return (s ?? '').split(/\s+/).filter(Boolean);
}

/** Blocks whose content is not script: a string in them is not dialogue. */
const OTHER_BLOCK = /^(?:init\s+(?:-?\d+\s+)?)?(?:python|screen|style|transform|image|translate|testcase|testsuite)\b.*:\s*(?:#.*)?$/;

/** All dialogue of a file, in order. `used` holds the identifiers of the files before it. */
export function findDialogue(text: string, used: Set<string> = new Set()): Dialogue[] {
  const lines = text.replace(/^\ufeff/, '').split(/\r?\n/);
  const cont = continuationLines(lines);
  const result: Dialogue[] = [];
  let label = '';
  let globalLabel = '';
  let skipIndent = -1;
  let voice: string[] = [];
  const parents: { indent: number; menu: boolean }[] = [];

  for (let i = 0; i < lines.length; i++) {
    if (cont[i] || isFiller(lines[i])) continue;
    const indent = indentOf(lines[i]);
    const t = lines[i].trim();
    if (skipIndent >= 0 && indent > skipIndent) continue;
    skipIndent = -1;
    if (OTHER_BLOCK.test(t)) { skipIndent = indent; voice = []; continue; }

    while (parents.length > 0 && parents[parents.length - 1].indent >= indent) parents.pop();
    const inMenu = parents.length > 0 && parents[parents.length - 1].menu;
    const isMenu = /^menu\b/.test(t);
    if (/:\s*(?:#.*)?$/.test(t) || isMenu) parents.push({ indent, menu: isMenu });

    const named = t.match(/^(?:label|menu)\s+([\p{L}\p{N}_.]+)\s*(\(.*\))?\s*(hide)?\s*:/u);
    if (named) {
      let name = named[1];
      if (name.startsWith('.')) name = globalLabel + name;
      else globalLabel = name.split('.')[0];
      if (!named[3] && !name.startsWith('_')) label = name;
      voice = [];
      continue;
    }
    if (/^voice\s+(?!sustain)\S/.test(t)) { voice.push(t.replace(/\s+#.*$/, '')); continue; }

    if (cont[i + 1] || !isSayLine(lines[i]) || (inMenu && /^["']/.test(t))) { voice = []; continue; }

    const say = sayCode(t, inMenu);
    const d: Dialogue = { line: i, label, code: say ? [...voice, say.code] : [t] };
    voice = [];
    if (say) {
      const digest = md5(say.code + '\r\n');
      const base = (label ? label.replace(/\./g, '_') + '_' : '') + digest;
      let id = base;
      for (let n = 1; used.has(id); n++) id = `${base}_${n}`;
      used.add(id);
      d.id = say.id ?? id;
      const old = t.match(/^(?:(\w+)\s+)?"((?:[^"\\]|\\.)*)"/);
      if (old) d.oldId = `${label.split('.')[0]}_${md5(`${old[1] ?? ''}\0${old[2]}`)}`;
    }
    // Ren'Py leaves `extend ""` out of the translation files.
    if (!/^extend\s+(""|'')/.test(t)) result.push(d);
  }
  return result;
}

function md5(s: string): string {
  return crypto.createHash('md5').update(s, 'utf8').digest('hex').slice(0, 8);
}

/** Identifiers that have a translate block for the language. */
export function translatedIds(text: string, language: string): string[] {
  return [...text.matchAll(new RegExp(`^[ \\t]*translate\\s+${language}\\s+([\\p{L}\\p{N}_]+)\\s*:`, 'gmu'))].map(m => m[1]);
}
