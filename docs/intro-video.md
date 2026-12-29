# The intro video

The website opens with a video of the real desktop app: one take, a visible pointer, real typing, and captions under the picture. Nobody records it by hand. Each release films the version it just published and puts the video on the website.

## What a release does

The last job of `.github/workflows/release.yml` calls `.github/workflows/intro-video.yml` once the GitHub release is out:

1. **Record.** An Ubuntu runner builds outpost from the released commit, starts it on a virtual display and films it while `scripts/intro-video/record.py` works in it.
2. **Publish.** `scripts/publish-site.sh` copies `site/`, the [user manual](user-manual.md) and the video into the `gh-pages` branch. The job pushes it and waits until GitHub Pages has built it.

So a release publishes the whole of `site/`, not only the video. Only the newest video stays in the branch's files, at `video/intro.mp4`.

The recording can't hold up the release, which is already out when it starts. If it fails, the run shows a warning, `site/` is still published, and the website keeps the last good video. Without any video, the page leaves its section out.

To record and publish again by hand, open the Actions tab, pick **Intro video and website** and press **Run workflow**.

## How the recording works

| File | What it does |
| --- | --- |
| `scripts/intro-video/scene.py` | The steps: a caption and what the pointer and keyboard do |
| `scripts/intro-video/workspace.py` | Makes the small Python project and outpost's settings |
| `scripts/intro-video/demo_agent.py` | The agent, a script that speaks the Agent Client Protocol |
| `scripts/intro-video/desktop.py` | Moves the pointer, types, and asks the app where things are |
| `scripts/intro-video/record.py` | Starts the app, films the scene and adds the captions |

The pointer and keys are real X input. The places to click come from the running app, by test ID, so the scene survives a button that moved. It breaks when a test ID it uses is renamed or removed. Each step waits for what it is meant to show, so a take where something did not happen is thrown away. The recorder tries up to three takes and then fails.

The first start downloads the language servers and builds the desktop app. That happens before the filming.

## Change the scene

A pull request that touches the recorder, `site/`, the manual or the workflow records a video and puts the site together, and publishes nothing. Both are on the run's page, as `intro-video` and `website`. When a recording fails, `recording-failure` has the raw takes, a picture of the screen where each one stopped, and the logs.

To try it on a Linux computer, install what the workflow's install step lists, then:

```sh
cargo build --locked
Xvfb :99 -screen 0 1440x900x24 &
DISPLAY=:99 scripts/intro-video/record.py /tmp/video
DISPLAY=:99 scripts/intro-video/record.py /tmp/video --warm --until 5   # again, only the first five steps
```

It stops any outpost that is running on the computer, as `scripts/linux-debug/app.sh` does.

## The website's screenshots

`scripts/site-screenshots/take.py` takes the pictures in `site/screenshots` from the same app, the same way, on the same project with some more files and history. Nothing runs it for you: run it after a change to how the window looks, look at every picture, and commit them. It needs a build and a display, as above:

```sh
DISPLAY=:99 scripts/site-screenshots/take.py site/screenshots
cp site/screenshots/lsp-lint.png docs/screenshots/   # the language servers' page shows it too
```
