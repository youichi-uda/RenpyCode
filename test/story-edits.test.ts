import { describe, it, expect } from 'vitest';
import { continuationLines, findLabel, isSayLine, quoteText } from '../src/edit/rpy-text';
import * as E from '../src/edit/story-edits';

const L = (s: string) => s.split('\n');
const run = (s: string, f: (l: string[]) => string[]) => f(L(s)).join('\n');

const STORY = `define e = Character("Eileen")

label start:
    scene bg room
    e "one"
    e happy "two" with dissolve
    $ points = 1
    # a note
    e "three"
    show eileen happy
    e "four"
    """
    A long

    block
    """
    menu:
        "Go?"
        "Yes":
            jump yes
        "No":
            e "five"
            jump no

label yes:
    "y"
    return

# about no
label no:
    "n1"
    "n2"
    return
`;

describe('Story Editor: dialogue', () => {
  it('shows every one-line say statement as it is written', () => {
    expect(E.readDialogue(L(STORY), 'start')).toEqual([
      'e "one"', 'e happy "two" with dissolve', 'e "three"', 'e "four"', '"Go?"', 'e "five"',
    ]);
  });

  it('changes nothing when the user presses OK without a change', () => {
    const d = E.readDialogue(L(STORY), 'start');
    expect(run(STORY, l => E.writeDialogue(l, 'start', d, d))).toBe(STORY);
  });

  it('changes one line and keeps scene, show, menu, jump and python', () => {
    const d = E.readDialogue(L(STORY), 'start');
    const w = d.map(x => x === 'e "three"' ? 'e sad "THREE"' : x);
    expect(run(STORY, l => E.writeDialogue(l, 'start', d, w))).toBe(STORY.replace('e "three"', 'e sad "THREE"'));
  });

  it('adds and removes lines in place', () => {
    const d = E.readDialogue(L(STORY), 'start');
    const w = ['e "zero"', d[0], d[1], '"new"', d[2], d[4], d[5]];
    expect(run(STORY, l => E.writeDialogue(l, 'start', d, w))).toBe(STORY
      .replace('    e happy "two" with dissolve\n', '    e happy "two" with dissolve\n    "new"\n')
      .replace('    scene bg room\n', '    e "zero"\n    scene bg room\n').replace('    e "four"\n', ''));
  });

  it('leaves pass where the only line of a block is taken out', () => {
    const s = 'label a:\n    menu:\n        "Q"\n        "A":\n            "only"\n    return\n';
    const d = E.readDialogue(L(s), 'a');
    expect(run(s, l => E.writeDialogue(l, 'a', d, [d[0]]))).toBe(s.replace('"only"', 'pass'));
  });

  it('refuses when the text changed after it was shown, or a line is not dialogue', () => {
    const d = E.readDialogue(L(STORY), 'start');
    expect(() => E.writeDialogue(L(STORY.replace('"one"', '"uno"')), 'start', d, d)).toThrow(/changed/);
    expect(() => E.writeDialogue(L(STORY), 'start', d, [...d, 'just words'])).toThrow(/notDialogue/);
  });

  it('tells dialogue from other statements with a string', () => {
    for (const s of ['"hi"', 'e "hi"', "e 'hi'", 'e happy -hat "hi"', 'e "a" (what_size=20)', 'e "a" with dissolve # c', 'ch.e "x"']) expect(isSayLine(s), s).toBe(true);
    for (const s of ['play music "a.ogg"', 'voice "a.ogg"', 'show text "x"', '"Yes":', '"Yes" if x:', 'call screen s("x")', 'x = "a"', 'define a = "b"']) expect(isSayLine(s), s).toBe(false);
  });
});

describe('Story Editor: labels', () => {
  it('deletes the last label with its content', () => {
    expect(run(STORY, l => E.removeLabel(l, 'no'))).toBe(STORY.slice(0, STORY.indexOf('label no:')));
  });

  it('deletes a label that has a comment in the first column', () => {
    const s = 'label a:\n    "1"\n# note\n    "2"\n    return\n\nlabel b:\n    return\n';
    expect(run(s, l => E.removeLabel(l, 'a'))).toBe('label b:\n    return\n');
  });

  it('is not confused by a label inside a string, or by a longer name', () => {
    const s = 'define h = """\nlabel a:\n    "x"\n"""\nlabel ab:\n    return\n\nlabel a:\n    return\n';
    expect(findLabel(L(s), 'a')!.start).toBe(7);
    expect(run(s, l => E.removeLabel(l, 'a'))).toBe(s.slice(0, s.indexOf('label a:\n    return')));
  });

  it('leaves pass in a choice that only jumped to the deleted label', () => {
    expect(run(STORY, l => E.removeLinksTo(l, 'yes'))).toBe(STORY.replace('jump yes', 'pass'));
    expect(run(STORY, l => E.removeLinksTo(l, 'no'))).toBe(STORY.replace('            jump no\n', ''));
  });

  it('adds a menu and a jump at the end of the last label, before its return', () => {
    expect(run(STORY, l => E.addMenu(l, 'no', ['A', 'say "B"']))).toBe(STORY.replace('    "n2"\n',
      '    "n2"\n    menu:\n        "A":\n            pass\n        "say \\"B\\"":\n            pass\n'));
    expect(run(STORY, l => E.connectLabels(l, 'no', 'yes', 'jump'))).toBe(STORY.replace('    "n2"\n', '    "n2"\n    jump yes\n'));
    const s = 'label a:\n    "x"\n    "y"\n';
    expect(run(s, l => E.connectLabels(l, 'a', 'b', 'call'))).toBe(s + '    call b\n');
    expect(run('label a:\n    pass\n', l => E.connectLabels(l, 'a', 'b', 'jump'))).toBe('label a:\n    jump b\n');
  });

  it('does not take the return inside a choice for the end of the label', () => {
    const s = 'label a:\n    menu:\n        "x":\n            return\n';
    expect(run(s, l => E.connectLabels(l, 'a', 'b', 'jump'))).toBe(s + '    jump b\n');
  });

  it('adds labels, and refuses a taken or impossible name', () => {
    expect(run('label a:\n    return', l => E.addLabel(l, 'b'))).toBe('label a:\n    return\n\nlabel b:\n    pass\n');
    expect(run(STORY, l => E.addLabel(l, 'x', 'yes'))).toBe(STORY.replace('    "y"\n    return\n', '    "y"\n    return\n\nlabel x:\n    pass\n'));
    expect(() => E.addLabel(L(STORY), 'yes')).toThrow(/nameTaken/);
    expect(() => E.addLabel(L(STORY), 'my label')).toThrow(/badName/);
  });

  it('removes one link', () => {
    expect(run(STORY, l => E.disconnectLabels(l, 'start', 'yes'))).toBe(STORY.replace('jump yes', 'pass'));
  });
});

describe('rpy-text', () => {
  it('knows which lines are inside strings and brackets', () => {
    expect(continuationLines(['a = (', '1)', '"""', 'x', '"""', '"a', 'b"', "# don't", '"open'])).toEqual(
      [false, true, false, true, true, false, true, false, false]);
  });
  it('quotes text', () => {
    expect(quoteText('He said "no"')).toBe('"He said \\"no\\""');
    expect(quoteText('""')).toBe('"\\"\\""');
    expect(quoteText('already \\"done\\"')).toBe('"already \\"done\\""');
    expect(quoteText('ends with \\')).toBe('"ends with \\\\"');
  });
});
