import { Scroll, Text, View } from "nsh";
import { Button } from "nsh/base";
import { IconButton } from "./Icon";
import { t } from "./i18n";
import type { CodeTour } from "./tours";
import { colors, fontSize, layout, radius, space } from "./theme";
import type { WorkspaceCommand } from "./workspaceScripts";

export type DashboardTrust = "trusted" | "restricted" | "blocked" | null;

export type DashboardGit = {
  branch: string | null;
  dirty: number | null;
  ahead: number | null;
  behind: number | null;
};

const SHORTCUTS = [
  { id: "quick-open", label: "Quick Open", keys: "Ctrl+P", action: "quickOpen" },
  { id: "commands", label: "Command Palette", keys: "Ctrl+Shift+P", action: "commands" },
  { id: "search", label: "Search", keys: "Ctrl+Shift+F", action: "search" },
  { id: "settings", label: "Settings", keys: "Ctrl+,", action: "settings" },
] as const;

export type DashboardShortcut = (typeof SHORTCUTS)[number]["action"];

export function trustLabel(choice: DashboardTrust): string {
  if (choice === "trusted") return "Trusted";
  if (choice === "restricted") return "Restricted";
  if (choice === "blocked") return "Blocked";
  return "Unknown";
}

function trustColor(choice: DashboardTrust): string {
  if (choice === "trusted") return colors.success;
  if (choice === "restricted") return colors.warning;
  if (choice === "blocked") return colors.destructive;
  return colors.muted;
}

function fileLabel(path: string): string {
  return path.split("/").filter(Boolean).pop() || path;
}

export function Dashboard(props: {
  name: string;
  host: string;
  git: DashboardGit;
  trust: DashboardTrust;
  recent: readonly string[];
  commands: readonly WorkspaceCommand[];
  tours: readonly CodeTour[];
  trusted: boolean;
  closable: boolean;
  onOpenFile: (path: string) => void;
  onRunCommand: (command: WorkspaceCommand) => void;
  onStartTour: (id: string) => void;
  onShortcut: (action: DashboardShortcut) => void;
  onClose: () => void;
}) {
  const card = {
    flexGrow: 1,
    flexBasis: 280,
    minWidth: 240,
    paddingVertical: space.base,
    gap: space.tight,
  };
  const sectionLabel = {
    color: colors.muted,
    fontSize: fontSize.sm,
    fontWeight: 500,
    marginBottom: space.tight,
  };
  const row = {
    flexDirection: "row" as const,
    alignItems: "center" as const,
    gap: space.base,
    paddingHorizontal: space.base,
    paddingVertical: space.cozy,
    marginHorizontal: -space.base,
    borderRadius: radius.base,
    backgroundColor: "transparent",
  };
  const rowHover = { backgroundColor: colors.accent };
  const kbd = {
    color: colors.muted,
    fontSize: fontSize.label,
    fontFamily: "Geist Mono",
    paddingHorizontal: space.cozy,
    paddingVertical: space.hair,
    borderRadius: radius.sm,
  };
  const git = () => props.git;
  return (
    <View testID="dashboard" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
    <Scroll style={{ flex: 1, minHeight: 0 }}>
      <View style={{ padding: space.wide, gap: space.section, maxWidth: 920 }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.base }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.title, fontWeight: 600, letterSpacing: -0.2, flex: 1 }}>{props.name}</Text>
          <If when={props.closable}>
            <IconButton testID="dashboard-close" icon="x" label="Close dashboard" size={layout.controlSm} iconSize={layout.iconSm} onPress={props.onClose} />
          </If>
        </View>
        <View style={{ flexDirection: "row", flexWrap: "wrap", gap: space.section }}>
          <View testID="dashboard-recent" style={card}>
            <Text style={sectionLabel}>{t("dashboard.recentFiles")}</Text>
            <If when={props.recent.length > 0} else={
              <Text testID="dashboard-recent-empty" style={{ color: colors.muted, fontSize: fontSize.sm }}>No recent files</Text>
            }>
              <Each of={props.recent} key={(path) => path}>
                {(path, index) => (
                  <Button
                    testID={"dashboard-recent-" + index()}
                    accessibilityLabel={"Open " + path()}
                    onPress={() => props.onOpenFile(path())}
                    style={row}
                    hoverStyle={rowHover}
                  >
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>{fileLabel(path())}</Text>
                    <Text style={{ color: colors.subtle, fontSize: fontSize.label, flex: 1 }}>{path()}</Text>
                  </Button>
                )}
              </Each>
            </If>
          </View>
          <If when={props.commands.length > 0}>
          <View testID="dashboard-commands" style={card}>
            <Text style={sectionLabel}>{t("dashboard.commands")}</Text>
            <If when={props.commands.length > 0} else={
              <Text testID="dashboard-commands-empty" style={{ color: colors.muted, fontSize: fontSize.sm }}>No commands in .outpost/commands.json</Text>
            }>
              <Each of={props.commands} key={(command) => command.id}>
                {(command) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.base }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{command().title}</Text>
                    <Button
                      testID={"dashboard-run-" + command().id}
                      accessibilityLabel={"Run " + command().title}
                      disabled={!props.trusted}
                      onPress={() => props.onRunCommand(command())}
                      style={{
                        paddingHorizontal: space.base,
                        paddingVertical: space.snug,
                        borderRadius: radius.base,
                        backgroundColor: props.trusted ? colors.primary : colors.accent,
                      }}
                    >
                      <Text style={{ color: props.trusted ? colors.background : colors.subtle, fontSize: fontSize.sm }}>Run</Text>
                    </Button>
                  </View>
                )}
              </Each>
            </If>
          </View>
          </If>
          <If when={props.tours.length > 0}>
          <View testID="dashboard-tours" style={card}>
            <Text style={sectionLabel}>{t("dashboard.tours")}</Text>
            <If when={props.tours.length > 0} else={
              <Text testID="dashboard-tours-empty" style={{ color: colors.muted, fontSize: fontSize.sm }}>No tours in .tours or .outpost/tours</Text>
            }>
              <Each of={props.tours} key={(tour) => tour.id}>
                {(tour, index) => (
                  <View style={{ flexDirection: "row", alignItems: "center", gap: space.base }}>
                    <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{tour().title}</Text>
                    <Button
                      testID={"dashboard-start-tour-" + index()}
                      accessibilityLabel={"Start " + tour().title}
                      onPress={() => props.onStartTour(tour().id)}
                      style={{
                        paddingHorizontal: space.base,
                        paddingVertical: space.snug,
                        borderRadius: radius.base,
                        backgroundColor: colors.selected,
                      }}
                    >
                      <Text style={{ color: colors.primary, fontSize: fontSize.sm }}>Start</Text>
                    </Button>
                  </View>
                )}
              </Each>
            </If>
          </View>
          </If>
          <View testID="dashboard-shortcuts" style={card}>
            <Text style={sectionLabel}>{t("dashboard.shortcuts")}</Text>
            <Each of={SHORTCUTS} key={(item) => item.id}>
              {(item) => (
                <Button
                  testID={"dashboard-shortcut-" + item().id}
                  accessibilityLabel={item().label}
                  onPress={() => props.onShortcut(item().action)}
                  style={row}
                  hoverStyle={rowHover}
                >
                  <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1 }}>{item().label}</Text>
                  <Text style={kbd}>{item().keys}</Text>
                </Button>
              )}
            </Each>
          </View>
        </View>
      </View>
    </Scroll>
    </View>
  );
}
