// The Ports block: each port a terminal's program listens on, with the
// program and the terminal it runs in, and buttons to open it in the browser
// (through an SSH tunnel for a remote workspace), copy its address, or stop
// its tunnel.
import { Scroll, Text, View } from "nsh";
import { Icon, IconButton } from "../Icon";
import { Button, colors, fontSize, layout, radius, space } from "../ui";
import { listensEverywhere, type ListeningPort } from "../state/ports";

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
      <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, height: 32, paddingHorizontal: space.comfy, borderBottomWidth: 1, borderColor: colors.border, backgroundColor: colors.surface }}>
        <Icon name="link" size={layout.iconSm} color={colors.muted} />
        <Text style={{ flex: 1, color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>Ports</Text>
        <IconButton testID="ports-close" icon="x" label="Close" size={layout.controlXs} iconSize={layout.iconXs} onPress={props.onClose} />
      </View>
      <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: space.comfy, gap: space.cozy }}>
        <If when={props.ports.length} else={<Text testID="ports-empty" style={{ color: colors.muted, fontSize: fontSize.sm }}>No program in a terminal of this workspace is listening on a port.</Text>}>
          <Each of={props.ports} key={(item) => String(item.port)}>
            {(item) => {
              const tunnel = () => props.tunnels.get(item().port);
              return (
                <View testID={`port-${item().port}`} style={{ flexDirection: "row", alignItems: "center", gap: space.comfy, padding: space.base, borderWidth: 1, borderColor: colors.border, borderRadius: radius.md }}>
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600 }}>{`${item().port}  ·  ${item().command || "program"}`}</Text>
                    <Text class="truncate" style={{ color: colors.muted, fontSize: fontSize.sm }}>
                      {`${listensEverywhere(item().address) ? "every address" : item().address} · ${props.terminalTitle(item().pty)}${tunnel() ? ` · tunnel to localhost:${tunnel()}` : ""}`}
                    </Text>
                  </View>
                  <Button testID={`port-${item().port}-open`} size="sm" variant="primary" label={props.remote && !tunnel() ? "Forward and open" : "Open in browser"} onPress={() => props.onOpen(item().port)} />
                  <Button testID={`port-${item().port}-copy`} size="sm" variant="secondary" label="Copy address" onPress={() => props.onCopy(item().port)} />
                  <If when={tunnel()}>
                    <Button testID={`port-${item().port}-stop`} size="sm" variant="ghost" label="Stop tunnel" onPress={() => props.onStop(item().port)} />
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
