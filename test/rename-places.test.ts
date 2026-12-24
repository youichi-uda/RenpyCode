import { describe, it, expect } from 'vitest';
import { findRenamePlaces, RenameKind } from '../src/edit/rename';

function rename(src: string, kind: RenameKind, from: string, to: string) {
  const lines = src.split('\n');
  const { places, unsure } = findRenamePlaces(lines, kind, from);
  for (const p of [...places].reverse()) {
    expect(lines[p.line].substr(p.column, from.length)).toBe(from);
    lines[p.line] = lines[p.line].slice(0, p.column) + to + lines[p.line].slice(p.column + from.length);
  }
  return { text: lines.join('\n'), unsure: unsure.map(u => u.line) };
}

describe('rename', () => {
  it('label: statements, python calls, screen actions, translations; not other words', () => {
    const src = 'label a:\n    jump a\n    call a(1) from _call_a\n    call a.sub\n    "a"\n    a "a jump a"\n    $ renpy.jump("a"); x = a  # renpy.jump("a")\n    jump expression a\n    jump ab\nlabel a.sub:\n    textbutton "a" action [Jump("a"), Call(\'a\'), Show("a")]\ntranslate japanese a_6a74df3e_1:\n    "x"\ndefine h = """\nlabel a:\n"""';
    expect(rename(src, 'label', 'a', 'b').text).toBe('label b:\n    jump b\n    call b(1) from _call_a\n    call b.sub\n    "a"\n    a "a jump a"\n    $ renpy.jump("b"); x = a  # renpy.jump("a")\n    jump expression a\n    jump ab\nlabel b.sub:\n    textbutton "a" action [Jump("b"), Call(\'b\'), Show("a")]\ntranslate japanese b_6a74df3e_1:\n    "x"\ndefine h = """\nlabel a:\n"""');
  });
  it('screen: once each, not a longer name', () => {
    const src = 'screen inventory():\n    use inventory\n    use inventory_full\n    timer 1 action ToggleScreen("inventory")\nlabel start:\n    show screen inventory with dissolve\n    show screen inventory_full\n    call screen inventory(1)\n    hide screen inventory\n    $ renpy.hide_screen("inventory")';
    expect(rename(src, 'screen', 'inventory', 'bag').text).toBe('screen bag():\n    use bag\n    use inventory_full\n    timer 1 action ToggleScreen("bag")\nlabel start:\n    show screen bag with dissolve\n    show screen inventory_full\n    call screen bag(1)\n    hide screen bag\n    $ renpy.hide_screen("bag")');
  });
  it('character: definition and every kind of say line; tells about other uses', () => {
    const src = 'define e = Character("E", image="e")\nlabel start:\n    e "hi e"\n    e happy "hello" with dissolve\n    e "two\n    lines"\n    $ e("x")\n    show e happy\n    $ x = dict(e=1)\n    extend "e"';
    const r = rename(src, 'character', 'e', 'ei');
    expect(r.text).toBe('define ei = Character("E", image="e")\nlabel start:\n    ei "hi e"\n    ei happy "hello" with dissolve\n    ei "two\n    lines"\n    $ e("x")\n    show e happy\n    $ x = dict(e=1)\n    extend "e"');
    expect(r.unsure).toEqual([6]);
  });
});
