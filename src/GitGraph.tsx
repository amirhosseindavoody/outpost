import { Scroll, Text, View, signal, type ScrollRef } from "nsh";
import { Button } from "nsh/base";
import { GRAPH_DOT_SIZE, GRAPH_ROW_HEIGHT, graphSegments, graphWidth } from "./gitGraphLayout";
import { formatGitDate, type GitGraphRow } from "./gitReview";
import { Icon, IconButton } from "./Icon";
import { t } from "./i18n";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import { takeKeys, type Place } from "./vim/places";
import { px, textPx } from "./uiScale";

const AUTHOR_MIN_WIDTH = 360;

export function GitGraph(props: {
  rows: GitGraphRow[];
  hasMore: boolean;
  loading: boolean;
  selected: string | null;
  /** The branch the graph is of, or null for every branch. */
  branch: string | null;
  onAllBranches: () => void;
  collapsed: boolean;
  height: number;
  onToggle: () => void;
  onSelect: (sha: string) => void;
  onLoadMore: () => void;
  onRefresh: () => void;
}) {
  const paneWidth = signal(0);
  const laneWidth = () => graphWidth(props.rows);
  const showAuthor = () => paneWidth() >= px(AUTHOR_MIN_WIDTH);

  // The row Vim's keys are on; Enter or `o` opens it.
  const cursor = signal<string | null>(null);
  let list: ScrollRef | undefined;
  const goTo = (index: number) => {
    const at = Math.max(0, Math.min(props.rows.length - 1, index));
    cursor.set(props.rows[at]?.sha ?? null);
    list?.scrollTo({ y: Math.max(0, at * px(GRAPH_ROW_HEIGHT) - props.height / 2), animated: false });
  };
  const at = () => props.rows.findIndex((row) => row.sha === (cursor() ?? props.selected));
  const place: Place = {
    move: (steps) => goTo(at() < 0 ? 0 : at() + steps),
    half: (direction) => goTo(at() + direction * Math.round(props.height / px(GRAPH_ROW_HEIGHT) / 2)),
    edge: (end) => goTo(end ? props.rows.length - 1 : 0),
    open: () => { const sha = cursor(); if (sha) props.onSelect(sha); },
  };

  return (
    <View style={{ flexShrink: 0 }}>
      <Button
        class="group"
        testID="git-graph-header"
        onPress={props.onToggle}
        hoverStyle={{ backgroundColor: colors.accent }}
        style={{
          flexDirection: "row",
          alignItems: "center",
          gap: space.cozy,
          height: layout.treeRowHeight,
          paddingLeft: space.cozy,
          paddingRight: space.tight,
          borderRadius: radius.base,
        }}
      >
        <Icon name={props.collapsed ? "chevron-right" : "chevron-down"} size={layout.iconXs} color={colors.muted} />
        <Text style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600 }}>{t("sc.graph")}</Text>
        <Text class="truncate" testID="git-graph-of" style={{ flex: 1, minWidth: 0, color: colors.subtle, fontSize: fontSize.label }}>{props.branch ?? props.rows.length}</Text>
        <If when={props.branch}>
          <IconButton testID="git-graph-all" icon="x" label={t("branches.showAll")} disabled={props.loading} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onAllBranches} />
        </If>
        <IconButton
          onRowHover
          testID="git-graph-refresh"
          icon="refresh-cw"
          label="Refresh graph"
          disabled={props.loading}
          size={layout.controlXs}
          iconSize={layout.iconSm}
          onPress={props.onRefresh}
        />
      </Button>
      <If when={!props.collapsed}>
        <Scroll
          testID="git-graph-list"
          ref={(ref) => { list = ref; }}
          onMouseUp={() => takeKeys(place)}
          style={{ height: props.height }}
          onLayout={({ bounds }) => {
            const next = Math.round(bounds.size.width);
            if (next !== paneWidth()) paneWidth.set(next);
          }}
        >
          <If when={props.rows.length > 0} else={
            <Text style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>No commits</Text>
          }>
            <Each of={props.rows} key={(row) => row.sha}>
              {(row, index) => {
                const active = () => props.selected === row().sha;
                const refs = () => row().refs.slice(0, 2);
                const previous = () => {
                  const at = index();
                  return at > 0 ? props.rows[at - 1] : null;
                };
                return (
                  <Button
                    testID={"git-graph-row-" + row().short_sha}
                    selected={active()}
                    disabled={props.loading}
                    onPress={() => { cursor.set(row().sha); props.onSelect(row().sha); }}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    selectedStyle={{ backgroundColor: colors.selected }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      height: px(GRAPH_ROW_HEIGHT),
                      gap: space.snug,
                      paddingRight: space.cozy,
                      borderRadius: radius.base,
                      backgroundColor: active() ? colors.selected : cursor() === row().sha ? colors.accent : "transparent",
                    }}
                  >
                    <View style={{ width: laneWidth(), height: px(GRAPH_ROW_HEIGHT), position: "relative", flexShrink: 0, overflow: "hidden" }}>
                      <Each of={graphSegments(row(), previous())} key="index">
                        {(segment) => (
                          <View style={{
                            position: "absolute",
                            left: segment().x,
                            top: segment().y,
                            width: segment().width,
                            height: segment().height,
                            backgroundColor: segment().color,
                            borderRadius: segment().kind === "dot" ? px(GRAPH_DOT_SIZE) / 2 : 0,
                          }} />
                        )}
                      </Each>
                    </View>
                    <Each of={refs()} key={(ref) => ref}>
                      {(ref) => {
                        const tag = () => ref().startsWith("tag:");
                        return (
                          <Text style={{
                            flexShrink: 0,
                            fontSize: textPx(10),
                            lineHeight: px(14),
                            color: tag() ? colors.warning : colors.primary,
                            backgroundColor: tag() ? colors.warningBg : colors.primaryBg,
                            paddingHorizontal: space.snug,
                            borderRadius: radius.sm,
                          }}>{ref()}</Text>
                        );
                      }}
                    </Each>
                    <Text class="truncate" style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm }}>{row().summary}</Text>
                    <Text style={{ flexShrink: 0, color: colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>{row().short_sha}</Text>
                    <If when={showAuthor()}>
                      <Text style={{ flexShrink: 0, color: colors.muted, fontSize: fontSize.label }}>
                        {row().author} · {formatGitDate(row().date_unix)}
                      </Text>
                    </If>
                  </Button>
                );
              }}
            </Each>
          </If>
          <If when={props.hasMore}>
            <Button testID="git-graph-more" disabled={props.loading} onPress={props.onLoadMore} style={{ padding: space.cozy }}>
              <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Load more</Text>
            </Button>
          </If>
        </Scroll>
      </If>
    </View>
  );
}
