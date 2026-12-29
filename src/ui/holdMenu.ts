// The menu of a row or a tab: the right button opens it, and so does a finger
// held still on it, since a touchscreen has no second button.
import type { GestureResponderEvent, Point } from "nsh";

/** How long a finger rests, as on phones. */
export const HOLD_MS = 500;
/** How far it may wander meanwhile. */
const WANDER = 10;

let timer: ReturnType<typeof setTimeout> | undefined;
let from: Point | null = null;
/** When a hold last opened a menu: Windows' own right click for a hold opens no second one. */
let opened = 0;
/** The finger that opened a menu is still down: its lift is no press. */
let holding = false;

function forget() {
  clearTimeout(timer);
  timer = undefined;
}

/** Whether the press that comes now is only the end of a hold. */
export function endsHold(): boolean {
  return holding;
}

/** The press comes with the lift or right after it. */
function lifted() {
  forget();
  if (holding) setTimeout(() => { holding = false; }, 100);
}

export function holdMenu(open: (at: Point) => void) {
  return {
    onContextMenu: (event: { pagePosition: Point }) => {
      forget();
      if (Date.now() - opened > 1500) open(event.pagePosition);
    },
    onTouchStart: (event: GestureResponderEvent) => {
      forget();
      holding = false;
      const touch = event.nativeEvent;
      if (touch.pointerType !== "touch" || touch.touches.length > 1) return;
      from = { x: touch.pageX, y: touch.pageY };
      const at = from;
      timer = setTimeout(() => {
        timer = undefined;
        opened = Date.now();
        holding = true;
        open(at);
      }, HOLD_MS);
    },
    onTouchMove: (event: GestureResponderEvent) => {
      const touch = event.nativeEvent;
      if (timer && from && Math.hypot(touch.pageX - from.x, touch.pageY - from.y) > WANDER) forget();
    },
    onTouchEnd: lifted,
    onTouchCancel: lifted,
  };
}
