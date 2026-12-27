#!/usr/bin/env python3
"""Records outpost's intro video: one continuous take of the real desktop app.

    scripts/intro-video/record.py OUT        # writes OUT/intro.mp4, poster.jpg and VERSION
    scripts/intro-video/record.py OUT --until 5   # stops after step 5, to try the scene

It needs a build (`cargo build --locked`), Native Shell, an X display of
1440x900 in $DISPLAY, and ffmpeg, xdotool, wmctrl, openbox and the X tools; see
.github/workflows/intro-video.yml. The folder $DBG_WORK holds the project, the
settings and the raw takes.

scene.py says what happens, workspace.py makes the project it happens in, and
demo_agent.py is the scripted agent it talks to.
"""

import argparse
import os
import re
import signal
import subprocess
import sys
import tempfile
import time
import traceback
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parent.parent
sys.path.insert(0, str(HERE))
WORK = Path(os.environ.setdefault("DBG_WORK", str(Path(tempfile.gettempdir()) / "outpost-intro-video")))
os.environ.setdefault("DISPLAY", ":99")
os.environ.setdefault("DBG_START_MINUTES", "35")
os.environ.update(XCURSOR_THEME="DMZ-White", XCURSOR_SIZE="32")

import scene  # noqa: E402
import workspace  # noqa: E402
from desktop import TOOLS, App, SceneError, run, screenshot  # noqa: E402

WIDTH, HEIGHT, CAPTION = 1440, 900, 60
FPS = 30


def start_app():
    """Starts outpost on a fresh project. The first start builds the desktop app, which takes minutes."""
    stop_app()  # before its settings and state go, or it writes them again
    project = workspace.make(WORK)
    with open(WORK / "start.log", "a") as log:
        done = subprocess.run([TOOLS / "app.sh", "start", project], stdout=log, stderr=log)
    if done.returncode != 0:
        raise SceneError(f"outpost did not start:\n{(WORK / 'app.log').read_text()[-3000:]}")
    app = App(WORK)
    window, _, _ = app.window()
    run("wmctrl", "-i", "-r", window, "-b", "add,fullscreen")
    time.sleep(1)
    app.wait_for("id:entry-README.md", 60)
    return app


def stop_app():
    subprocess.run([TOOLS / "app.sh", "stop"], capture_output=True)


def warm_up():
    """Builds the app and installs the language servers before anything is filmed."""
    app = start_app()
    app.ask('await app.press("id:status-trust"); await app.chooseMenuItem("Trust workspace");')
    app.ask('await app.press("id:entry-main.py");')
    deadline = time.monotonic() + 180
    # A Python file starts two servers, ty and ruff, and both are downloads.
    while True:
        servers = app.ask('if (!app.shows("id:lsp-servers-panel")) await app.press("id:status-lsp");'
                          'await app.wait(500); return app.texts().filter((text) => text.startsWith("Running")).length;')
        if servers >= 2:
            break
        if time.monotonic() > deadline:
            raise SceneError("the language servers did not start")
        time.sleep(3)
    stop_app()


