import { describe, it, expect } from 'vitest';
import { characterForm, findCharacter, parseCharacter, updateCharacter } from '../src/edit/character-edit';

/** Submit the form with some fields changed, the way the wizard does. */
function edit(src: string, change: Record<string, unknown> = {}): string {
  const s = parseCharacter(src)!;
  const shown = characterForm(s);
  const name = src.slice(s.nameStart, s.nameEnd);
  const params = { ...shown, varName: name, displayName: shown.displayName ?? name, whoBold: !!shown.whoBold && shown.whoBold !== 'False', whoItalic: false, dynamic: false, retain: false, ...change };
  return updateCharacter(s, params as any);
}

const MULTI = `define e = Character(
    "Eileen",  # the lead
    image="eileen",
    callback=[beep, boop],
    what_layout="subtitle",
    who_bold=True
)`;

describe('editing a Character definition', () => {
  it('changes nothing when nothing was changed', () => {
    for (const s of [MULTI, 'define e = Character("Eileen", image="eileen", callback=cb, voice_tag="ev", ctc="arrow", who_outlines=[(1, "#000", 0, 0)])  # lead',
      "define -1 c.e = Character(_('Ei\"leen'), kind=nvl)", 'define n = Character(None, kind=adv)', 'default e = Character(name, dynamic=False)']) {
      expect(edit(s)).toBe(s);
    }
  });
  it('changes only the argument that changed', () => {
    expect(edit(MULTI, { imageTag: 'ei' })).toBe(MULTI.replace('image="eileen"', 'image="ei"'));
    expect(edit(MULTI, { displayName: 'Ei "E" L' })).toBe(MULTI.replace('"Eileen"', '"Ei \\"E\\" L"'));
    expect(edit(MULTI, { callback: 'cb' })).toBe(MULTI.replace('[beep, boop]', 'cb'));
    expect(edit("define e = Character(_('E'), ctc=\"arrow\")", { displayName: 'F', ctc: 'star' })).toBe('define e = Character(_("F"), ctc="star")');
  });
  it('adds and removes arguments', () => {
    expect(edit(MULTI, { color: '#f00', whatSize: '30' })).toBe(MULTI.replace('who_bold=True', 'who_bold=True, color="#f00", what_size=30'));
    expect(edit(MULTI, { imageTag: '' })).toBe(MULTI.replace('    image="eileen",\n', ''));
    expect(edit(MULTI, { whoBold: false })).toBe(MULTI.replace(',\n    who_bold=True', ''));
    expect(edit('define e = Character("E", image="a", color="b")', { imageTag: '' })).toBe('define e = Character("E", color="b")');
    expect(edit('define e = Character("E", image="a", color="b")', { imageTag: '', color: '' })).toBe('define e = Character("E")');
    expect(edit('define e = Character("E", image="a", color="b")', { color: '', kind: 'nvl' })).toMatch(/^define e = Character\("E", image="a",? ?kind=nvl\)$/);
    expect(edit('define e = Character()', { displayName: 'E', color: 'x' })).toBe('define e = Character("E", color="x")');
  });
  it('finds the whole statement', () => {
    const f = findCharacter(['define x = """', 'define e = Character("no")', '"""', ...MULTI.split('\n'), 'label start:'], 'e')!;
    expect([f.line, f.end]).toEqual([3, 10]);
    expect(findCharacter(['define e = Character("open"'], 'e')).toBeUndefined();
  });
});
