# How fast outpost is

Measured from outside, by what is on the screen, with the packaged Linux app on December 29, 2026. The computer was a cloud machine with four processor cores and **no graphics card**, so every frame was drawn by the processor; a computer with a screen of its own is quicker.

| What | Measured | Budget in CI |
| --- | --- | --- |
| Start to a drawn window | 148 ms | 3000 ms |
| Start to the folder's files on screen | 197 ms | 4000 ms |
| Opening a 1 GB file | 99 ms | 3000 ms |
| Key press to the letter on screen | 12.8 ms | 80 ms |
| Wheel to the moved text on screen | 8.9 ms | 80 ms |
| Memory of the window, a folder open | 109 MB | 260 MB |
| Memory of the window, a 100 MB file open too | 131 MB | 330 MB |

Each time is the middle one of several tries: three starts, forty letters, forty turns of the wheel. The first start after the computer was switched on takes longer, since the program is read from the disk. Memory is the window's own share; the daemon that serves the folder has [budgets of its own](building.md#speed-and-size-checks), such as listing 50,000 files and searching them.

A big file costs more per letter. In a text file of 1 MB and 15,000 lines, each key takes the window about 45 ms of processor time after the letter is on screen, measured on the same kind of computer on December 30, 2026. Until that day it took 490 ms. Two carets at both ends of that file send 0.2 KB to the daemon for each key, and until then sent 516 KB: the text between them.

Selecting text with the mouse has to follow the hand, so what is drawn over a file (Git marks, color squares, blame, the other places of a word) is kept in parts, and a selection that moves makes only the marks of its word again (`src/editor/decorations.ts`). Until December 31, 2026 each movement compared the whole file with its last commit, which took longer the further apart its changes were.

Pictures per second during a drag of four seconds, on a Windows computer without a graphics card whose screen shows 64, with other files open in tabs:

| File | SSH, before | SSH, now | WSL, before | WSL, now | Local, before | Local, now |
| --- | --- | --- | --- | --- | --- | --- |
| 1,000 lines, unchanged | 12 | 54 | 3 | 55 | 6 | 56 |
| 1,000 lines, 2 changed far apart | 6 | 57 | 5 | 59 | 4 | 56 |
| 1,500 lines, 150 changed | 4 | 58 | not measured | 58 | not measured | 57 |

Where the folder is makes no difference, because nothing goes over the connection while you select. Before, the unchanged file was slower the more files were open beside it.

On the same computer, over SSH, a small file shows 79 ms after the click on its name (463 ms before), and each time the window catches up with fast typing in the first file takes 13 ms of work (627 ms before, which left more than a minute of work after eighty letters).

Measure it yourself with the tar.gz of the Linux app:

```sh
scripts/measure-window.py outpost-desktop-<version>-linux-x86_64/bin/outpost --check
```

It opens the app on a display of its own (`Xvfb`) with an empty home folder, so your settings and your open windows are left alone. The budgets are loose, because CI computers are shared and slow: they catch a change that makes the window several times slower, not a few percent.
