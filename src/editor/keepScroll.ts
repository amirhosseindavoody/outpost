// A drag that passes the edge of an editor scrolls it, as it should for a drag
// that is looking for a place in the text. A view on its way to the other side
// of the window is not, so the editors go back to where they were.
import { effect, type Accessor } from "nsh";
import type { EditorRef } from "nsh/base";

export function keepEditorScroll(refs: ReadonlyMap<string, EditorRef>, passing: Accessor<boolean>) {
  effect(() => {
    if (!passing()) return;
    const kept: Array<() => void> = [];
    for (const ref of refs.values()) {
      void ref.scrollOffset().then((at) => kept.push(() => ref.setScrollOffset(at))).catch(() => {});
    }
    return () => { for (const restore of kept) restore(); };
  });
}
