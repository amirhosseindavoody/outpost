# The dock

The dock is the centre of the window. Everything that isn't the sidebar, the terminal panel or the status bar opens here as a tab: files and viewers, settings, diffs, Git history, the replace preview, agent sessions, explorers, terminals moved out of the panel, the Activity and Ports lists, and package blocks. See [blocks](../concepts/blocks.md) for what each kind is.

![A file and the Settings block side by side in two groups](../images/dock-split.png)

## Groups and tabs

- The dock holds one or more **groups**, split left-right or top-bottom, each with its own tab bar. Drag the edge between two groups to resize them.
- **One click** in the explorer opens a file as a **preview tab** (its title in italics), which the next preview replaces. Editing it, pinning it, pressing Enter, or opening it again keeps it.
- **Pinned tabs** stay at the start of their group.
- The tab on show has a close button; point at another tab for its own.
- A tab shows a dot while its file has unsaved changes, and an agent session's or terminal's tab shows its state.
- The right end of a tab bar has a "…" menu with the actions for the group and its tab.

## Moving tabs

Drag a tab:

- along its tab bar to reorder it;
- onto another group's tabs or middle to move it there;
- onto a group's left, right, top or bottom edge to split that group and put the tab in the new half.

A highlight shows where the tab will land before you let go.

![Dragging the Settings tab to the right edge of a group](../images/dock-drop-target.png)

The tab menu does the same without dragging: **Pin tab**, **Move tab left** and **right**, **Split right**, **Split down**, **Close**, **Close Others**, **Close to the Right**, **Close Saved** and **Close All**. The palette's Tabs group has matching commands, such as **Split editor right** and **Close other tabs**, and you can give any of them a key in Settings ▸ Keybindings.

## Blocks that open themselves

- `outpost block new … --show` from a terminal opens the new block in the dock; `--beside <id>` opens it in a group to the right of that block.
- **Open a new explorer** (palette) opens an explorer block; **Open another workspace beside this one** opens one for another host.
- **Move to Editor Area** in a terminal tab's menu moves that terminal into the dock.

![An explorer block in the dock, beside the sidebar's explorer](../images/dock-explorer-block.png)

## Look

Settings ▸ Local ▸ Interface sets the **pane style**: **Comfortable** draws each group as a rounded card with a gap around it, **Compact** runs groups edge to edge. **Animation** (Snappy, Natural or Off) sets how much menus, popovers and controls move.

## What is kept

The dock layout (groups, sizes, which tabs are where and which is active) is saved per workspace and restored when the workspace opens again. The daemon keeps a copy too, so a second window on the workspace starts with the same arrangement.