def take(number, until):
    """Films the scene once and returns the raw file, the captions' times and its length."""
    app = start_app()
    app.mouse.glide(1150, 640)
    time.sleep(8)  # the window settles: Git status, fonts, the first index
    raw, log = WORK / f"take-{number}.mkv", WORK / f"take-{number}.log"
    recorder = subprocess.Popen(
        ["ffmpeg", "-y", "-nostats", "-f", "x11grab", "-draw_mouse", "1", "-framerate", str(FPS),
         "-video_size", f"{WIDTH}x{HEIGHT}", "-i", os.environ["DISPLAY"],
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", "-pix_fmt", "yuv420p", str(raw)],
        stdin=subprocess.DEVNULL, stderr=open(log, "w"))
    marks = []
    try:
        # ffmpeg says when the first frame was, by the clock on the wall.
        while not (first := re.search(r"start: (\d+\.\d+)", log.read_text())):
            if recorder.poll() is not None:
                raise SceneError(f"ffmpeg could not film the display:\n{log.read_text()[-1500:]}")
            time.sleep(0.05)
        began = float(first[1])
        for index, (caption, action) in enumerate(scene.STEPS[:until], 1):
            marks.append((time.time() - began, caption))
            print(f"{marks[-1][0]:6.1f}s  {index:2}. {caption}", flush=True)
            action(app)
        time.sleep(1.5)
    except Exception:
        screenshot(WORK / f"take-{number}-failed.png")
        raise
    finally:
        recorder.send_signal(signal.SIGINT)
        recorder.wait(30)
        stop_app()
    return raw, marks


def seconds(video):
    return float(run("ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video))


def encode(raw, marks, out, version):
    """Puts the captions in a bar under the picture and writes the files for the website."""
    length = seconds(raw)
    font = REPO / "assets" / "fonts" / "Geist-Medium.ttf"
    filters = [f"pad={WIDTH}:{HEIGHT + CAPTION}:0:0:color=0x16181d"]
    for index, (start, caption) in enumerate(marks):
        end = marks[index + 1][0] if index + 1 < len(marks) else length + 1
        text = WORK / f"caption-{index}.txt"
        text.write_text(caption)
        filters.append(f"drawtext=fontfile={font}:textfile={text}:expansion=none:fontsize=25:fontcolor=white:"
                       f"x=(w-tw)/2:y={HEIGHT}+({CAPTION}-lh)/2:enable='between(t,{start:.2f},{end - 0.01:.2f})'")
    filters += ["fade=in:st=0:d=0.4", f"fade=out:st={length - 0.6:.2f}:d=0.6"]
    out.mkdir(parents=True, exist_ok=True)
    video = out / "intro.mp4"
    run("ffmpeg", "-v", "error", "-y", "-i", raw, "-vf", ",".join(filters), "-r", FPS, "-an",
        "-c:v", "libx264", "-preset", "slow", "-crf", 23, "-pix_fmt", "yuv420p", "-movflags", "+faststart",
        "-metadata", f"title=outpost {version}", video)
    # The poster shows the app at work, not the start page that the video opens on.
    ends = {caption: marks[index + 1][0] if index + 1 < len(marks) else length - 1
            for index, (_, caption) in enumerate(marks)}
    poster = ends.get(scene.POSTER, length - 1)
    run("ffmpeg", "-v", "error", "-y", "-ss", f"{poster - 0.3:.2f}", "-i", video, "-frames:v", 1, "-q:v", 3, out / "poster.jpg")
    (out / "VERSION").write_text(version + "\n")
    return video


def main():
    parser = argparse.ArgumentParser(description="Records outpost's intro video.")
    parser.add_argument("out", type=Path)
    parser.add_argument("--takes", type=int, default=3, help="how often to try before giving up")
    parser.add_argument("--until", type=int, help="stop after this step")
    parser.add_argument("--warm", action="store_true", help="the app and the language servers are already there")
    options = parser.parse_args()

    WORK.mkdir(parents=True, exist_ok=True)
    version = re.search(r'^version = "(.+)"', (REPO / "Cargo.toml").read_text(), re.M)[1]
    desktop = subprocess.Popen(["openbox"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        run("xsetroot", "-solid", "#2b3a55", "-cursor_name", "left_ptr")
        if not options.warm:
            warm_up()
            print("outpost is built and its language servers are installed", flush=True)
        for number in range(1, options.takes + 1):
            print(f"take {number}", flush=True)
            try:
                raw, marks = take(number, options.until)
                break
            except (SceneError, subprocess.SubprocessError):
                traceback.print_exc()
        else:
            sys.exit(f"no good take in {options.takes}")
        video = encode(raw, marks, options.out, version)
        print(f"{video}: {seconds(video):.0f} s, {video.stat().st_size / 1e6:.1f} MB, outpost {version}")
    finally:
        stop_app()
        desktop.terminate()


if __name__ == "__main__":
    main()
