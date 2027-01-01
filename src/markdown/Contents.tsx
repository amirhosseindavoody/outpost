// The headings of the Markdown file that is edited, above the explorer's files.
import { Scroll, Text, View, computed } from "nsh";
import { Button } from "nsh/base";
import { t } from "../i18n";
import { activeHeadingIndex, markdownHeadings, type MarkdownHeading } from "../markdownOutline";
import { colors, fontSize, layout, radius, space } from "../theme";
import { px } from "../uiScale";

type Row = MarkdownHeading & { key: string };

/** A row stays the same one while its words do, so a line added above it doesn't make it again. */
function rowsOf(headings: readonly MarkdownHeading[]): Row[] {
  const seen = new Map<string, number>();
  return headings.map((heading) => {
    const nth = seen.get(heading.text) ?? 0;
    seen.set(heading.text, nth + 1);
    return { ...heading, key: `${nth}:${heading.text}` };
  });
}

function sameRows(one: readonly Row[], other: readonly Row[]): boolean {
  return one.length === other.length && one.every((row, index) => {
    const against = other[index]!;
    return row.line === against.line && row.level === against.level && row.key === against.key;
  });
}

export function MarkdownContents(props: {
  /** The file's text. */
  text: string;
  /** The line of its caret, from 1. */
  line: number;
  onJump: (line: number) => void;
}) {
  // The caret moves many times a second while text is selected with the mouse.
  // So the text is read for headings only when it changes, once for all rows,
  // and a row hears only that it is, or is no longer, the one with the caret.
  const text = computed(() => props.text);
  const rows = computed(() => rowsOf(markdownHeadings(text())), { equals: sameRows });
  const active = computed(() => activeHeadingIndex(rows(), props.line));
  return (
    <View testID="markdown-contents" style={{ maxHeight: px(180), borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
      <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, paddingHorizontal: space.base, paddingTop: space.cozy }}>{t("explorer.contents")}</Text>
      <Scroll style={{ maxHeight: px(152) }}>
        <View style={{ paddingHorizontal: space.cozy, paddingBottom: space.cozy, gap: 1 }}>
          <If when={rows().length === 0}>
            <Text testID="markdown-contents-empty" style={{ color: colors.subtle, fontSize: fontSize.sm, paddingHorizontal: space.snug, paddingVertical: space.snug }}>No headings</Text>
          </If>
          <Each of={rows()} key={(row) => row.key}>
            {(row, index) => {
              const current = computed(() => index() === active());
              return (
                <Button
                  testID={"markdown-heading-" + row().line}
                  accessibilityLabel={row().text || "Untitled heading"}
                  onPress={() => props.onJump(row().line)}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{
                    height: layout.treeRowHeight,
                    justifyContent: "center",
                    paddingLeft: space.snug + Math.max(0, row().level - 1) * space.base,
                    paddingRight: space.snug,
                    borderRadius: radius.base,
                    backgroundColor: current() ? colors.selected : "transparent",
                  }}
                >
                  <Text testID={current() ? "markdown-heading-active" : undefined} class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>
                    {row().text || "Untitled heading"}
                  </Text>
                </Button>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
