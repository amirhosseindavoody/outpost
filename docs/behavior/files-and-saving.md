# Files, buffers and saving

## One buffer per file, shared

When you open a text file, the daemon loads it into a **buffer** shared by every window on that workspace. Each buffer has a revision number. The editor applies your typing at once. When you pause, it sends the edits it made, one for each caret or replaced match, with the revision they were based on and a hash of the text they apply to. If the hash doesn't match, or something other than an edit changed the text, the whole text goes instead. Before a save, the window compares the text that the edits made with the text on screen, and sends the whole text if they ever differ, so what is on the disk is what you saw. Two windows editing the same file therefore stay in step, and neither can overwrite a revision it hasn't seen.

## Saving

**Save** writes the buffer the daemon holds, in the file's original encoding and line ending:

- Encodings: UTF-8 (with or without a BOM), UTF-16 LE and BE, and Latin-1. The status bar shows the encoding and line ending. The palette's Encoding group has **Reload as …** (read the file again in another encoding) **Save as …** (change the encoding or BOM) and **Set line ending to …**; both mark the buffer unsaved.
- The editor always works in LF; the original line ending comes back on save.
- Before writing, the daemon checks that the file on disk hasn't changed since it was loaded.

Format on save (Settings ▸ Local ▸ Editor) formats the file first, with the [formatter](language-servers.md#formatting) for it.

## Conflicts

If the file changed on disk while you had unsaved edits, the editor shows **The file changed on disk** above the text (or **The daemon has a newer version** after a reconnect, when your draft is stale):

| Choice | Result |
| --- | --- |
| **Compare** | Show your draft and the other version side by side. |
| **Reload disk** / **Use daemon version** | Take the other version and drop your edits. |
| **Keep my edits** | Keep your draft and treat the other version as the new baseline, so your next save overwrites it. |

A file without unsaved edits simply reloads when it changes on disk.

## Changes made outside outpost

The daemon watches the workspace's folders on the host that has them, and tells every window what changed. The window then reads only that: it lists the folders whose entries changed, checks the open files that were written, and asks Git for the status again. So a file an agent makes in a terminal appears in the explorer, and a `git commit` typed in a shell empties Source Control, both without a refresh and without the window asking on a timer.

- Folders your ignore rules leave out, and `.git`, `node_modules`, `vendor`, `target`, `build` and `dist`, aren't watched. Files made there show after **Refresh**.
- A burst, such as a checkout or a build, is gathered for 60 ms and arrives as one change. If it touches more than 400 paths the window looks at everything it shows again.
- If the host can't watch every folder (the kernel allows a user only so many, `fs.inotify.max_user_watches`), or the file system reports no changes, as NFS doesn't for another machine's writes, the window checks the file you are editing itself. It does the same for a [file outside the workspace](../concepts/workspaces-and-hosts.md#files-outside-the-workspace).

Scripts and package blocks hear the same changes as the event `files.changed`: `outpost events --topic files.changed`.

## Unsaved work survives

The daemon checkpoints every dirty buffer, and every untitled buffer, in its private state folder. If the window closes, the connection drops or the daemon restarts, the drafts come back the next time the file opens. Untitled buffers must be given a path before they can be saved.

## Large files

A file over 1 MiB opens in the **large file view** instead of a buffer:

- The file stays on disk; the view reads it a page (up to 1 MiB) at a time and can jump to a line or search forward in 64 MiB steps.
- Edits are kept as byte-range replacements and written to a journal before they apply.
- Save checks the size and modification time, writes through a temporary file and renames it into place, then deletes the journal.
- If the window or daemon stops with unsaved edits, the next open offers to recover or discard them.
- A file with a NUL byte in its first 64 KiB is treated as binary and opens in the hex viewer.

## Explorer operations

- The Explorer's paths stay inside the workspace: no `..`, and symlinks can't lead out. A file behind such a link still opens, under its own full path.
- Rename, move and paste never overwrite; a name clash asks whether to **Overwrite** or **Skip**.
- An entry with unsaved edits in it can't be renamed, moved or deleted until you save or discard them.
- Delete removes a folder and everything in it.
- New file and new folder create missing parent folders (`a/b/c.txt`).
- Copies between hosts never replace an existing file and stop past 2000 files or 1 GiB.

## Multi-file edits

Rename Symbol, code actions that touch several files, and Replace in Files all preview their changes first. On apply, the daemon checks each buffer's revision and each file's bytes, writes everything, and rolls every file back if any step fails.
