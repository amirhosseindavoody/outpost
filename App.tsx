import { mount, Scroll, signal, Text, View } from "nsh";
import { Button, Editor } from "nsh/base";
import { Window } from "nsh/desktop";
import { WorkspaceHost } from "outpost-native";

type Entry = { name: string; kind: "directory" | "file" | "other" };
type Workspace = { root: string; host: string | null; entries: Entry[] };
type File = { path: string; name: string; text: string };

const color = {
  canvas: "#11151b",
  sidebar: "#191f28",
  bar: "#1e2631",
  border: "#2e3947",
  text: "#eaf0f6",
  muted: "#a4b3c4",
  accent: "#8be0c2",
  selected: "#263d3c",
  error: "#ffb9a8",
};

function App() {
  const workspace = signal<Workspace | null>(null);
  const folder = signal("");
  const entries = signal<Entry[]>([]);
  const file = signal<File | null>(null);
  const error = signal("");
  const busy = signal(false);

  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
    } catch (failure) {
      error.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      busy.set(false);
    }
  }

  function connect() {
    return run(async () => {
      const opened: Workspace = JSON.parse(await WorkspaceHost.open());
      workspace.set(opened);
      entries.set(opened.entries);
      folder.set("");
      file.set(null);
    });
  }

  function navigate(path: string) {
    return run(async () => {
      const listed: Entry[] = JSON.parse(await WorkspaceHost.list(path || "."));
      entries.set(listed);
      folder.set(path);
    });
  }

  function openFile(path: string, name: string) {
    return run(async () => {
      const text = await WorkspaceHost.read(path);
      file.set({ path, name, text });
    });
  }

  void connect();

  return (
    <View style={{ flex: 1, backgroundColor: color.canvas }}>
      <View style={{
        height: 52, flexDirection: "row", alignItems: "center", paddingHorizontal: 17, gap: 17,
        backgroundColor: color.bar, borderBottomWidth: 1, borderColor: color.border,
      }}>
        <Text style={{ color: color.accent, fontSize: 18, fontWeight: 750 }}>outpost</Text>
        <If when={workspace()}>
          <Text class="truncate" style={{ color: color.text, fontSize: 13, flex: 1 }}>
            {workspace()?.root}
          </Text>
          <Text style={{ color: color.muted, fontSize: 12 }}>{workspace()?.host || "Local"}</Text>
        </If>
      </View>
      <If when={error()}>
        <View style={{ paddingHorizontal: 16, paddingVertical: 9, backgroundColor: "#3b2a2a" }}>
          <Text testID="workspace-error" style={{ color: color.error, fontSize: 13 }}>{error()}</Text>
        </View>
      </If>
      <If when={workspace()} else={
        <View style={{ flex: 1, alignItems: "center", justifyContent: "center", gap: 13 }}>
          <Text style={{ color: color.text, fontSize: 15 }}>{busy() ? "Opening workspace…" : "Workspace unavailable"}</Text>
          <If when={!busy()}>
            <Button onPress={connect} style={{ padding: 9, backgroundColor: color.bar, borderRadius: 5 }}>
              <Text style={{ color: color.accent }}>Retry connection</Text>
            </Button>
          </If>
        </View>
      }>
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }}>
          <View style={{ width: 248, minHeight: 0, backgroundColor: color.sidebar, borderRightWidth: 1, borderColor: color.border }}>
            <View style={{ padding: 13, gap: 7, borderBottomWidth: 1, borderColor: color.border }}>
              <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Explorer</Text>
                <Button onPress={() => navigate(folder())} disabled={busy()} style={{ padding: 4 }}>
                  <Text style={{ color: color.accent, fontSize: 12 }}>Refresh</Text>
                </Button>
              </View>
              <Text testID="folder-path" class="truncate" style={{ color: color.muted, fontSize: 12 }}>
                {folder() || "Workspace root"}
              </Text>
            </View>
            <Scroll style={{ flex: 1, minHeight: 0 }}>
              <View style={{ padding: 7, gap: 2 }}>
                <If when={folder()}>
                  <Button testID="parent-folder" onPress={() => navigate(folder().split("/").slice(0, -1).join("/"))}
                    disabled={busy()} style={{ padding: 8, borderRadius: 4 }} hoverStyle={{ backgroundColor: color.bar }}>
                    <Text style={{ color: color.accent, fontSize: 13 }}>↑ Parent folder</Text>
                  </Button>
                </If>
                <Each of={entries()} key={(entry) => entry.name}>
                  {(entry) => {
                    const path = () => folder() ? folder() + "/" + entry().name : entry().name;
                    const isFolder = () => entry().kind === "directory";
                    return (
                      <Button testID={"entry-" + entry().name} selected={file()?.path === path()}
                        disabled={busy() || entry().kind === "other"}
                        onPress={() => isFolder() ? navigate(path()) : openFile(path(), entry().name)}
                        style={{ flexDirection: "row", alignItems: "center", gap: 8, padding: 8, borderRadius: 4 }}
                        hoverStyle={{ backgroundColor: color.bar }} selectedStyle={{ backgroundColor: color.selected }}>
                        <Text style={{ width: 18, color: isFolder() ? color.accent : color.muted, fontSize: 13 }}>
                          {isFolder() ? "▸" : "·"}
                        </Text>
                        <Text class="truncate" style={{ flex: 1, color: color.text, fontSize: 13 }}>{entry().name}</Text>
                      </Button>
                    );
                  }}
                </Each>
                <If when={!entries().length}>
                  <Text style={{ color: color.muted, padding: 8, fontSize: 13 }}>This folder is empty</Text>
                </If>
              </View>
            </Scroll>
          </View>
          <View style={{ flex: 1, minWidth: 0, minHeight: 0 }}>
            <If when={file()} else={
              <View style={{ flex: 1, alignItems: "center", justifyContent: "center" }}>
                <Text style={{ color: color.muted, fontSize: 14 }}>Select a file to view its contents</Text>
              </View>
            }>
              <View style={{
                flexDirection: "row", alignItems: "center", gap: 8, padding: 12,
                borderBottomWidth: 1, borderColor: color.border,
              }}>
                <Text testID="file-path" class="truncate" style={{ color: color.text, flex: 1, fontSize: 13 }}>
                  {file()?.path}
                </Text>
                <Text style={{ color: color.muted, fontSize: 12 }}>Read only</Text>
              </View>
              <Editor testID="file-view" value={file()?.text ?? ""} language={file()?.name} readOnly class="flex-1" />
            </If>
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Window id="main"><App /></Window>);
