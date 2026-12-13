# Design

Native Shell 0.9 renders the TSX desktop app. A Rust extension runs blocking daemon requests off the UI thread. On Linux the launcher and SSH gateway connect to the same per-user Unix socket. A lock held for the daemon's lifetime serializes startup. The daemon serves concurrent connections, each with its own workspace and terminals. The workspace registry, reconnection, and session recovery are future milestones. [Native Shell's Rust extension model](https://nsh.dev/docs/nshm.md)

The socket lives in a private user-owned directory. Remote connections inherit OpenSSH's authentication and host-key verification. A connection grants shell access as the daemon user. Directory and file reads use a workspace directory handle to constrain paths, while terminal processes run with the daemon user's ordinary OS permissions. The daemon reads shell settings from its own machine. [Protocol](PROTOCOL.md)

## Built-in editor

Use Native Shell's Rust-backed `Editor` in the TSX app. M0 feeds it daemon-loaded files in read-only mode. Its built-in highlighter uses the file name to infer the language. The widget provides desktop text input, IME, selections, and code rendering as the editor grows. [Native Shell Editor](https://nsh.dev/elements/editor.md)

For editing and LSP, keep authoritative, revisioned rope buffers in the daemon. The client will apply input locally and send range edits. The daemon will own save conflict checks, recovery, and language-server document versions on the same host as the tools. Start with snapshot-sized buffers and measure transfer and memory before building paged reads. Keep viewport highlighting in the client and evaluate tree-sitter for grammars the Native Shell highlighter lacks.

A custom editor in the Rust extension would give direct control over rendering and the buffer API, with separate work for input, accessibility, and Windows integration. A WebView editor would add a browser runtime and a second UI stack. Native Shell's existing widget lets outpost start with a native editor and focus on the client–daemon buffer API.
