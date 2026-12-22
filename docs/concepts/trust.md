# Workspace trust

Opening a folder shouldn't run its code. A new workspace therefore starts **restricted**, and you choose whether to trust it. The daemon remembers the choice for that root.

| Choice | What runs |
| --- | --- |
| **Restricted** (default) | Files, editing, Git, search and terminals work. Language servers, workspace extensions, extension blocks, agents that need trust (such as Copilot), and environment activation stay off. |
| **Trusted** | Everything. New terminals get the project's environment (see below). |
| **Blocked** | As restricted, and terminals don't start either. A banner says so. |

The status bar shows a badge while a workspace is restricted or blocked. Click it to trust, restrict or block.

![The trust badge in the status bar of a restricted workspace](../images/ui-trust-restricted.png)

## Environment activation

In a trusted workspace, each new terminal gets the project's tools, when they are on `PATH`:

- `.venv/bin` on `PATH`.
- **mise** with `mise.toml` or `.mise.toml`.
- **direnv** with `.envrc`.
- **pipenv** with a `Pipfile`, and **poetry** with `poetry.lock` or `[tool.poetry]` in `pyproject.toml`: the daemon asks each for its virtualenv, puts its `bin` on `PATH` and sets `VIRTUAL_ENV`.

The daemon gives each tool 5 seconds and ignores a failure. The status bar shows which environment it found.

## Where else trust matters

- Workspace extensions in `.outpost/extensions/` load only in a trusted workspace. User extensions (installed on the host) load in every workspace, and their commands and event handlers run there, but extension blocks of either kind run only in a trusted workspace. See [extensions](extensions.md).
- A workspace's `.outpost/settings.json` can never set a shell, shell arguments or language servers, trusted or not. Those come only from the daemon config on the host. See [settings](settings.md).
