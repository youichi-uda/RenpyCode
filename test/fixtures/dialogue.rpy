define e = Character("E", image="e")
label start(x=1):
    "Hello"
    e "Bye"
    e happy -hat "With attrs"  # comment
    e @ sad "temp"
    e happy @ sad angry "both"
    "Hello"
    e 'single "quotes" and it\'s'
    e "esc \" \\ \n \{ \[ \% 100%% [name] {b}x{/b}"
    e "two  spaces and\  kept"
    e "x" with dissolve
    e "y" with Dissolve(0.5)
    e "z" nointeract
    e "ided" id my_line
    e "日本語のセリフ、\"引用\"。"
    menu choose:
        "Caption"
        "A" if x:
            e "in choice"
            "narr"
        "B":
            pass
    menu:
        e "say in menu"
        "C":
            jump .local
    label .local:
        "in local"
    voice "a.ogg"
    e "voiced"
    $ y = "not dialogue"
    python:
        z = "also not"
    show text "nope"
    if x:
        "in if"
    else:
        "in else"
    return
label _hidden:
    "under hidden"
label later hide:
    "under hide"
screen s():
    text "ui"
    textbutton "b" action Return()
label done:
    extend ""
    centered "mid"
    "last"
    return
