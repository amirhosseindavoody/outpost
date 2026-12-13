import { batch, mount, Scroll, signal, Text, View } from "nsh";
import { Button, Editor, type EditorRef } from "nsh/base";
import { Window } from "nsh/desktop";
import { WorkspaceHost } from "outpost-native";
import { TerminalPane, type FileLocation } from "./src/TerminalPane";

type Entry = { name: string; kind: "directory" | "file" | "other" };
type Workspace = { root: string; host: string | null; entries: Entry[] };
type RemoteUpgrade = { host: string; pid: number; version: string };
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
  const upgrade = signal<RemoteUpgrade | null>(null);
  let navigation = 0;
  let editor: EditorRef | undefined;

  function reportError(failure: unknown) {
    error.set(failure instanceof Error ? failure.message : String(failure));
  }

  async function run(action: () => Promise<void>) {
    if (busy()) return;
    busy.set(true);
    error.set("");
    try {
      await action();
    } catch (failure) {
      reportError(failure);
    } finally {
      busy.set(false);
    }
  }

  function connect(approveUpgrade = false) {
    return run(async () => {
      upgrade.set(null);
      const opened: Workspace | { upgrade: RemoteUpgrade } = JSON.parse(await WorkspaceHost.open(approveUpgrade));
      if ("upgrade" in opened) {
        upgrade.set(opened.upgrade);
        return;
      }
      workspace.set(opened);
      entries.set(opened.entries);
      folder.set("");
      file.set(null);
    });
  }

  function navigate(path: string) {
    return run(() => listFolder(path));
  }

  async function listFolder(path: string) {
    const request = ++navigation;
    const listed: Entry[] = JSON.parse(await WorkspaceHost.list(path || "."));
    if (request === navigation) batch(() => {
      entries.set(listed);
      folder.set(path);
    });
  }

  function followDirectory(cwd: string) {
    const root = workspace()?.root;
    if (!root) return;
    const prefix = root.endsWith("/") ? root : root + "/";
    const relative = cwd === root ? "" : cwd.startsWith(prefix) ? cwd.slice(prefix.length) : undefined;
    if (relative === undefined || relative === folder()) {
      navigation++;
      return;
    }
    void listFolder(relative).catch(reportError);
  }

  function openFile(path: string, name: string, location?: FileLocation) {
    return run(async () => {
      const text = await WorkspaceHost.read(path);
      file.set({ path, name, text });
      if (location?.line !== undefined) {
        const line = location.line - 1;
        const position = { line, column: (location.column ?? 1) - 1 };
        // The native component applies its new value in the next layout pass.
        setTimeout(() => {
          if (file()?.path !== path) return;
          editor?.setSelections([{ anchor: position, head: position }]);
          editor?.revealPosition(position, true);
        }, 30);
      }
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
          <If when={upgrade()} else={
            <Text style={{ color: color.text, fontSize: 15 }}>{busy() ? "Opening workspace…" : "Workspace unavailable"}</Text>
          }>
            <Text testID="remote-upgrade" style={{ color: color.text, fontSize: 15 }}>Replace the running daemon on {upgrade()?.host}?</Text>
            <Text style={{ color: color.muted, fontSize: 13 }}>
              {upgrade()?.version || "Unknown version"} (PID {upgrade()?.pid}). This will disconnect its clients and close running terminals.
            </Text>
            <View style={{ flexDirection: "row", gap: 8 }}>
              <Button testID="confirm-remote-upgrade" onPress={() => connect(true)} style={{ padding: 9, backgroundColor: color.selected, borderRadius: 5 }}>
                <Text style={{ color: color.accent }}>Replace and connect</Text>
              </Button>
              <Button testID="cancel-remote-upgrade" onPress={() => upgrade.set(null)} style={{ padding: 9, backgroundColor: color.bar, borderRadius: 5 }}>
                <Text style={{ color: color.text }}>Cancel</Text>
              </Button>
            </View>
          </If>
          <If when={!busy() && !upgrade()}>
            <Button testID="retry-connection" onPress={() => connect()} style={{ padding: 9, backgroundColor: color.bar, borderRadius: 5 }}>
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
            <View style={{ flex: 1, minHeight: 0 }}>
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
              <Editor testID="file-view" ref={(ref) => { editor = ref; }} value={file()?.text ?? ""} language={file()?.name} readOnly class="flex-1" />
            </If>
            </View>
            <TerminalPane onDirectory={followDirectory} onError={reportError}
              onFile={(location) => openFile(location.path, location.path.split("/").pop() ?? location.path, location)} />
          </View>
        </View>
      </If>
    </View>
  );
}

mount(() => <Window id="main"><App /></Window>);
