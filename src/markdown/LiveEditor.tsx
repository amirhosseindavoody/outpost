// A Markdown file edited as it looks (live.ts), in its preview's place.
import { computed } from "nsh";
import { Editor } from "nsh/base";
import { colors, font } from "../theme";
import { liveDecorations } from "./live";

export function LiveEditor(props: { path: string; text: string; fontSize: number; readOnly?: boolean; onEdit: (next: string) => void }) {
  const size = () => Math.max(12, Math.min(26, props.fontSize + 1));
  const decorations = computed(() => liveDecorations(props.text, {
    size: size(), mono: font.mono, link: colors.primary, muted: colors.muted, code: colors.codeText, codeBackground: colors.surface, quote: colors.muted,
  }));
  return (
    <Editor testID={"markdown-live-" + props.path.replace(/[^a-z0-9-]+/gi, "-")} value={props.text} language="plaintext" highlighting={false} readOnly={props.readOnly}
      softWrap lineNumbers={false} decorations={decorations()} fontFamily={font.ui} fontSize={size()} lineHeight={Math.round(size() * 1.65)}
      cursorSurroundingLines={2} onChange={({ value }) => { if (value !== props.text) props.onEdit(value); }} style={{ flex: 1, minHeight: 0 }} />
  );
}
