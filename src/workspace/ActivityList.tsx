// The Activity list: every terminal that reports its status and every agent
// session, in groups, the ones waiting on you first. Pressing one opens it.
import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { Icon, IconButton } from "../Icon";
import { t } from "../i18n";
import type { Activity, ActivityItem } from "../state/activity";
import { colors, fontSize, layout, radius, space } from "../theme";
import { StatusDot } from "../ui";

const GROUPS: Activity[] = ["blocked", "error", "working", "done", "idle"];

export function ActivityList(props: { items: ActivityItem[]; onOpen: (item: ActivityItem) => void; onClose: () => void }) {
  const groups = () => GROUPS
    .map((activity) => ({ activity, items: props.items.filter((item) => item.activity === activity) }))
    .filter((group) => group.items.length > 0);
  return (
    <View testID="activity-list" style={{ flexShrink: 1, minHeight: 0 }}>
      <View style={{ flexDirection: "row", alignItems: "center", paddingHorizontal: space.base, paddingVertical: space.snug, borderBottomWidth: 1, borderColor: colors.border }}>
        <Text style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>{t("activity.title")}</Text>
        <IconButton testID="activity-close" icon="x" label={t("dialog.cancel")} size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onClose} />
      </View>
      <Scroll style={{ flexShrink: 1, minHeight: 0 }}>
        <View style={{ padding: space.snug, gap: space.tight }}>
          <If when={groups().length > 0} else={<Text testID="activity-empty" style={{ color: colors.muted, fontSize: fontSize.sm, padding: space.base }}>{t("activity.empty")}</Text>}>
            <Each of={groups()} key={(group) => group.activity}>
              {(group) => (
                <View style={{ gap: 1 }}>
                  <Text testID={"activity-group-" + group().activity} style={{ color: colors.muted, fontSize: fontSize.label, fontWeight: 600, paddingHorizontal: space.base, paddingTop: space.snug }}>
                    {t("activity." + group().activity).toUpperCase()}
                  </Text>
                  <Each of={group().items} key={(item) => item.kind + ":" + item.id}>
                    {(item) => (
                      <Button testID={"activity-item-" + item().id} onPress={() => props.onOpen(item())}
                        hoverStyle={{ backgroundColor: colors.accent }}
                        style={{ flexDirection: "row", alignItems: "center", gap: space.base, paddingHorizontal: space.base, paddingVertical: space.cozy, borderRadius: radius.base }}>
                        <StatusDot activity={item().activity} />
                        <Icon name={item().kind === "agent" ? "bot" : "terminal"} size={layout.iconXs} color={colors.muted} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                          <Text class="truncate" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{item().title}</Text>
                          <If when={item().message}>
                            <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.label }}>{item().message}</Text>
                          </If>
                        </View>
                      </Button>
                    )}
                  </Each>
                </View>
              )}
            </Each>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
