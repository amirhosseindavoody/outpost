# Vim keys

**Settings ▸ Editor ▸ Vim keys**, `"editor": {"vim": true}` in `client.json`, or **Vim: Turn Vim keys on or off** in the palette gives the editor Vim's modes. The status bar shows the mode, the keys of a command so far and the macro being recorded.

outpost's own shortcuts come first: `Ctrl+F` still finds and `Ctrl+B` still shows the explorer. Give those other keys in **Settings ▸ Keybindings** to have Vim's.

## In the editor

- **Modes:** normal, insert, replace, visual, by line and by block. Insert mode is outpost's editor as it always is, with completion and more than one caret. `Esc` or `Ctrl+[` leaves it.
- **Moving:** `h j k l`, `w b e ge` and `W B E`, `0 ^ $ g_`, `gg G`, `{ }`, `%`, `f F t T ; ,`, `H M L`, `[( ])`, marks with `m` and `'`, `''` for where you jumped from, and counts with all of them.
- **Changing:** `d c y < > = gu gU g~ gc` with any motion or text object (`w W p t`, quotes and brackets, with `i` or `a`), and `x s D C S Y J r R ~ p P o O . u Ctrl+R Ctrl+A Ctrl+X`. `=` formats the file and `gc` comments lines.
- **Registers and macros:** `"a` to `"z`, `"A` to add, `"0` to `"9`, `"_`, and `"+` for the clipboard. `qa` records and `@a` plays.
- **Searching:** `/ ? n N * #`, with Vim's patterns (`\v`, `\<`, `\c`). A pattern without capitals ignores case.
- **The window:** `gd` goes to the definition, `gr` lists usages, `K` shows what the language server says, `]d` and `[d` go to problems, `gt` and `gT` to tabs, `za zo zc zM zR` fold, `zz zt zb` scroll, `Ctrl+W` with `v s w q` splits, moves and closes.

## The command line

`:` takes a range (`%`, `3,8`, `.,$`, `'<,'>`, `/word/`, `+2`) and:

| Command | What it does |
| --- | --- |
| `:w :wa :q :q! :wq :x :qa :wqa` | Save and close |
| `:e <path>` | Open a file |
| `:sp :vs :bn :bp :tabn :tabp` | Split, and go from tab to tab |
| `:s/old/new/gi` | Replace, with `\1`, `&` and `\u`; `n` only counts. `:&&` does it again |
| `:g/word/…` and `:v/word/…` | `d`, `s` or `norm` on the lines that match, or don't |
| `:d :y :m :t :j :> :< :sort :norm` | Delete, copy, move, join, indent and sort lines, or press keys on each |
| `:noh :set wrap :set nowrap :u :red` | Clear the marked matches, wrap lines, undo and redo |

A line below the file says when a command isn't one.

## Outside the editor

With nothing to type in, `j k`, `gg G`, `Ctrl+D Ctrl+U` and counts move in the place you clicked last or that just opened: the file tree, a Markdown, Word or spreadsheet preview, a picture or PDF, the Git graph and the history. `h` and `l` fold and unfold folders or move a wide page, `o` opens, and `/` in the tree filters it.

## Left out

Vim script and `.vimrc`, mappings of your own, `:s///c` (use **Replace**, which asks one by one), jump and change lists, digraphs, and Vim keys in terminals, which have their own programs.
