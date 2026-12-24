/**
 * Reads and edits `define e = Character(...)` in the text as it is now.
 *
 * An edit changes only the arguments the user changed in the form. Arguments the
 * form does not know, comments and the layout over several lines all stay.
 */

import { continuationLines, quoteText, statementEnd } from './rpy-text';

/** Form field → [argument, how it is written]. */
const FIELDS: Record<string, [string, 'text' | 'code' | 'flag']> = {
  kind: ['kind', 'code'], color: ['color', 'text'], imageTag: ['image', 'text'], voiceTag: ['voice_tag', 'text'],
  whoFont: ['who_font', 'text'], whoSize: ['who_size', 'code'], whoColor: ['who_color', 'text'], whoOutlines: ['who_outlines', 'code'],
  whoBold: ['who_bold', 'flag'], whoItalic: ['who_italic', 'flag'],
  whatFont: ['what_font', 'text'], whatSize: ['what_size', 'code'], whatColor: ['what_color', 'text'], whatOutlines: ['what_outlines', 'code'],
  whatTextAlign: ['what_text_align', 'code'], whatPrefix: ['what_prefix', 'text'], whatSuffix: ['what_suffix', 'text'],
  windowBackground: ['window_background', 'text'], windowLeftPadding: ['window_left_padding', 'code'], windowTopPadding: ['window_top_padding', 'code'],
  windowMargin: ['window_margin', 'code'], windowYminimum: ['window_yminimum', 'code'],
  dynamic: ['dynamic', 'flag'], retain: ['retain', 'flag'], multiple: ['multiple', 'code'], ctc: ['ctc', 'code'],
  ctcPosition: ['ctc_position', 'text'], callback: ['callback', 'code'],
};

interface Arg { key?: string; start: number; end: number; valueStart: number; value: string }

interface Statement {
  /** Offsets in the statement text. */
  nameStart: number;
  nameEnd: number;
  args: Arg[];
  /** Just after the opening bracket. */
  open: number;
  text: string;
}

export interface FoundCharacter { line: number; end: number; statement: Statement }

/** Skip a string or a comment that starts at `i`; returns the offset after it, or `i`. */
function skip(text: string, i: number): number {
  const ch = text[i];
  if (ch === '#') {
    const nl = text.indexOf('\n', i);
    return nl < 0 ? text.length : nl;
  }
  if (ch !== '"' && ch !== "'") return i;
  const quote = text.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
  let j = i + quote.length;
  while (j < text.length && !text.startsWith(quote, j)) j += text[j] === '\\' ? 2 : 1;
  return Math.min(j + quote.length, text.length);
}

export function parseCharacter(text: string): Statement | undefined {
  const m = text.match(/^(\s*(?:define|default)\s+(?:-?\d+\s+)?)([\w.]+)(\s*=\s*Character\s*\()/);
  if (!m) return undefined;
  const open = m[0].length;
  const args: Arg[] = [];
  let depth = 0;
  let start = -1;
  let end = -1;
  const close = () => {
    if (start < 0) return;
    const raw = text.slice(start, end);
    const k = raw.match(/^([^\W\d]\w*)\s*=(?!=)\s*/);
    args.push({ key: k?.[1], start, end, valueStart: start + (k ? k[0].length : 0), value: raw.slice(k ? k[0].length : 0) });
    start = -1;
  };
  for (let i = open; i < text.length;) {
    const ch = text[i];
    if (depth === 0 && ch === ')') { close(); return { nameStart: m[1].length, nameEnd: m[1].length + m[2].length, args, open, text }; }
    if (depth === 0 && ch === ',') { close(); i++; continue; }
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '#') { i = skip(text, i); continue; }
    if (start < 0) start = i;
    const next = skip(text, i);
    if (next > i) { i = next; end = i; continue; }
    if ('([{'.includes(ch)) depth++;
    else if (')]}'.includes(ch)) depth--;
    i++;
    end = i;
  }
  return undefined; // The bracket is never closed.
}

export function findCharacter(lines: string[], variable: string): FoundCharacter | undefined {
  const cont = continuationLines(lines);
  const escaped = variable.replace(/\./g, '\\.');
  const header = new RegExp(`^\\s*(?:define|default)\\s+(?:-?\\d+\\s+)?${escaped}\\s*=\\s*Character\\s*\\(`);
  for (let i = 0; i < lines.length; i++) {
    if (cont[i] || !header.test(lines[i])) continue;
    const end = statementEnd(lines, i, cont);
    const statement = parseCharacter(lines.slice(i, end).join('\n'));
    if (statement) return { line: i, end, statement };
  }
  return undefined;
}

