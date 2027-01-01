// The Ports block: each port a terminal's program listens on, with the
// program and the terminal it runs in, and buttons to open it in the browser
// (through an SSH tunnel for a remote workspace), copy its address, or stop
// its tunnel.
import { Scroll, Text, View } from "nsh";
import { IconButton } from "../Icon";
import { t } from "../i18n";
import { colors, fontSize, layout, radius, space } from "../ui";
import { listensEverywhere, type ListeningPort } from "../state/ports";
import { px } from "../uiScale";

export function PortsList(props: {
  ports: ListeningPort[];
  tunnels: Map<number, number>;
  terminalTitle: (pty: string) => string;
  remote: boolean;
  onOpen: (port: number) => void;
  onCopy: (port: number) => void;
  onStop: (port: number) => void;
  onClose: () => void;
}) {
  return (
    <View testID="ports-list" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: space.comfy, gap: space.cozy }}>
        <If when={props.ports.length} else={<Text testID="ports-empty" style={{ color: colors.muted, fontSize: fontSize.sm }}>No program in a terminal of this workspace is listening on a port.</Text>}>
          <Each of={props.ports} key={(item) => String(item.port)}>
            {(item) => {
              const tunnel = () => props.tunnels.get(item().port);
              return (
                <View class="group" testID={`port-${item().port}`} hoverStyle={{ backgroundColor: colors.accent }} style={{ flexDirection: "row", alignItems: "center", gap: space.snug, paddingHorizontal: space.base, paddingVertical: space.cozy, borderRadius: radius.md }}>
                  <View style={{ flex: 1, minWidth: 0, gap: px(2) }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>{`${item().port}  ·  ${item().command || "program"}`}</Text>
                    <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>
                      {`${listensEverywhere(item().address) ? "every address" : item().address} · ${props.terminalTitle(item().pty)}${tunnel() ? ` · tunnel to localhost:${tunnel()}` : ""}`}
                    </Text>
                  </View>
                  <IconButton testID={`port-${item().port}-open`} icon="external-link" label={props.remote && !tunnel() ? t("ports.forwardOpen") : t("ports.open")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onOpen(item().port)} />
                  <IconButton onRowHover testID={`port-${item().port}-copy`} icon="copy" label={t("ports.copy")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onCopy(item().port)} />
                  <If when={tunnel()}>
                    <IconButton onRowHover testID={`port-${item().port}-stop`} icon="x" label={t("ports.stop")} size={layout.controlSm} iconSize={layout.iconSm} onPress={() => props.onStop(item().port)} />
                  </If>
                </View>
              );
            }}
          </Each>
        </If>
      </Scroll>
    </View>
  );
}
