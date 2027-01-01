import { Scroll, Text, View, effect } from "nsh";
import { Button, Input } from "nsh/base";
import { FileIcon } from "../fileIcons";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import type { FileLocation } from "../terminal/locations";
import { colors, font, fontSize, layout, radius, space, styles } from "../theme";
import { PanelHeader } from "../ui";
import { searchRows, type SearchRow } from "./matches";
import type { SearchState } from "./state";
import { px } from "../uiScale";

/** The search box, its choices and the results, in the sidebar or the dialog. */
export function SearchPanel(props: {
  search: SearchState;
  /** Results under their folders instead of a list of files. */
  tree: boolean;
  onTree: (tree: boolean) => void;
  dialog: boolean;
  onDialog: (dialog: boolean) => void;
  onOpenMatch: (location: FileLocation) => void | Promise<void>;
}) {
  const { query, replacement, replaceOpen, filtersOpen, caseSensitive, wholeWord, regex, respectIgnore, includeText, excludeText,
    matches, truncated, canceled, searching, previewing, searchError, groups } = props.search;
  const rows = () => searchRows(groups(), props.tree, props.search.closed());
  let queryInputRef: { focus(): void } | undefined;

  // The dialog takes the focus as it opens, the sidebar only when asked again.
  const asked = props.dialog ? -1 : props.search.focus();
  effect(() => {
    if (props.search.focus() > asked) setTimeout(() => queryInputRef?.focus(), 20);
  });

  /** One of the small marks inside the search box. */
  const option = (testID: string, mark: string, label: string, on: { (): boolean; set(next: boolean): void }) => (
    <Button testID={testID} accessibilityLabel={label} tooltip={label} accessibilityState={{ selected: on() }} onPress={() => on.set(!on())}
      hoverStyle={{ backgroundColor: on() ? colors.primaryBg : colors.accent }}
      style={{ height: px(20), minWidth: px(20), paddingHorizontal: px(3), borderRadius: radius.base, alignItems: "center", justifyContent: "center", backgroundColor: on() ? colors.primaryBg : "transparent" }}>
      <Text style={{ color: on() ? colors.primary : colors.muted, fontSize: fontSize.label, fontFamily: font.mono }}>{mark}</Text>
    </Button>
  );

  const toggleChip = (active: boolean) => ({
    height: layout.controlXs,
    paddingHorizontal: space.cozy,
    borderRadius: radius.base,
    borderWidth: 1,
    borderColor: active ? colors.primary : colors.border,
    backgroundColor: active ? colors.selected : colors.background,
    alignItems: "center" as const,
    justifyContent: "center" as const,
  });

  return (
    <View testID="search-panel" style={{ flex: 1, minHeight: 0 }}>
      <PanelHeader view={props.dialog ? undefined : "search"} title={t("ui.search")}>
        <If when={searching()}>
          <IconButton testID="ws-search-cancel" icon="x" label={t("search.cancel")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => { void props.search.cancel(); }} />
        </If>
        <If when={matches().length > 0}>
          <IconButton testID="ws-search-tree" icon={props.tree ? "list" : "list-tree"} label={props.tree ? t("search.asList") : t("search.asTree")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.onTree(!props.tree)} />
        </If>
        <IconButton testID="ws-search-filters-toggle" icon="ellipsis" label={t("search.filters")} selected={filtersOpen()} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => filtersOpen.set(!filtersOpen())} />
      </PanelHeader>

      <View style={{ paddingHorizontal: space.base, paddingBottom: space.base, gap: space.cozy }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug }}>
          <IconButton
            testID="ws-replace-toggle"
            icon={replaceOpen() ? "chevron-down" : "chevron-right"}
            label={replaceOpen() ? "Hide replace" : "Show replace"}
            size={layout.controlXs}
            iconSize={layout.iconXs}
            onPress={() => replaceOpen.set(!replaceOpen())}
          />
          <View style={{ flex: 1, minWidth: 0, height: px(28), flexDirection: "row", alignItems: "center", gap: 1, paddingRight: px(3), backgroundColor: colors.background, borderWidth: 1, borderColor: colors.border, borderRadius: radius.base }}>
            <Input
              testID="ws-search-query"
              ref={(ref) => { queryInputRef = ref; }}
              value={query()}
              placeholder={t("ui.search")}
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => query.set(value)}
              onSubmit={() => { void props.search.run(); }}
              style={{ flex: 1, minWidth: 0, color: colors.foreground, fontSize: fontSize.sm, paddingHorizontal: space.cozy }}
            />
            {option("ws-search-case", "Aa", "Match case", caseSensitive)}
            {option("ws-search-word", "ab", "Match whole word", wholeWord)}
            {option("ws-search-regex", ".*", "Use regular expression", regex)}
          </View>
        </View>

        <If when={replaceOpen()}>
          <View style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingLeft: layout.controlXs + space.snug }}>
            <Input
              testID="ws-replace-input"
              value={replacement()}
              placeholder="Replace with"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => replacement.set(value)}
              onSubmit={() => { void props.search.previewReplace(); }}
              style={[styles.compactInput, { flex: 1, minWidth: 0, height: px(26) }]}
            />
            <Button
              testID="ws-replace-preview-btn"
              disabled={!query() || previewing()}
              onPress={() => { void props.search.previewReplace(); }}
              style={{ height: px(26), paddingHorizontal: space.base, borderRadius: radius.base, backgroundColor: colors.selected, justifyContent: "center" }}
            >
              <Text style={{ color: colors.foreground, fontSize: fontSize.label, fontWeight: 500 }}>
                {previewing() ? "…" : "Preview"}
              </Text>
            </Button>
          </View>
        </If>

        <If when={filtersOpen()}>
          <View style={{ gap: space.snug, paddingLeft: layout.controlXs + space.snug }}>
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
            <Button testID="ws-search-ignore" accessibilityLabel={t("search.useIgnore")} accessibilityState={{ selected: respectIgnore() }}
              onPress={() => respectIgnore.set(!respectIgnore())} style={{ ...toggleChip(respectIgnore()), alignSelf: "flex-start" }}>
              <Text style={{ color: respectIgnore() ? colors.foreground : colors.muted, fontSize: fontSize.label }}>{t("search.skipIgnored")}</Text>
            </Button>
              <IconButton testID="ws-search-place" icon={props.dialog ? "panel-left" : "picture-in-picture"} label={props.dialog ? t("search.inSidebar") : t("search.inDialog")}
                size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.onDialog(!props.dialog)} />
            </View>
            <Input
              testID="ws-search-include"
              value={includeText()}
              placeholder="Files to include (e.g. *.rs, src/**)"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => includeText.set(value)}
              style={[styles.compactInput, { height: px(24) }]}
            />
            <Input
              testID="ws-search-exclude"
              value={excludeText()}
              placeholder="Files to exclude (e.g. *.lock, tests/**)"
              autoCorrect={false}
              autoCapitalize="none"
              onChange={({ value }) => excludeText.set(value)}
              style={[styles.compactInput, { height: px(24) }]}
            />
          </View>
        </If>
      </View>

      <If when={searchError()}>
        <View style={{ paddingHorizontal: space.base, paddingVertical: space.cozy, backgroundColor: colors.destructiveBg, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text testID="ws-search-error" style={{ color: colors.destructive, fontSize: fontSize.label }}>{searchError()}</Text>
        </View>
      </If>

      <View style={{ paddingHorizontal: space.base, paddingVertical: space.snug, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text testID="ws-search-status" style={{ color: colors.muted, fontSize: fontSize.label }}>
          {searching()
            ? "Searching workspace…"
            : canceled()
              ? `Search canceled (${matches().length} found)`
              : !query()
                ? "Type to search workspace files and open buffers"
                : `${matches().length}${truncated() ? "+" : ""} ${matches().length === 1 ? "result" : "results"} in ${groups().length} ${groups().length === 1 ? "file" : "files"}`}
        </Text>
      </View>

      <Scroll testID="ws-search-results" style={{ flex: 1, minHeight: 0 }}>
        <View style={{ padding: space.cozy, gap: px(2) }}>
          <Each of={rows()} key={(row) => `${row.kind}:${row.id}`}>
            {(row) => {
              const now = row();
              if (now.kind === "match") {
                const match = () => (row() as typeof now).match;
                return (
                  <Button
                    testID={`ws-search-match-${now.id}`}
                    onPress={() => { void props.onOpenMatch({ path: match().path, line: match().line, column: match().column }); }}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, paddingLeft: space.wide + (now.depth - 1) * space.section, paddingRight: space.snug, paddingVertical: px(3), borderRadius: radius.base }}
                  >
                    <Text style={{ color: colors.subtle, fontFamily: font.mono, fontSize: fontSize.label }}>{match().line}:{match().column}</Text>
                    <Text class="truncate" style={{ flex: 1, color: colors.muted, fontFamily: font.mono, fontSize: fontSize.label }}>{match().snippet.trim()}</Text>
                  </Button>
                );
              }
              const entry = () => row() as Exclude<SearchRow, { kind: "match" }>;
              const total = () => { const it = entry(); return it.kind === "folder" ? it.count : it.group.matches.length; };
              const dirty = () => { const it = entry(); return it.kind === "file" && it.group.dirty; };
              return (
                <Button
                  testID={(now.kind === "folder" ? "ws-search-folder-" : "ws-search-file-") + now.id}
                  onPress={() => props.search.toggle(now.id)}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ flexDirection: "row", alignItems: "center", gap: space.cozy, height: layout.treeRowHeight, paddingLeft: space.snug + entry().depth * space.section, paddingRight: space.snug, borderRadius: radius.base }}
                >
                  <Icon name={entry().open ? "chevron-down" : "chevron-right"} size={layout.iconXs} color={colors.muted} />
                  <FileIcon name={entry().name} kind={now.kind === "folder" ? "directory" : "file"} size={layout.iconXs + 2} />
                  <Text class="truncate" style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 500 }}>{entry().name}</Text>
                  <If when={dirty()}>
                    <Text style={{ color: colors.warning, fontSize: fontSize.label }}>●</Text>
                  </If>
                  <Text style={{ color: colors.muted, fontSize: fontSize.label }}>{total()}</Text>
                </Button>
              );
            }}
          </Each>
        </View>
      </Scroll>
    </View>
  );
}
