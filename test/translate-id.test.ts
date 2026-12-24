import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { findDialogue, translatedIds } from '../src/edit/translate-id';

const read = (f: string) => fs.readFileSync(path.join(__dirname, 'fixtures', f), 'utf-8').replace(/\r\n/g, '\n');

describe('translation identifiers', () => {
  // dialogue.tl.rpy is what Ren'Py 8.5.2 itself wrote: renpy.sh <project> translate japanese
  it('are the ones Ren\'Py gives, for every line', () => {
    const real = read('dialogue.tl.rpy');
    const mine = findDialogue(read('dialogue.rpy'));
    expect(mine.map(d => d.id)).toEqual(translatedIds(real, 'japanese').filter(id => id !== 'strings'));
    for (const d of mine) expect(real, d.id).toContain(`translate japanese ${d.id}:\n\n${d.code.map(c => `    # ${c}\n`).join('')}`);
  });
});
