// What the file viewers share: the bar above them, how they wait and fail,
// and the grid of tables and spreadsheets.
import { Scroll, Text, View } from "nsh";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import { KeyScroll } from "../vim/places";
import { WorkingDots, colors, font, fontSize, layout, space } from "../ui";
import { px } from "../uiScale";

export function errorText(failure: unknown): string {
  return failure instanceof Error ? failure.message : String(failure);
}

/** The bar above a viewer: its mode and range, page buttons and Open With. */
export function ViewerBar(props: {
  testID: string;
  mode: string;
  range: string;
  canBack?: boolean;
  canForward?: boolean;
  onBack?: () => void;
  onForward?: () => void;
  onOpenWith?: () => void;
  children?: unknown;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        height: px(28),
        flexDirection: "row",
        alignItems: "center",
        gap: space.snug,
        paddingHorizontal: space.comfy,
      }}
    >
      <Text testID={props.testID + "-range"} class="truncate" style={{ flex: 1, minWidth: 0, color: colors.muted, fontSize: fontSize.sm }}>
        {props.range}
      </Text>
      {props.children as never}
      <If when={props.onBack && (props.canBack || props.canForward)}>
        <IconButton testID={props.testID + "-back"} icon="chevron-left" label={t("ui.previousPage")} disabled={!props.canBack} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onBack} />
        <IconButton testID={props.testID + "-forward"} icon="chevron-right" label={t("ui.nextPage")} disabled={!props.canForward} size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onForward} />
      </If>
      <If when={props.onOpenWith}>
        <IconButton testID={props.testID + "-open-with"} icon="files" label={`Shown as ${props.mode}. Open with…`} hasPopup size={layout.controlXs} iconSize={layout.iconSm} onPress={props.onOpenWith} />
      </If>
    </View>
  );
}

export function Failure(props: { testID: string; text: string }) {
  return (
    <View testID={props.testID} style={{ padding: space.page, gap: space.cozy }}>
      <Icon name="circle-alert" size={layout.icon} color={colors.destructive} />
      <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>{props.text}</Text>
    </View>
  );
}

export function Loading(props: { testID: string }) {
  return (
    <View testID={props.testID} style={{ padding: space.page, alignItems: "flex-start" }}>
      <WorkingDots />
    </View>
  );
}

/** Rows and columns with a header and row numbers. `first` is the first row's number. */
export function Grid(props: { testID: string; columns: string[]; rows: string[][]; first: number }) {
  const cell = () => ({ width: px(160), paddingHorizontal: space.base, paddingVertical: space.snug, borderRightWidth: 1, borderColor: colors.border });
  return (
    <Scroll horizontal style={{ flex: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "column", minHeight: 0 }}>
        <View testID={props.testID + "-header"} style={{ flexDirection: "row", backgroundColor: colors.surface, borderBottomWidth: 1, borderColor: colors.border }}>
          <Text style={{ ...cell(), width: px(56), color: colors.subtle, fontSize: fontSize.label, textAlign: "right" }}>#</Text>
          <Each of={Array.from({ length: props.columns.length }, (_, i) => i)} key={(i) => String(i)}>
            {(i) => (
              <Text class="truncate" style={{ ...cell(), color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>
                {props.columns[i()] ?? ""}
              </Text>
            )}
          </Each>
        </View>
        <KeyScroll style={{ flex: 1, minHeight: 0 }}>
          <Each of={props.rows.map((row, index) => ({ row, index }))} key={(item) => String(props.first + item.index)}>
            {(item) => (
              <View testID={props.testID + "-row-" + (props.first + item().index)} style={{ flexDirection: "row", borderBottomWidth: 1, borderColor: colors.border }}>
                <Text style={{ ...cell(), width: px(56), color: colors.subtle, fontSize: fontSize.label, textAlign: "right" }}>{String(props.first + item().index)}</Text>
                <Each of={Array.from({ length: props.columns.length }, (_, i) => i)} key={(i) => String(i)}>
                  {(i) => (
                    <Text class="truncate" style={{ ...cell(), color: colors.codeText, fontFamily: font.mono, fontSize: fontSize.sm }}>
                      {item().row[i()] ?? ""}
                    </Text>
                  )}
                </Each>
              </View>
            )}
          </Each>
        </KeyScroll>
      </View>
    </Scroll>
  );
}
