# How fast outpost is

Measured from outside, by what is on the screen, with the packaged Linux app on December 29, 2026, and the last three on January 1, 2027. The computer was a cloud machine with four processor cores and **no graphics card**, so every frame was drawn by the processor; a computer with a screen of its own is quicker.

| What | Measured | Budget in CI |
| --- | --- | --- |
| Start to a drawn window | 148 ms | 3000 ms |
| Start to the folder's files on screen | 197 ms | 4000 ms |
| Opening a 1 GB file | 99 ms | 3000 ms |
| Key press to the letter on screen | 12.8 ms | 80 ms |
| Wheel to the moved text on screen | 8.9 ms | 80 ms |
| Memory of the window, a folder open | 109 MB | 260 MB |
| Memory of the window, a 100 MB file open too | 131 MB | 330 MB |
| Another folder, the first visit | 82 ms | 600 ms |
| Another folder that was visited before | 28 ms | 200 ms |
| Memory of the window, eight folders open | 170 MB | 500 MB |

Each time is the middle one of several tries: three starts, forty letters, forty turns of the wheel. The first start after the computer was switched on takes longer, since the program is read from the disk. Memory is the window's own share; the daemon that serves the folder has [budgets of its own](building.md#speed-and-size-checks), such as listing 50,000 files and searching them.

Going to another folder that the window has loaded asks the daemon for nothing, so it takes as long on a remote machine as here. Over SSH to a computer 40 ms away and back, from the press to the folder's files and its tab, measured with the debug build and a test tool that itself takes about 230 ms of each time:

| | Before | Now |
| --- | ---: | ---: |
| A folder that was visited before | 2,300 ms | 245 ms |
| A folder that was not | 2,300 ms | 400 ms |

Before, each of them made three new SSH connections. Now all folders of a machine share one, and a folder that you leave stays loaded ([how](behavior/connection-and-restore.md#switching-workspaces)).

On Windows, a folder that was visited before shows 47 to 108 ms after the click, and as fast when it is in WSL or on an SSH host. That was on one of GitHub's machines without a graphics card, on January 2, 2027, and looking at the screen takes up to 24 ms of it.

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

A Markdown file had a cause of its own until January 1, 2027: the list of its headings above the explorer's files read the whole file again, twice for each heading, whenever the caret moved. Now it reads the file once for each change of the text, and a caret that moves only asks which heading it is under (`src/markdown/Contents.tsx`). Selecting text with the mouse and typing, in files opened over SSH on the same kind of computer, and how long the window went on working after the last movement or letter:

| File | Headings | Pictures per second, before | Now | Seconds busy after a drag of 4 seconds, before | Now | Seconds busy after typing 80 letters, before | Now |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `README.md`, 88 lines | 7 | 17 | 37 | 9 | 0 | 4 | 0 |
| `docs/building.md`, 326 lines | 22 | 5 | 47 | more than 59 | 0 | more than 59 | 0 |
| Tables, code and links, 480 lines | 30 | 5 | 49 | more than 59 | 0 | 52 | 0 |
| `docs/PROTOCOL.md`, 212 long lines | 6 | 6 | 48 | more than 59 | 0 | 37 | 0 |
| `docs/building.md` saved as `.txt` | none | 50 | 51 | 0 | 0 | 0 | 0 |

In WSL and in a local folder `docs/building.md` was as slow (5 and 4 pictures per second, busy for more than 59 seconds) and is as fast now (49 in both, 0 seconds). The same old code was as slow on Linux.

Measure it yourself with the tar.gz of the Linux app:

```sh
scripts/measure-window.py outpost-desktop-<version>-linux-x86_64/bin/outpost --check
```

It opens the app on a display of its own (`Xvfb`) with an empty home folder, so your settings and your open windows are left alone. The budgets are loose, because CI computers are shared and slow: they catch a change that makes the window several times slower, not a few percent.