/** The value of a plain string literal, also inside `_( )`; undefined for any other expression. */
function literal(value: string): string | undefined {
  const m = value.match(/^(?:_\s*\(\s*)?("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')(\s*\))?$/);
  return m ? m[1].slice(1, -1).replace(/\\(["'\\])/g, '$1') : undefined;
}

/** What the form shows for a statement. */
export function characterForm(statement: Statement): Record<string, string | undefined> {
  const form: Record<string, string | undefined> = {};
  const first = statement.args[0];
  form.displayName = first && !first.key ? literal(first.value) : undefined;
  for (const [field, [key]] of Object.entries(FIELDS)) {
    const arg = statement.args.find(a => a.key === key);
    if (arg) form[field] = literal(arg.value) ?? arg.value;
  }
  return form;
}

function write(kind: 'text' | 'code' | 'flag', value: string | boolean, old?: string): string {
  if (kind === 'flag') return value ? 'True' : 'False';
  if (kind === 'text') return quoteText(String(value));
  // An argument that was a string stays one: ctc="arrow".
  return old !== undefined && literal(old) !== undefined && /^[\w ]+$/.test(String(value)) ? quoteText(String(value)) : String(value);
}

/** The statement with the changes between the form as shown and as submitted. */
export function updateCharacter(statement: Statement, params: { varName: string; displayName: string } & Record<string, unknown>): string {
  const shown = characterForm(statement);
  const { args } = statement;
  const edits: { start: number; end: number; text: string }[] = [];
  const added: string[] = [];
  const removed: string[] = [];

  if (params.varName !== statement.text.slice(statement.nameStart, statement.nameEnd)) {
    edits.push({ start: statement.nameStart, end: statement.nameEnd, text: params.varName });
  }
  const oldName = shown.displayName ?? statement.text.slice(statement.nameStart, statement.nameEnd);
  if (params.displayName !== oldName) {
    const first = args[0];
    if (first && !first.key) {
      const translated = /^_\s*\(/.test(first.value);
      edits.push({ start: first.start, end: first.end, text: translated ? `_(${quoteText(params.displayName)})` : quoteText(params.displayName) });
    } else {
      if (first) edits.push({ start: statement.open, end: statement.open, text: `${quoteText(params.displayName)}, ` });
      else added.push(quoteText(params.displayName));
    }
  }

  for (const [field, [key, kind]] of Object.entries(FIELDS)) {
    const arg = args.find(a => a.key === key);
    const now = params[field];
    if (kind === 'flag') {
      if (!!now === (shown[field] !== undefined && shown[field] !== 'False')) continue;
    } else if (String(now ?? '').trim() === (shown[field] ?? '').trim()) continue;

    if (!arg) added.push(`${key}=${write(kind, now as string | boolean)}`);
    else if (now) edits.push({ start: arg.valueStart, end: arg.end, text: write(kind, now as string | boolean, arg.value) });
    else removed.push(key);
  }
  if (added.length > 0) {
    const last = args[args.length - 1];
    const at = last ? last.end : statement.open;
    edits.push({ start: at, end: at, text: (last ? ', ' : '') + added.join(', ') });
  }

  let out = statement.text;
  // From the end. At the same offset, an insertion after an argument goes on last.
  edits.sort((a, b) => b.start - a.start || b.end - a.end);
  for (const e of edits) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  for (const key of removed) {
    // One at a time, on the text as it is by now: two neighbours share a comma.
    const now = parseCharacter(out);
    const arg = now?.args.find(a => a.key === key);
    if (!now || !arg) continue;
    const r = removal(now, arg);
    out = out.slice(0, r.start) + out.slice(r.end);
  }
  return out;
}

/** Take out an argument with one comma, and its line when nothing else is on it. */
function removal(statement: Statement, arg: Arg): { start: number; end: number } {
  const { text, args } = statement;
  const i = args.indexOf(arg);
  let { start, end } = arg;
  const comma = text.slice(end).match(/^\s*,/);
  const lineStart = text.lastIndexOf('\n', start - 1) + 1;
  if (comma) {
    end += comma[0].length;
    const alone = lineStart > 0 && text.slice(lineStart, start).trim() === '';
    const rest = text.slice(end).match(/^[ \t]*(\n)?/)!;
    if (alone && rest[1]) return { start: lineStart, end: end + rest[0].length };
    return { start, end: end + rest[0].replace(/\n$/, '').length };
  }
  // The last argument, without a comma after it: take the one before it.
  if (i > 0 && /^\s*,\s*$/.test(text.slice(args[i - 1].end, start))) start = args[i - 1].end;
  return { start, end };
}
