// Vim's keys outside the editor: the file tree, previews and the Git log.
// The place you clicked last, or a page that just opened, has them; the file
// tree has them otherwise.
import { effect, keymap, Scroll, signal, untracked, type JSX, type ScrollRef } from "nsh";
import type { Zoom } from "../blocks/ZoomPane";

export type Place = {
  /** Down (or up) this many lines or rows. */
  move: (steps: number) => void;
  /** Right (or left): into a folder, or along a wide page. */
  side?: (steps: number) => void;
  /** Half a page down or up. */
  half: (direction: 1 | -1) => void;
  edge: (end: boolean) => void;
  open?: () => void;
  find?: () => void;
};

const LINE = 48;
const here = signal<Place | null>(null);

/** Gives a place the keys, as clicking in it does; null gives them to the file tree. */
export function takeKeys(place: Place | null) {
  if (untracked(here) !== place) here.set(place);
}

/** Has the keys from when it shows until it is gone or another place takes them. */
function whileShown(place: Place) {
  effect(() => {
    untracked(() => takeKeys(place));
    return () => { if (untracked(here) === place) takeKeys(null); };
  });
}

/** A page that scrolls down, by wheel and by Vim's keys. */
export function KeyScroll(props: { testID?: string; style?: Parameters<typeof Scroll>[0]["style"]; contentStyle?: Parameters<typeof Scroll>[0]["contentStyle"]; children: JSX.Element | JSX.Element[] }) {
  let ref: ScrollRef | undefined;
  let offset = 0;
  let page = 600;
  const by = (distance: number) => {
    offset = Math.max(0, offset + distance);
    ref?.scrollTo({ y: offset, animated: false });
  };
  const place: Place = {
    move: (steps) => by(steps * LINE),
    half: (direction) => by((direction * page) / 2),
    edge: (end) => { if (end) ref?.scrollToEnd({ animated: false }); else by(-offset); },
  };
  whileShown(place);
  return (
    <Scroll testID={props.testID} ref={(next) => { ref = next; }} style={props.style} contentStyle={props.contentStyle}
      onScroll={(event) => { offset = event.offset.y; page = event.size.height; }} onLayout={(event) => { page = event.bounds.size.height; }} onMouseUp={() => takeKeys(place)}>
      {props.children}
    </Scroll>
  );
}

/** Lets Vim's keys move a zoomed picture or a PDF. */
export function zoomPlace(zoom: Zoom, height: () => number): Place {
  const place: Place = {
    move: (steps) => zoom.move(0, -steps * LINE),
    side: (steps) => zoom.move(-steps * LINE, 0),
    half: (direction) => zoom.move(0, (-direction * zoom.pane().height) / 2),
    edge: (end) => zoom.move(0, end ? -height() * zoom.view().scale : height() * zoom.view().scale),
  };
  whileShown(place);
  return place;
}

/** Binds the keys while no text is being written. */
export function bindPlaceKeys(options: { enabled: () => boolean; tree: () => Place | null }) {
  effect(() => {
    if (!options.enabled()) return;
    const place = here() ?? options.tree();
    if (!place) return;
    let count = "";
    let pressedG = 0;
    const times = () => {
      const number = Math.min(Number(count || 1), 9999);
      count = "";
      return number;
    };
    const digits = Object.fromEntries([..."0123456789"].map((digit) => [digit, () => { if (digit !== "0" || count) count += digit; }]));
    return keymap.bind({
      ...digits,
      j: () => place.move(times()),
      k: () => place.move(-times()),
      h: () => place.side?.(-times()),
      l: () => place.side?.(times()),
      "ctrl+d": () => place.half(1),
      "ctrl+u": () => place.half(-1),
      "shift+g": () => { count = ""; place.edge(true); },
      g: () => {
        const now = Date.now();
        if (now - pressedG < 800) place.edge(false);
        pressedG = now - pressedG < 800 ? 0 : now;
      },
      o: () => place.open?.(),
      "/": () => place.find?.(),
    }, { when: "notEditing", overFocused: true, repeat: true });
  });
}

