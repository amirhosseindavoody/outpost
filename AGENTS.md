# Working on outpost

For coding agents, and people, who change outpost itself. It holds what you need before the first edit, and links to the pages with the detail. An agent that runs *inside* an outpost terminal and wants to drive the workspace reads [docs/agents/SKILL.md](docs/agents/SKILL.md) instead.

outpost is a desktop app (TSX on [Native Shell](https://nsh.dev), `nsh`) and a Rust daemon, `outpostd`, that owns the files, terminals and agents on the machine where the code lives. They talk over one strictly versioned protocol.

| Where | What |
| --- | --- |
| `App.tsx`, `src/`, `*.test.tsx` | The window |
| `ext/outpost-native/` | The Rust module that the window calls |
| `crates/outpostd`, `crates/outpost`, `crates/outpost-protocol` | The daemon, the command line and client library, the protocol |
| `windows/` | `outpost.exe`, which has the window and the client in one program |
| `docs/` | [The index](docs/README.md), [which file does what](docs/architecture/code-layout.md), [why it is built so](docs/architecture/decisions.md) |

## The environment: pixi

Every developer task is a [pixi](https://pixi.sh) task. pixi brings the compilers, GTK, Python and Native Shell in pinned versions and keeps them in `.pixi/` in the checkout. Don't install tools with `apt`, `brew`, `rustup` or `npm`, and don't call the system's `cargo`.

```sh
pixi run build                # outpost and outpostd, in target/debug
pixi run start /some/folder   # build, then open a window
pixi run lint                 # every check that is not a test
pixi run test                 # every test
pixi task list                # all the others
```

Run `lint` and `test` before you push. CI runs the same tasks. While you work, run the part you changed:

```sh
pixi run test-crates          # or test-native, test-app
pixi run cargo test --locked -p outpostd --test daemon some_name
pixi run nsh test Git.test.tsx --filter "part of a test's name"
pixi run check-app            # the types of the TSX app
```

A filter that matches no test ends green with "0 tests", so read the count. `nsh test` also prints many lines that start with `warn a signal was written in an effect`; they are old and harmless.

- **The first run in a checkout is long.** It builds Native Shell, about 10 minutes on Linux and up to 40 on Windows, and shows only "activating environment". Run it in the background with a long time limit, and follow `.pixi/tools/nsh-cli.log`.
- **A new tool or task** goes in `pixi.toml`. Run `pixi lock` and commit `pixi.lock` with it. What conda-forge doesn't have goes in `scripts/pixi/setup.py`.
- **Cargo is a fork** on your computer, so a second worktree builds in seconds. CI uses the usual one. If you suspect the fork, set `OUTPOST_CARGO=stock`.
- **Behind a proxy or in a sandbox:** pixi is also a conda-forge package, if `pixi.sh` is blocked. `nsh check` downloads the TypeScript compiler from npm. If it can't, set `NSH_TSC` to the `lib/tsc` of the npm package `@typescript/typescript-<system>-<processor>`.

More: [docs/building.md](docs/building.md).

## Rules for a change

- **Don't run `cargo fmt`.** The code isn't formatted with rustfmt, so it would rewrite files you didn't touch. Follow the style around your change.
- **A new request, or a changed one,** raises the protocol version. See [Versions](#versions).
- **Text in the window** is a key in `src/locales/en.ts` and in the four other catalogs. A test compares their keys.
- **Sizes in the window** go through `px(n)` from `src/uiScale.ts` or the theme's `space` and `fontSize`. A plain number doesn't grow when the user zooms the window.
- **A program that outpost starts in the background** goes through `outpost_protocol::local::background`, or a terminal window flashes on Windows. A test looks for others.
- **A new command or shortcut** changes the manual's lists: run `pixi run manual-lists`. The manual in `docs/manual` uses Simplified Technical English, which `pixi run check-manual` checks. See [docs/user-manual.md](docs/user-manual.md).
- **Source files stay under 1,500 lines.** The longer ones in `xtask/lines.txt` may only shrink; after they do, run `pixi run check-lines --update`.
- **A change that users see** changes its page in `docs/` in the same pull request.
- **Ideas may come from other apps, code may not.** outpost is MIT; Winc and Athas, which the docs compare it with, are GPL and AGPL.

## Try it in the real window

The app tests run without a window and with a stand-in for the daemon. For a change that people see or feel, look at the real app too. On Linux this opens it on a display of its own, with the real daemon, takes steps from standard input and saves a picture:

```sh
pixi run build
(
  try=$(mktemp -d) && mkdir -p $try/project $try/config/outpost
  echo "# Hi" > $try/project/README.md
  echo "{}" > $try/config/outpost/client.json    # not a first start, which asks questions
  export OUTPOST_RUNTIME_DIR=$try/run XDG_CONFIG_HOME=$try/config XDG_STATE_HOME=$try/state XDG_CACHE_HOME=$try/cache
  export OUTPOST_DAEMON=$PWD/target/debug/outpostd OUTPOST_ROOT=$try/project
  echo 'await app.press("id:entry-README.md"); await app.wait(500); await app.screenshot("'$try'/window.png")' |
    pixi run -e package nsh test App.tsx --target linux --headless
  ./target/debug/outpost stop; echo $try/window.png
)
```

The steps are those of the tests: `app.press("id:…")`, `app.waitFor`, `app.texts()`. The first time it builds a host for the window, which takes minutes.

**Keep away from the daemon that is in use.** The person at this computer may work in outpost, and you may run in one of its terminals. Without those folders, whatever you start joins their daemon, and `outpost stop` or `outpost restart` ends their terminals and agents. `scripts/linux-debug/app.sh` and `pixi run try-app` end every `outpostd` on the computer, whatever the folders, so run them only on a machine of your own.

## Versions

**The app's version** is in five files: `Cargo.toml`, `nsh.json` and three lock files. Change it only in a pull request of its own, just before a release. Write the new version in the first two, then have Cargo write the others:

```sh
for folder in . ext/outpost-native windows; do
  pixi run cargo update --workspace --manifest-path $folder/Cargo.toml
done
git diff --stat   # those five files and nothing else
```

**The protocol's version** is `VERSION` in `crates/outpost-protocol/src/lib.rs`. Raise it by one in the pull request that changes a request, a response or an event. Write the change in [docs/PROTOCOL.md](docs/PROTOCOL.md), which names the version in its title and in the `hello` line.

The app and the daemon refuse each other unless these versions are equal. So after a raise, a daemon that still runs has to be replaced, which ends its terminals, and users are asked about that after the update. Say so in the pull request. To try an app with a raised version on an SSH host, give it a matching Linux daemon in `OUTPOST_DAEMON_ARTIFACT`.

**Native Shell's version** is pinned exactly: `nsh-core` in `ext/outpost-native/Cargo.toml`, the `nsh-*` crates in `windows/Cargo.toml`, and `nsh` in `nsh.json`, `scripts/build-windows.sh` and the message in `crates/outpost/src/main.rs`. Change them together with the lock files. pixi then builds the new `nsh` by itself.

## GitHub's runners

Use them for a system you don't have. The [workflows](docs/building.md#what-runs-on-github):

| Workflow | Use it for |
| --- | --- |
| `ci.yml` | Checks of each pull request on Linux and Windows. By hand, on any branch, it also builds the downloads for Linux, macOS and Windows, which takes over an hour. |
| `windows-debug.yml` | A live Windows or Linux machine that you drive command by command |
| `intro-video.yml` | The website, its video and the manual. In a pull request it publishes nothing. |
| `release.yml` | Publishing. See [Ship it](#ship-it). |

### Debug on a live machine

```sh
scripts/windows-debug.sh start --minutes 120 --idle 30    # the runner has the commit you are on
scripts/windows-debug.sh run 'Get-ComputerInfo | Select-Object OsName'
scripts/windows-debug.sh run --timeout 1800 'cd $env:GITHUB_WORKSPACE; pixi run build; pixi run build-daemon'
scripts/windows-debug.sh run 'Start-Process "$env:GITHUB_WORKSPACE/windows/target/x86_64-pc-windows-msvc/release/outpost.exe" -ArgumentList $env:DBG_WORK; Start-Sleep 15'
scripts/windows-debug.sh shot app      # a picture: target/windows-debug/<id>/app.png
scripts/windows-debug.sh stop
```

`scripts/linux-debug.sh` does the same with bash on Ubuntu, where `"$DBG_TOOLS/app.sh"` builds, starts and drives the app. Its first `start` takes about 5 minutes, so give it `--timeout 900`. [docs/windows-debug.md](docs/windows-debug.md) has the rest: sending files, clicking and typing, and a Linux host for SSH.

- **It is public.** Commands, output and pictures go through a branch of a public repository. Never send a secret, and never print the runner's git config.
- **Don't change the runner's own checkout** (`git checkout`, `git apply`): its command loop works in there. Make a worktree beside it, as `app.sh checkout <branch>` does.
- **A long job** needs `--timeout`, up to 3600 seconds. Start anything longer in the background with its output in a file, and ask again.
- **Only one session** of each kind runs at a time. `status` says whether there is one. Don't stop or reuse one that you didn't start.
- **If you may push only to your own branch,** commit its name into `branches:` in `windows-debug.yml` (for a Linux session also in place of `claude/linux-debug` in the job's `name` and `runs-on`), and start with `WINDOWS_DEBUG_BRANCH=<your branch>` before you push any work there: the session ends by deleting that branch. Leave the commit out of your pull request.

### Other jobs for a runner

```sh
gh workflow run ci.yml --ref <branch>                     # all downloads, also for macOS and ARM
gh run download <run> -n windows-exe-x86_64               # or app-macos-arm64, app-linux-x86_64 …
gh run view <run> --log-failed
gh run rerun <run> --failed
```

There is no live session for macOS, so `ci.yml` by hand is the way to try something there. To try out a workflow, edit one of the four files on a branch: a new file leaves an entry in the Actions tab after it is gone.

## Ship it

1. **Branch and pull request.** One subject each. Start the description with what was before and what is now, in plain words, then how. Say what you tried and what you didn't.
2. **Checks.** Wait for all of them. A pull request that touches packaging, `pixi.lock`, `scripts/pixi` or `windows/` also builds every download, which takes about an hour.
3. **A red check** is yours until you have read its log. GitHub sometimes finds no Mac, and cancels the job after 15 minutes without a single step: run it again. A test that fails only sometimes gets a fix, not a skip.
4. **Merging and releasing are the maintainer's decisions.** Ask first. Merge with a merge commit, and watch the checks on `main` after it.

A release, once the maintainer asks for it: merge the pull request with the new version, wait until `main` is green, then run

```sh
gh workflow run release.yml --ref main -f version=v<version>
```

It builds everything again, creates the tag and the GitHub release, and publishes the website. That takes one to three hours, and can't be taken back. [docs/building.md](docs/building.md#update-a-published-release) has the files and the signing.
