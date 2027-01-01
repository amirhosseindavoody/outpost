// The line above a file: the folders it is in, and what can be done with it.
import { Text, View } from "nsh";
import { Button } from "nsh/base";
import { isPreviewable } from "../blocks/openers";
import { FileIcon } from "../fileIcons";
import { t } from "../i18n";
import { Icon, IconButton } from "../Icon";
import { colors, fontSize, layout, radius, space } from "../theme";
import { isUntitledPath, pathBreadcrumbSegments } from "./labels";
import { px } from "../uiScale";

export function Breadcrumbs(props: {
  path: string;
  selected: boolean;
  canRun: boolean;
  onRevealFolder: (folder: string) => void;
  onRun: () => void;
  onOpenPreview: () => void;
}) {
  const segments = () => pathBreadcrumbSegments(props.path);
  return (
    <View
      testID={props.selected ? "file-breadcrumbs" : "file-breadcrumbs-" + props.path}
      style={{
        height: px(24),
        flexDirection: "row",
        alignItems: "center",
        gap: space.base,
        paddingHorizontal: space.comfy,
        backgroundColor: colors.background,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: space.tight }}>
        <Each of={segments()} key={(seg) => seg.folderPath ?? seg.label}>
          {(seg, idx) => (
            <>
              <If when={idx() > 0}>
                <Icon name="chevron-right" size={layout.iconXs} color={colors.subtle} />
              </If>
              <If when={seg().folderPath !== null} else={
                <View
                  testID={props.selected ? "breadcrumb-current" : "breadcrumb-current-" + props.path}
                  style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.tight, minWidth: 0 }}
                >
                  <If when={!isUntitledPath(props.path)}>
                    <FileIcon name={seg().label} kind="file" size={layout.iconXs} />
                  </If>
                  <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{seg().label}</Text>
                </View>
              }>
                <Button
                  testID={(props.selected ? "breadcrumb-" : "breadcrumb-" + props.path + "-") + seg().folderPath!}
                  accessibilityLabel={"Reveal folder " + seg().folderPath!}
                  onPress={() => props.onRevealFolder(seg().folderPath!)}
                  hoverStyle={{ backgroundColor: colors.accent }}
                  style={{ height: px(20), paddingHorizontal: space.snug, borderRadius: radius.sm, justifyContent: "center" }}
                >
                  <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>{seg().label}</Text>
                </Button>
              </If>
            </>
          )}
        </Each>
      </View>
      <If when={props.canRun}>
        <IconButton testID={props.selected ? "run-file" : "run-file-" + props.path} icon="play" label={t("run.file")} tooltip={t("run.file")}
          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onRun()} />
      </If>
      <If when={isPreviewable(props.path)}>
        <IconButton testID={props.selected ? "markdown-open-preview" : "markdown-open-preview-" + props.path} icon="columns-2" label={t("command.toggleMarkdownSplit")} tooltip={t("command.toggleMarkdownSplit")}
          size={layout.controlXs} iconSize={layout.iconXs} onPress={() => props.onOpenPreview()} />
      </If>
    </View>
  );
}
