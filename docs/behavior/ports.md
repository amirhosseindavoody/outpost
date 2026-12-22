# Ports and tunnels

## Which ports show up

The daemon lists TCP ports in the listening state that belong to programs started from the workspace's terminals, including their child processes. It finds them through `/proc/net/tcp`, `/proc/net/tcp6` and each process's open files, so nothing has to be configured. A dev server you start in a terminal appears; a database the system runs does not.

The status bar shows the number of ports while there are any. Clicking it opens the **Ports** block in the dock, with each port's address, the command that listens on it and the terminal it came from.

![The Ports block listing a server started in a terminal](../images/ports-block.png)

## Opening a port

| Workspace | What **Open** does |
| --- | --- |
| Local | Opens `http://localhost:<port>`. |
| SSH | Starts `ssh -N -L` to the host, on the same local port when it's free or any free port otherwise, waits up to 15 seconds for it to accept connections, then opens the local address. |

**Copy** puts the address on the clipboard instead. A tunnel stays up until you **Stop** it in the Ports block or the window closes.

## Links printed by programs

Separately from ports, a program that opens a link through `$BROWSER` (or runs `outpost open <url>`) shows the link in a bar at the top of the window with **Open in browser**, **Copy link** and **Dismiss**. The program gets back which one you chose. See [connections](../architecture/connections.md#links-from-remote-programs).

![A link from a terminal offered in the window](../images/url-offer.png)
