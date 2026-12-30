# The user manual

The [user manual](https://amirhosseindavoody.github.io/outpost/manual/) is for people who use outpost. The other pages in `docs/` are for people who work on it. The manual's chapters are the Markdown files in [`docs/manual`](manual/index.md), so a change to the app and its chapter can go in one pull request.

## How the pages are made

`scripts/manual/build.py` turns the chapters into HTML with Python 3 alone. `scripts/publish-site.sh` calls it, so each release publishes the manual of its own version. The website gets a page for each chapter, a search, and the whole manual as one Markdown file.

```sh
pixi run check-manual       # what CI runs
pixi run manual-lists       # writes the lists of shortcuts and commands again
pixi run manual /tmp/manual # makes the pages, to look at them
```

To look at the pages with the rest of the site, copy `site/` beside them and serve the folder:

```sh
cp -r site /tmp/site && pixi run manual /tmp/site/manual
python3 -m http.server --directory /tmp/site
```

The check fails when:

- the lists of [shortcuts](manual/shortcuts.md) and [commands](manual/commands.md) differ from `src/keybindings.ts` and `src/state/commands.ts`;
- a link, a section or a picture is missing, or no chapter shows a picture;
- a name in bold is not a name that the app shows;
- a sentence breaks one of the language rules below.

`build.py` reads the Markdown that the chapters use and refuses the rest. A new chapter goes in its list `CHAPTERS`.

## The language

The manual uses Simplified Technical English (ASD-STE100), which is easier for people who read English as a second language and for translation. `scripts/manual/language.py` checks the main rules:

- A step has 20 words or fewer, any other sentence 25. A paragraph has 6 sentences or fewer.
- One instruction in a sentence, as an order: "Click **Save**."
- One word for one thing: "select", not also "choose" and "pick". The list of words is in the script.
- No contractions, no semicolons, no "-ing" forms, and no passive with "by".

The script doesn't hold the dictionary of STE, so it can't find every word that the dictionary leaves out.

## The pictures

`scripts/manual/pictures.py` takes the pictures from the real desktop app, at twice their size so that they are sharp. The scenes are in `scripts/manual/scenes.py`, and `scripts/manual/quay.py` makes the project they show. Nothing runs it for you: run it after a change to how the window looks, look at every picture, and commit them.

```sh
pixi run manual-pictures docs/manual/images
pixi run manual-pictures docs/manual/images start git   # some scenes
```

It needs what the [intro video's recorder](intro-video.md) needs, and LibreOffice.

`--keep` leaves the app open for the next run, so the display has to stay too. Start one yourself for that:

```sh
pixi shell -e screen
Xvfb :98 -screen 0 2600x1800x24 &
DISPLAY=:98 scripts/manual/pictures.py docs/manual/images --keep start git
```

The scene `remote` also needs an SSH host with the name `pier` that `ssh pier` reaches with a key, such as a second user on the same computer. It must have a small Git project in `/srv/boats` with a file `fleet.py`.
