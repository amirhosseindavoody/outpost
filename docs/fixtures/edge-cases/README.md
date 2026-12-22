# Viewer edge cases

Files that each test one way a file can mislead a viewer. `crates/outpostd/src/workspace.rs` stats every one of them and checks what outpost decides; open them in outpost to see each viewer.

| File | What it tests | What outpost does |
| --- | --- | --- |
| `photo.txt` | A PNG named `.txt` | Sniffs the bytes and opens the image viewer |
| `truncated.png` | A PNG cut short after its header | The image viewer says it cannot be drawn and offers Open With (hex) |
| `colors.log` | Build output with color codes, a progress bar and a title escape | Opens in Colored output: colors drawn, the rest dropped, the bar at 100% |
| `nul-in-text.txt` | Text with a NUL byte | Treated as binary, opens in hex |
| `latin1.txt` | Text in Latin-1, not UTF-8 | Not UTF-8 and no byte order mark, so it is not guessed at: it opens in hex |
| `crlf.txt` | Windows line endings | Text, CRLF kept |
| `bom.txt` | A UTF-8 byte order mark | Text, the mark kept on save |
| `empty.txt` | Nothing at all | Text: opens in the editor |
| `sample.zip` | A zip with folders and a member named `../escape.txt` | Opens as a folder; the member shows as `escape.txt`, inside the archive |

A broken symlink is made by the test itself, since a checkout on Windows cannot hold one.
