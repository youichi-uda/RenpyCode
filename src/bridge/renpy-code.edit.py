# Ren'Py editor definition for games launched from RenPy Code.
#
# Ren'Py loads this file through the RENPY_EDIT_PY environment variable and uses
# it for Shift+E and for the "open" buttons on its error screens. It runs in
# Ren'Py's own Python, which is Python 2.7 in Ren'Py 7.

from __future__ import unicode_literals

import json
import os
import subprocess

import renpy


def editor_environ():
    """
    The game inherits variables that VS Code sets for its own processes. They
    must not reach the editor's command line, or it may not start correctly.
    """

    env = { }

    for k, v in os.environ.items():
        if k.startswith("ELECTRON_"):
            continue
        if k.startswith("VSCODE_") and k != "VSCODE_PORTABLE":
            continue
        env[k] = v

    env[str("ELECTRON_RUN_AS_NODE")] = str("1")
    return env


class Editor(renpy.editor.Editor):

    def begin(self, new_window=False, **kwargs):
        self.args = [ ]

    def open(self, filename, line=None, **kwargs):
        if line:
            filename = "{}:{}".format(filename, line)
        self.args.append(filename)

    def end(self, **kwargs):
        # The first file should get the focus, so it has to be opened last.
        self.args.reverse()

        command = json.loads(os.environ["RENPY_CODE_EDITOR_COMMAND"]) + [ "-g" ] + self.args
        command = [ renpy.exports.fsencode(i) for i in command ]

        subprocess.Popen(command, env=editor_environ())
