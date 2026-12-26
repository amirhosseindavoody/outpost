# Terminal panel and terminal blocks

Terminals are shells the daemon runs (see [terminals](../concepts/terminals.md)). The window shows them in the terminal panel under the dock, or as tabs in the dock.

## The terminal panel

![The terminal panel under the editor](../images/ui-window.png)

- **Header**: **Terminal**, and buttons for a new terminal (`+`), split right and split down. The panel collapses when it has no terminals; **New terminal** in the palette (or `Ctrl+Shift+T` in a terminal) opens one.
- **Tabs**: one per terminal, named by the shell (OSC 0 or 2), with a close button. A terminal that reports a state (OSC 7501) shows a colored dot.
- **Splits**: each pane shows one terminal; **Move split** changes where a split sits. Drag the panel's top edge to change its height.
- **Footer**: **Find** (search the scrollback), **Capture keys** (send every key to the shell; `Escape` leaves), **Send line** (send the selected text), **Hold output** and **Follow output**.
- **Right-click** a tab for **Move to Editor Area** and **Close terminal**.

When the shell exits, the pane offers **Restart**. After a daemon restart the saved scrollback shows above the new shell, and a program that registered a resume command shows a **Resume** bar:

![The Resume bar offering to start the previous program again](../images/terminal-resume.png)

## Terminal blocks in the dock

**Move to Editor Area** turns a terminal into a dock tab, which splits and moves like any other block. Its header shows the title, the reported state and **Move to Panel**. A terminal a script opens with `outpost block new terminal --show` (or a package's terminal block) also opens here.

![A terminal moved into the dock](../images/terminal-in-dock.png)

## The Activity list

**Activity** in the status bar opens the Activity list as a dock tab: terminals and agent sessions grouped by state (Blocked, Error, Working, Done, Idle), with their messages. Click an item to go to it. The status bar shows how many are waiting.

![The Activity list with a blocked terminal and two idle sessions](../images/activity-block.png)

## Working with the mouse and keyboard

- Selecting copies; `Ctrl+Shift+V` pastes; `Ctrl+C` interrupts.
- `Ctrl+click` a path to open it at its line and column.
- The colors come from the [theme](../concepts/settings.md#themes-and-display-language).
- Full-screen programs (on the alternate screen) receive mouse clicks, drags and the wheel. **Select text** turns that off so you can select instead.

Scrollback limits and what survives restarts are in [terminal behavior](../behavior/terminals.md).
