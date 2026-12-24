/**
 * The edits the Story Editor makes, as plain functions from text to text.
 * They throw a StoryEditError, and change nothing, when the edit does not fit
 * the text.
 */

import {
  continuationLines, findLabel, indentOf, isFiller, isLabelName, isOnlyStatement, isSayLine, LabelBlock, quoteText, sayLines, statementEnd,
} from './rpy-text';

export type StoryEditErrorCode = 'noLabel' | 'badName' | 'nameTaken' | 'changed' | 'notDialogue';

export class StoryEditError extends Error {
  constructor(public readonly code: StoryEditErrorCode, public readonly detail = '') { super(`${code}: ${detail}`); }
}

function mustFind(lines: string[], label: string): LabelBlock {
  const block = findLabel(lines, label);
  if (!block) throw new StoryEditError('noLabel', label);
  return block;
}

/** Insert a new label after another one, or at the end of the file. */
export function addLabel(lines: string[], name: string, after?: string): string[] {
  if (!isLabelName(name)) throw new StoryEditError('badName', name);
  if (findLabel(lines, name)) throw new StoryEditError('nameTaken', name);
  const out = [...lines];
  if (after) {
    out.splice(mustFind(lines, after).end, 0, '', `label ${name}:`, '    pass');
    return out;
  }
  while (out.length > 0 && out[out.length - 1].trim() === '') out.pop();
  out.push(...(out.length > 0 ? [''] : []), `label ${name}:`, '    pass', '');
  return out;
}

/** The last statement directly under the label, when it is a jump, a return or a pass. */
function closing(lines: string[], block: LabelBlock): { line: number; kind: 'jump' | 'return' | 'pass' } | undefined {
  const cont = continuationLines(lines);
  for (let i = block.end - 1; i > block.start; i--) {
    if (cont[i] || isFiller(lines[i])) continue;
    if (lines[i].slice(0, indentOf(lines[i])) !== block.bodyIndent) return undefined;
    const m = lines[i].trim().match(/^(jump|return|pass)\b/);
    return m ? { line: i, kind: m[1] as 'jump' | 'return' | 'pass' } : undefined;
  }
  return undefined;
}

export function addMenu(lines: string[], label: string, choices: string[]): string[] {
  const block = mustFind(lines, label);
  const pad = block.bodyIndent;
  const menu = [`${pad}menu:`];
  for (const choice of choices) menu.push(`${pad}    ${quoteText(choice)}:`, `${pad}        pass`);
  const last = closing(lines, block);
  const out = [...lines];
  if (last?.kind === 'pass') out.splice(last.line, 1, ...menu);
  else out.splice(last ? last.line : block.end, 0, ...menu);
  return out;
}

export function connectLabels(lines: string[], from: string, to: string, kind: 'jump' | 'call'): string[] {
  if (!isLabelName(to)) throw new StoryEditError('badName', to);
  const block = mustFind(lines, from);
  const last = closing(lines, block);
  const out = [...lines];
  const statement = `${block.bodyIndent}${kind} ${to}`;
  if (last?.kind === 'pass') out.splice(last.line, 1, statement);
  else out.splice(last ? last.line : block.end, 0, statement);
  return out;
}

/** Take out one statement. Leaves `pass` when its block would be empty without it. */
function dropStatement(lines: string[], line: number): string[] {
  const out = [...lines];
  const replacement = isOnlyStatement(lines, line) ? [lines[line].slice(0, indentOf(lines[line])) + 'pass'] : [];
  out.splice(line, statementEnd(lines, line) - line, ...replacement);
  return out;
}

function linkLine(lines: string[], to: string, from: number, end: number): number {
  const cont = continuationLines(lines);
  const pattern = new RegExp(`^(jump|call)\\s+${to.replace(/\./g, '\\.')}\\s*(#.*)?$`);
  for (let i = from; i < end; i++) if (!cont[i] && pattern.test(lines[i].trim())) return i;
  return -1;
}

export function disconnectLabels(lines: string[], from: string, to: string): string[] {
  const block = mustFind(lines, from);
  const line = linkLine(lines, to, block.start + 1, block.end);
  if (line < 0) throw new StoryEditError('changed', from);
  return dropStatement(lines, line);
}

/** Take out a label with everything under it, and the blank lines after it. */
export function removeLabel(lines: string[], label: string): string[] {
  const block = mustFind(lines, label);
  let end = block.end;
  while (end < lines.length - 1 && lines[end].trim() === '') end++;
  const out = [...lines];
  out.splice(block.start, end - block.start);
  return out;
}

/** Take out every plain `jump label` and `call label`. */
export function removeLinksTo(lines: string[], label: string): string[] {
  let out = lines;
  for (let line = linkLine(out, label, 0, out.length); line >= 0; line = linkLine(out, label, 0, out.length)) {
    out = dropStatement(out, line);
  }
  return out;
}

export function readDialogue(lines: string[], label: string): string[] {
  return sayLines(lines, mustFind(lines, label)).map(s => s.text);
}

/**
 * Write back dialogue edited as a list. `before` is what the user was shown.
 * Only the lines that differ are touched; scene, show, menu, jump, comments and
 * dialogue that runs over several lines all stay.
 */
export function writeDialogue(lines: string[], label: string, before: string[], after: string[]): string[] {
  const block = mustFind(lines, label);
  const says = sayLines(lines, block);
  if (says.length !== before.length || says.some((s, i) => s.text !== before[i])) throw new StoryEditError('changed', label);
  const wanted = after.map(l => l.trim()).filter(Boolean);
  for (const l of wanted) if (!before.includes(l) && !isSayLine(l)) throw new StoryEditError('notDialogue', l);

  // Longest common subsequence, so that a line stays where it is unless it really changed.
  const n = before.length, m = wanted.length;
  const lcs = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i][j] = before[i] === wanted[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }
  type Step = { at: number; remove: boolean; insert: string[] };
  const steps: Step[] = [];
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && before[i] === wanted[j]) { i++; j++; continue; }
    // A run of differing lines: pair old with new one by one, then drop or add the rest.
    const i0 = i, j0 = j;
    while ((i < n || j < m) && !(i < n && j < m && before[i] === wanted[j])) {
      if (j >= m || (i < n && lcs[i + 1][j] >= lcs[i][j + 1])) i++; else j++;
    }
    const olds = i - i0, news = j - j0;
    for (let k = 0; k < olds; k++) steps.push({ at: says[i0 + k].line, remove: true, insert: k < news ? [wanted[j0 + k]] : [] });
    if (news > olds) {
      const extra = wanted.slice(j0 + olds, j);
      const anchor = i > 0 ? says[i - 1].line : -1;
      const same = steps.find(s => s.at === anchor && s.remove);
      if (same) same.insert.push(...extra);
      else steps.push({ at: anchor, remove: false, insert: extra });
    }
  }

  let out = [...lines];
  for (const step of steps.sort((a, b) => b.at - a.at)) {
    if (step.at < 0) {
      out.splice(block.start + 1, 0, ...step.insert.map(l => block.bodyIndent + l));
      continue;
    }
    const pad = out[step.at].slice(0, indentOf(out[step.at]));
    const insert = step.insert.map(l => pad + l);
    if (!step.remove) out.splice(step.at + 1, 0, ...insert);
    else if (insert.length > 0) out.splice(step.at, 1, ...insert);
    else out = dropStatement(out, step.at);
  }
  return out;
}
