import { Overlay, View, keymap, signal, untracked } from "nsh";
import { ColorArea, ColorField, ColorPicker, ColorSlider, ColorSwatch, type EditorBounds, type EditorPosition } from "nsh/base";
import type { FileEditorState } from "../FileEditor";
import { t } from "../i18n";
import { colors, fontSize, radius, space } from "../theme";
import { PanelFrame, Scrim } from "../ui";
import { SWATCH, findColors, hexOf, parseColor, swatches, writeLike, type ColorText } from "./colors";
import { px } from "../uiScale";

type Chosen = { path: string; color: ColorText; anchor: EditorBounds["pageBounds"] };

/** The squares before the colors in a file, and the picker they open. */
export function createColorTools(host: { editor: FileEditorState; enabled: () => boolean }) {
  const { editor } = host;
  const open = signal<Chosen | null>(null);
  let last: { path: string; text: string; found: ColorText[] } | null = null;

  function colorsIn(path: string, text: string): ColorText[] {
    if (last?.path !== path || last.text !== text) last = { path, text, found: findColors(path, text) };
    return last.found;
  }

  const textOf = (path: string) => editor.files().find((file) => file.path === path)?.value;
  const writable = (path: string) => !editor.files().find((file) => file.path === path)?.readOnly && !editor.viewReadOnly(path);

  async function show(path: string, color: ColorText) {
    const bounds = (await editor.refs.get(path)?.rangeBounds(color.range))?.[0];
    if (bounds) open.set({ path, color, anchor: bounds.pageBounds });
  }

  function at(path: string, position: EditorPosition): ColorText | undefined {
    return colorsIn(path, textOf(path) ?? "").find(({ range }) =>
      range.start.line === position.line && range.start.column <= position.column && position.column <= range.end.column);
  }

  return {
    open,
    decorations: (path: string, text: string) => host.enabled() ? swatches(colorsIn(path, text)) : [],
    /** Whether the text at `position` is a color that can be changed. */
    canChange: (path: string, position: EditorPosition) => writable(path) && Boolean(at(path, position)),
    /** Opens the picker on the color at the caret or `position`. */
    async pick(path = editor.selected(), position?: EditorPosition) {
      if (!path) return;
      const place = position ?? (await editor.refs.get(path)?.selections())?.at(-1)?.head;
      const color = place && at(path, place);
      if (!color || !writable(path)) throw new Error(t("color.none"));
      await show(path, color);
    },
    /** A press in the editor: on a square, it opens the picker. */
    async pressed(path: string, point: { x: number; y: number }) {
      const ref = editor.refs.get(path);
      const found = colorsIn(path, textOf(path) ?? "");
      if (!ref || !host.enabled() || !found.length || !writable(path)) return;
      const offset = await ref.offsetAt(point);
      if (offset === null) return;
      const { line } = await ref.offsetToPosition(offset);
      for (const color of found.filter((item) => item.range.start.line === line)) {
        const box = (await ref.rangeBounds(color.range))[0]?.bounds;
        // The square is the first part of the color's box.
        if (box && point.x >= box.origin.x && point.x < box.origin.x + px(SWATCH)) return show(path, color);
      }
    },
    /** Writes the picked color over the one in the text, in its notation. */
    change(value: string) {
      const chosen = untracked(open);
      const next = parseColor(value);
      if (!chosen || !next) return;
      const { range, text } = chosen.color;
      const written = writeLike(text, next);
      if (written === text) return;
      editor.refs.get(chosen.path)?.edit([{ range, text: written }]);
      const end = { line: range.start.line, column: range.start.column + written.length };
      open.set({ ...chosen, color: { range: { start: range.start, end }, text: written, color: next } });
    },
  };
}

export type ColorTools = ReturnType<typeof createColorTools>;

/** The picker: saturation and brightness, hue, opacity, and the color as text. */
export function ColorPanel(props: { tools: ColorTools }) {
  const close = () => props.tools.open.set(null);
  const chosen = untracked(props.tools.open)!;
  const value = signal(hexOf(chosen.color.color));
  keymap.bind({ escape: close }, { when: "always", overFocused: true });
  const thumb = "size-4 rounded-full border-2 border-white";
  return (
    <Overlay onCancel={close} style={{ left: 0, right: 0, top: 0, bottom: 0 }}>
      <Scrim testID="color-backdrop" clear onPress={close} />
      <View style={{ position: "absolute", left: Math.max(space.base, chosen.anchor.origin.x), top: chosen.anchor.origin.y + chosen.anchor.size.height + space.snug }}>
        <PanelFrame testID="color-panel" width={px(232)} padding={space.base}>
          <ColorPicker testID="color-picker" value={value()} onChange={(event) => value.set(event.value)} onChangeEnd={(event) => { value.set(event.value); props.tools.change(event.formatted); }}
            style={{ gap: space.base }}>
            <ColorArea testID="color-area" class="h-32" panelClass="flex-1 rounded-md" thumbClass={thumb} fillThumb />
            <ColorSlider testID="color-hue" class="h-5 justify-center px-2" trackClass="h-2.5 rounded-full" thumbClass={thumb} accessibilityLabel={t("color.hue")} />
            <ColorSlider testID="color-alpha" channel="alpha" class="h-5 justify-center px-2" trackClass="h-2.5 rounded-full" thumbClass={thumb} checkerboardColor={colors.border} accessibilityLabel={t("color.opacity")} />
            <View style={{ flexDirection: "row", alignItems: "center", gap: space.base }}>
              <ColorSwatch class="size-6 rounded" checkerboardColor={colors.border} />
              <ColorField testID="color-field" accessibilityLabel={t("color.value")} class={`text-[${colors.foreground}] text-[${fontSize.sm}px]`}
                style={{ flex: 1, height: px(24), borderWidth: 1, borderColor: colors.border, borderRadius: radius.base, paddingHorizontal: space.snug }} />
            </View>
          </ColorPicker>
        </PanelFrame>
      </View>
    </Overlay>
  );
}
