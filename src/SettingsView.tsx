import { Scroll, Text, View, effect, signal } from "nsh";
import { Button, Editor, Input, Tab, Tabs } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import {
  ACTION_LABELS,
  ACTION_META,
  DEFAULT_KEYBINDINGS,
  normalizeKeystroke,
} from "./keybindings";
import {
  applyLspUi,
  ensureNestedObject,
  formatArgs,
  formatJsonObject,
  formatPatterns,
  isPlainObject,
  parseArgs,
  parseJsonObject,
  parseKeybindings,
  parseLspUi,
  parseOptionalFontSize,
  parsePatterns,
  pruneEmptySection,
  setOrDelete,
  tryParseJsonObject,
  type ConfigPayload,
  type KeybindingContext,
  type KeybindingRule,
  type LspServerConfig,
  type LspUiEntry,
} from "./settings";

export type SettingsScope = "local" | "daemon" | "workspace";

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

const button = { paddingHorizontal: 8, paddingVertical: 5, borderRadius: 4 };
const chip = { paddingHorizontal: 7, paddingVertical: 4, borderRadius: 4, borderWidth: 1, borderColor: color.border };
const inputStyle = {
  color: color.text,
  fontSize: 13,
  paddingHorizontal: 8,
  paddingVertical: 6,
  backgroundColor: color.canvas,
  borderRadius: 4,
  borderWidth: 1,
  borderColor: color.border,
};
const sectionStyle = {
  padding: 12,
  gap: 10,
  backgroundColor: color.sidebar,
  borderRadius: 6,
  borderWidth: 1,
  borderColor: color.border,
};

export function SettingsView(props: {
  initialScope?: SettingsScope;
  clientConfig: ConfigPayload;
  daemonConfig: ConfigPayload;
  workspaceConfig: ConfigPayload;
  hasWorkspace: boolean;
  onClientSaved: (payload: ConfigPayload) => void;
  onDaemonSaved: (payload: ConfigPayload) => void;
  onWorkspaceSaved: (payload: ConfigPayload) => void;
  onClose: () => void;
}) {
  const scope = signal<SettingsScope>(props.initialScope ?? "local");
  const rawMode = signal(false);
  const rawText = signal("{}");
  const busy = signal(false);
  const status = signal("");
  const localError = signal("");

  // Local settings state
  const localEditorFontSize = signal("");
  const localTerminalFontSize = signal("");
  const localWordWrap = signal(false);
  const localFormatOnSave = signal(false);
  const localHiddenPatterns = signal("");
  const userBindings = signal<KeybindingRule[]>([]);
  const kbKey = signal("");
  const kbAction = signal<string>("commands");
  const kbContext = signal<KeybindingContext>("global");

  // Daemon settings state
  const daemonShell = signal("");
  const daemonArgs = signal("");
  const daemonAgents = signal("");
  const lspEntries = signal<LspUiEntry[]>([]);
  const customServers = signal<LspServerConfig[]>([]);

  // Workspace settings state
  const workspaceWordWrap = signal<"inherit" | "on" | "off">("inherit");
  const workspaceFormatOnSave = signal<"inherit" | "on" | "off">("inherit");
  const workspaceEditorFontSize = signal("");
  const workspaceTerminalFontSize = signal("");
  const workspaceHiddenPatterns = signal("");

  function loadLocalFromDoc(doc: Record<string, unknown>) {
    const ed = isPlainObject(doc.editor) ? doc.editor : {};
    const term = isPlainObject(doc.terminal) ? doc.terminal : {};
    const exp = isPlainObject(doc.explorer) ? doc.explorer : {};
    localEditorFontSize.set(typeof ed.fontSize === "number" ? String(ed.fontSize) : "");
    localTerminalFontSize.set(typeof term.fontSize === "number" ? String(term.fontSize) : "");
    localWordWrap.set(ed.wordWrap === true);
    localFormatOnSave.set(ed.formatOnSave === true);
    localHiddenPatterns.set(Array.isArray(exp.hiddenPatterns)
      ? formatPatterns(exp.hiddenPatterns.filter((x): x is string => typeof x === "string"))
      : "");
    userBindings.set(parseKeybindings(doc.keybindings));
  }

  function loadDaemonFromDoc(doc: Record<string, unknown>) {
    const term = isPlainObject(doc.terminal) ? doc.terminal : {};
    daemonShell.set(typeof term.shell === "string" ? term.shell : "");
    daemonArgs.set(Array.isArray(term.args)
      ? formatArgs(term.args.filter((x): x is string => typeof x === "string"))
      : "");
    daemonAgents.set(Array.isArray(doc.agents) ? JSON.stringify(doc.agents) : "");
    const lsp = parseLspUi(doc);
    lspEntries.set(lsp.builtIn);
    customServers.set(lsp.custom);
  }

  function loadWorkspaceFromDoc(doc: Record<string, unknown>) {
    const ed = isPlainObject(doc.editor) ? doc.editor : {};
    const term = isPlainObject(doc.terminal) ? doc.terminal : {};
    const exp = isPlainObject(doc.explorer) ? doc.explorer : {};
    workspaceWordWrap.set(ed.wordWrap === true ? "on" : ed.wordWrap === false ? "off" : "inherit");
    workspaceFormatOnSave.set(ed.formatOnSave === true ? "on" : ed.formatOnSave === false ? "off" : "inherit");
    workspaceEditorFontSize.set(typeof ed.fontSize === "number" ? String(ed.fontSize) : "");
    workspaceTerminalFontSize.set(typeof term.fontSize === "number" ? String(term.fontSize) : "");
    workspaceHiddenPatterns.set(Array.isArray(exp.hiddenPatterns)
      ? formatPatterns(exp.hiddenPatterns.filter((x): x is string => typeof x === "string"))
      : "");
  }

  function currentPayload(target = scope()): ConfigPayload {
    if (target === "local") return props.clientConfig;
    if (target === "daemon") return props.daemonConfig;
    return props.workspaceConfig;
  }

  function syncFormFromPayload(target = scope()) {
    const doc = tryParseJsonObject(currentPayload(target).json);
    if (target === "local") loadLocalFromDoc(doc);
    else if (target === "daemon") loadDaemonFromDoc(doc);
    else loadWorkspaceFromDoc(doc);
    rawText.set(formatJsonObject(doc));
  }

  effect(() => {
    loadLocalFromDoc(tryParseJsonObject(props.clientConfig.json));
  });
  effect(() => {
    loadDaemonFromDoc(tryParseJsonObject(props.daemonConfig.json));
  });
  effect(() => {
    loadWorkspaceFromDoc(tryParseJsonObject(props.workspaceConfig.json));
  });
  effect(() => {
    const activeScope = scope();
    rawText.set(formatJsonObject(tryParseJsonObject(currentPayload(activeScope).json)));
  });

  function buildJsonFromForm(target = scope()): string {
    const base = tryParseJsonObject(currentPayload(target).json);
    const doc: Record<string, unknown> = { ...base };
    if (target === "local") {
      const editor = ensureNestedObject(doc, "editor");
      setOrDelete(editor, "fontSize", parseOptionalFontSize(localEditorFontSize(), "Editor font size"));
      if (localWordWrap()) editor.wordWrap = true;
      else if ("wordWrap" in editor) editor.wordWrap = false;
      if (localFormatOnSave()) editor.formatOnSave = true;
      else if ("formatOnSave" in editor) editor.formatOnSave = false;
      pruneEmptySection(doc, "editor");

      const terminal = ensureNestedObject(doc, "terminal");
      setOrDelete(terminal, "fontSize", parseOptionalFontSize(localTerminalFontSize(), "Terminal font size"));
      pruneEmptySection(doc, "terminal");

      const explorer = ensureNestedObject(doc, "explorer");
      const patterns = parsePatterns(localHiddenPatterns());
      setOrDelete(explorer, "hiddenPatterns", localHiddenPatterns().trim() ? patterns : undefined);
      pruneEmptySection(doc, "explorer");

      const bindings = userBindings();
      if (bindings.length > 0) doc.keybindings = bindings;
      else delete doc.keybindings;
      return formatJsonObject(doc);
    }

    if (target === "daemon") {
      const terminal = ensureNestedObject(doc, "terminal");
      const shell = daemonShell().trim();
      setOrDelete(terminal, "shell", shell || undefined);
      const args = parseArgs(daemonArgs());
      setOrDelete(terminal, "args", args.length > 0 ? args : undefined);
      pruneEmptySection(doc, "terminal");
      applyLspUi(doc, lspEntries(), customServers());
      const agents = daemonAgents().trim();
      if (agents) {
        const parsed: unknown = JSON.parse(agents);
        if (!Array.isArray(parsed)) throw new Error("Coding agents must be a JSON array");
        doc.agents = parsed;
      } else {
        delete doc.agents;
      }
      return formatJsonObject(doc);
    }

    const editor = ensureNestedObject(doc, "editor");
    setOrDelete(editor, "fontSize", parseOptionalFontSize(workspaceEditorFontSize(), "Editor font size"));
    const wrap = workspaceWordWrap();
    setOrDelete(editor, "wordWrap", wrap === "inherit" ? undefined : wrap === "on");
    const format = workspaceFormatOnSave();
    setOrDelete(editor, "formatOnSave", format === "inherit" ? undefined : format === "on");
    pruneEmptySection(doc, "editor");

    const terminal = ensureNestedObject(doc, "terminal");
    setOrDelete(terminal, "fontSize", parseOptionalFontSize(workspaceTerminalFontSize(), "Terminal font size"));
    pruneEmptySection(doc, "terminal");

    const explorer = ensureNestedObject(doc, "explorer");
    const patterns = parsePatterns(workspaceHiddenPatterns());
    setOrDelete(explorer, "hiddenPatterns", workspaceHiddenPatterns().trim() ? patterns : undefined);
    pruneEmptySection(doc, "explorer");

    return formatJsonObject(doc);
  }

  function switchScope(next: SettingsScope) {
    if (next === scope()) return;
    localError.set("");
    status.set("");
    scope.set(next);
    rawMode.set(false);
    syncFormFromPayload(next);
  }

  function toggleRaw() {
    localError.set("");
    status.set("");
    if (!rawMode()) {
      try {
        rawText.set(buildJsonFromForm());
        rawMode.set(true);
      } catch (failure) {
        localError.set(failure instanceof Error ? failure.message : String(failure));
      }
      return;
    }
    try {
      const doc = parseJsonObject(rawText());
      if (scope() === "local") loadLocalFromDoc(doc);
      else if (scope() === "daemon") loadDaemonFromDoc(doc);
      else loadWorkspaceFromDoc(doc);
      rawMode.set(false);
    } catch (failure) {
      localError.set(failure instanceof Error ? failure.message : String(failure));
    }
  }

  async function save() {
    if (busy()) return;
    busy.set(true);
    localError.set("");
    status.set("");
    try {
      const activeScope = scope();
      const json = rawMode() ? formatJsonObject(parseJsonObject(rawText())) : buildJsonFromForm(activeScope);
      if (activeScope === "local") {
        const saved: ConfigPayload = JSON.parse(await WorkspaceHost.clientConfigUpdate(json));
        props.onClientSaved(saved);
        rawText.set(formatJsonObject(tryParseJsonObject(saved.json)));
      } else if (activeScope === "daemon") {
        const saved: ConfigPayload = JSON.parse(await WorkspaceHost.daemonConfigUpdate(json));
        props.onDaemonSaved(saved);
        rawText.set(formatJsonObject(tryParseJsonObject(saved.json)));
      } else {
        const saved: ConfigPayload = JSON.parse(await WorkspaceHost.workspaceConfigUpdate(json));
        props.onWorkspaceSaved(saved);
        rawText.set(formatJsonObject(tryParseJsonObject(saved.json)));
      }
      status.set("Saved");
    } catch (failure) {
      localError.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      busy.set(false);
    }
  }

  async function reloadDaemon() {
    if (busy()) return;
    busy.set(true);
    localError.set("");
    status.set("");
    try {
      const reloaded: ConfigPayload = JSON.parse(await WorkspaceHost.daemonReload());
      props.onDaemonSaved(reloaded);
      loadDaemonFromDoc(tryParseJsonObject(reloaded.json));
      rawText.set(formatJsonObject(tryParseJsonObject(reloaded.json)));
      status.set("Reloaded daemon config");
    } catch (failure) {
      localError.set(failure instanceof Error ? failure.message : String(failure));
    } finally {
      busy.set(false);
    }
  }

  function updateLsp(name: LspUiEntry["name"], patch: Partial<LspUiEntry>) {
    lspEntries.set(lspEntries().map((entry) => entry.name === name ? { ...entry, ...patch } : entry));
  }

  function addBindingRule(unbind = false) {
    const normalized = normalizeKeystroke(kbKey());
    if (!normalized) {
      localError.set("Enter a keystroke such as mod+k or alt+z");
      return;
    }
    const action = unbind ? null : kbAction().trim() || null;
    localError.set("");
    userBindings.set([
      ...userBindings(),
      { key: normalized, action, context: kbContext() },
    ]);
    kbKey.set("");
  }

  function unbindDefault(rule: KeybindingRule) {
    localError.set("");
    userBindings.set([
      ...userBindings(),
      { key: rule.key, action: null, context: rule.context ?? "global" },
    ]);
  }

  function removeBinding(index: number) {
    userBindings.set(userBindings().filter((_, idx) => idx !== index));
  }

  const pathLabel = () => {
    const p = currentPayload().path;
    if (p) return p;
    if (scope() === "local") return "$XDG_CONFIG_HOME/outpost/client.json";
    if (scope() === "daemon") return "$XDG_CONFIG_HOME/outpost/config.json";
    return "<workspace>/.outpost/settings.json";
  };

  return (
    <View testID="settings-view" style={{ flex: 1, minHeight: 0, backgroundColor: color.canvas }}>
      <View style={{
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 10,
        minHeight: 40,
        gap: 8,
        backgroundColor: color.sidebar,
        borderBottomWidth: 1,
        borderColor: color.border,
      }}>
        <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Settings</Text>
        <Tabs orientation="horizontal" accessibilityLabel="Settings scope" style={{ flexDirection: "row", gap: 4, flex: 1 }}>
          <Tab testID="settings-scope-local" selected={scope() === "local"} onPress={() => switchScope("local")}
            selectedStyle={{ backgroundColor: color.selected }} style={button}>
            <Text style={{ color: scope() === "local" ? color.accent : color.text, fontSize: 12 }}>Local</Text>
          </Tab>
          <Tab testID="settings-scope-daemon" selected={scope() === "daemon"} onPress={() => switchScope("daemon")}
            selectedStyle={{ backgroundColor: color.selected }} style={button}>
            <Text style={{ color: scope() === "daemon" ? color.accent : color.text, fontSize: 12 }}>Daemon</Text>
          </Tab>
          <If when={props.hasWorkspace}>
            <Tab testID="settings-scope-workspace" selected={scope() === "workspace"} onPress={() => switchScope("workspace")}
              selectedStyle={{ backgroundColor: color.selected }} style={button}>
              <Text style={{ color: scope() === "workspace" ? color.accent : color.text, fontSize: 12 }}>Workspace</Text>
            </Tab>
          </If>
        </Tabs>
        <If when={scope() === "daemon"}>
          <Button testID="settings-daemon-reload" disabled={busy()} onPress={reloadDaemon} style={button}>
            <Text style={{ color: color.accent, fontSize: 12 }}>Reload from disk</Text>
          </Button>
        </If>
        <Button testID="settings-toggle-raw" disabled={busy()} onPress={toggleRaw} style={button}>
          <Text style={{ color: color.accent, fontSize: 12 }}>{rawMode() ? "Form" : "Edit JSON"}</Text>
        </Button>
        <Button testID="settings-save" disabled={busy()} onPress={save} style={{ ...button, backgroundColor: color.selected }}>
          <Text style={{ color: color.accent, fontSize: 12, fontWeight: 700 }}>Save</Text>
        </Button>
        <Button testID="settings-close" onPress={props.onClose} style={button}>
          <Text style={{ color: color.muted, fontSize: 12 }}>Close</Text>
        </Button>
      </View>

      <View style={{
        flexDirection: "row",
        alignItems: "center",
        paddingHorizontal: 12,
        paddingVertical: 6,
        gap: 8,
        backgroundColor: color.bar,
        borderBottomWidth: 1,
        borderColor: color.border,
      }}>
        <Text testID="settings-path" class="truncate" style={{ color: color.muted, fontSize: 12, flex: 1 }}>
          File: {pathLabel()}
        </Text>
        <If when={status()}>
          <Text testID="settings-status" style={{ color: color.accent, fontSize: 12 }}>{status()}</Text>
        </If>
      </View>

      <If when={localError()}>
        <View style={{ paddingHorizontal: 12, paddingVertical: 8, backgroundColor: "#3b2a2a" }}>
          <Text testID="settings-error" style={{ color: color.error, fontSize: 12 }}>{localError()}</Text>
        </View>
      </If>

      <If when={rawMode()} else={
        <Scroll style={{ flex: 1, minHeight: 0 }}>
          <View style={{ padding: 14, gap: 12 }}>
            <If when={scope() === "local"}>
              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Editor & Terminal</Text>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Editor font size (8-72, default 13)</Text>
                  <Input testID="settings-local-editor-font-size" value={localEditorFontSize()} placeholder="13"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => localEditorFontSize.set(value)} style={inputStyle} />
                </View>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Terminal font size (8-72, inherits editor when blank)</Text>
                  <Input testID="settings-local-terminal-font-size" value={localTerminalFontSize()} placeholder="13 (inherit editor)"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => localTerminalFontSize.set(value)} style={inputStyle} />
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ color: color.text, fontSize: 13 }}>Word wrap</Text>
                  <Button testID="settings-local-word-wrap" selected={localWordWrap()}
                    onPress={() => localWordWrap.set(!localWordWrap())}
                    style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                    <Text style={{ color: localWordWrap() ? color.accent : color.text, fontSize: 12 }}>
                      {localWordWrap() ? "On" : "Off"}
                    </Text>
                  </Button>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ color: color.text, fontSize: 13 }}>Format on save</Text>
                  <Button testID="settings-local-format-on-save" selected={localFormatOnSave()}
                    onPress={() => localFormatOnSave.set(!localFormatOnSave())}
                    style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                    <Text style={{ color: localFormatOnSave() ? color.accent : color.text, fontSize: 12 }}>
                      {localFormatOnSave() ? "On" : "Off"}
                    </Text>
                  </Button>
                </View>
              </View>

              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Explorer</Text>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Hidden glob patterns (comma-separated, default .git)</Text>
                  <Input testID="settings-local-hidden-patterns" value={localHiddenPatterns()} placeholder=".git"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => localHiddenPatterns.set(value)} style={inputStyle} />
                </View>
              </View>

              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Keybindings (context-aware)</Text>
                <Text style={{ color: color.muted, fontSize: 12 }}>
                  Contexts: global (everywhere), editor (editor focused), terminal (terminal focused).
                </Text>

                <View style={{ gap: 6, padding: 8, backgroundColor: color.canvas, borderRadius: 4, borderWidth: 1, borderColor: color.border }}>
                  <View style={{ flexDirection: "row", gap: 6, alignItems: "center" }}>
                    <Input testID="settings-kb-key" value={kbKey()} placeholder="Keystroke (e.g. mod+k)"
                      autoCorrect={false} autoCapitalize="none"
                      onChange={({ value }) => kbKey.set(value)} style={{ ...inputStyle, flex: 1 }} />
                    <Input testID="settings-kb-action" value={kbAction()} placeholder="Action ID"
                      autoCorrect={false} autoCapitalize="none"
                      onChange={({ value }) => kbAction.set(value)} style={{ ...inputStyle, flex: 1 }} />
                    <Button testID="settings-add-keybinding" onPress={() => addBindingRule(false)}
                      style={{ ...button, backgroundColor: color.selected }}>
                      <Text style={{ color: color.accent, fontSize: 12 }}>Add rule</Text>
                    </Button>
                    <Button testID="settings-unbind-keybinding" onPress={() => addBindingRule(true)} style={chip}>
                      <Text style={{ color: color.muted, fontSize: 12 }}>Unbind</Text>
                    </Button>
                  </View>
                  <View style={{ flexDirection: "row", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
                    <Text style={{ color: color.muted, fontSize: 11 }}>Context:</Text>
                    <Each of={["global", "editor", "terminal"] as KeybindingContext[]} key={(ctx) => ctx}>
                      {(ctx) => (
                        <Button testID={"settings-kb-context-" + ctx()} selected={kbContext() === ctx()}
                          onPress={() => kbContext.set(ctx())}
                          style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                          <Text style={{ color: kbContext() === ctx() ? color.accent : color.text, fontSize: 11 }}>{ctx()}</Text>
                        </Button>
                      )}
                    </Each>
                  </View>
                  <View style={{ flexDirection: "row", gap: 4, alignItems: "center", flexWrap: "wrap" }}>
                    <Text style={{ color: color.muted, fontSize: 11 }}>Actions:</Text>
                    <Each of={ACTION_META} key={(item) => item.id}>
                      {(item) => (
                        <Button testID={"settings-kb-pick-" + item().id} selected={kbAction() === item().id}
                          onPress={() => kbAction.set(item().id)}
                          style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                          <Text style={{ color: kbAction() === item().id ? color.accent : color.muted, fontSize: 11 }}>{item().label}</Text>
                        </Button>
                      )}
                    </Each>
                  </View>
                </View>

                <If when={userBindings().length > 0}>
                  <View style={{ gap: 4 }}>
                    <Text style={{ color: color.text, fontSize: 12, fontWeight: 700 }}>User overrides</Text>
                    <Each of={userBindings()} key={(_, index) => index}>
                      {(rule, index) => (
                        <View testID={"settings-kb-user-" + index()} style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 3 }}>
                          <Text style={{ color: color.accent, fontSize: 12, fontFamily: "monospace", width: 120 }}>{rule().key}</Text>
                          <Text style={{ color: color.muted, fontSize: 12, width: 70 }}>{rule().context ?? "global"}</Text>
                          <Text style={{ color: color.text, fontSize: 12, flex: 1 }}>
                            {rule().action ? (ACTION_LABELS[rule().action!] ?? rule().action) : "Unbound"}
                          </Text>
                          <Button testID={"settings-kb-remove-" + index()} onPress={() => removeBinding(index())} style={chip}>
                            <Text style={{ color: color.error, fontSize: 11 }}>Remove</Text>
                          </Button>
                        </View>
                      )}
                    </Each>
                  </View>
                </If>

                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.text, fontSize: 12, fontWeight: 700 }}>Defaults</Text>
                  <Each of={[...DEFAULT_KEYBINDINGS]} key={(rule) => `${rule.context ?? "global"}:${rule.key}`}>
                    {(rule, index) => (
                      <View style={{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 2 }}>
                        <Text style={{ color: color.text, fontSize: 12, fontFamily: "monospace", width: 120 }}>{rule().key}</Text>
                        <Text style={{ color: color.muted, fontSize: 12, width: 70 }}>{rule().context ?? "global"}</Text>
                        <Text style={{ color: color.muted, fontSize: 12, flex: 1 }}>
                          {rule().action ? (ACTION_LABELS[rule().action!] ?? rule().action) : "Unbound"}
                        </Text>
                        <Button testID={"settings-kb-default-unbind-" + index()} onPress={() => unbindDefault(rule())} style={chip}>
                          <Text style={{ color: color.muted, fontSize: 11 }}>Unbind</Text>
                        </Button>
                      </View>
                    )}
                  </Each>
                </View>
              </View>
            </If>

            <If when={scope() === "daemon"}>
              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Default Terminal Shell</Text>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Shell path (blank uses $SHELL or /bin/sh)</Text>
                  <Input testID="settings-daemon-shell" value={daemonShell()} placeholder="/bin/bash"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => daemonShell.set(value)} style={inputStyle} />
                </View>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Shell arguments (space-separated or JSON array)</Text>
                  <Input testID="settings-daemon-args" value={daemonArgs()} placeholder="-l"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => daemonArgs.set(value)} style={inputStyle} />
                </View>
              </View>

              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Coding Agents</Text>
                <Text style={{ color: color.muted, fontSize: 12 }}>JSON list of name, command, and optional args. Blank uses Codex, Claude, and Cursor Agent.</Text>
                <Input testID="settings-daemon-agents" value={daemonAgents()} placeholder={'[{"name":"Codex","command":"codex"}]'}
                  autoCorrect={false} autoCapitalize="none"
                  onChange={({ value }) => daemonAgents.set(value)} style={inputStyle} />
              </View>

              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Language Servers</Text>
                <Text style={{ color: color.muted, fontSize: 12 }}>
                  Saving or reloading restarts changed or disabled language servers immediately without restarting outpostd.
                </Text>
                <Each of={lspEntries()} key={(entry) => entry.name}>
                  {(entry) => (
                    <View style={{ padding: 10, gap: 6, backgroundColor: color.canvas, borderRadius: 4, borderWidth: 1, borderColor: color.border }}>
                      <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                        <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>{entry().label}</Text>
                        <Button testID={"settings-lsp-" + entry().name + "-enabled"} selected={entry().enabled}
                          onPress={() => updateLsp(entry().name, { enabled: !entry().enabled })}
                          style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                          <Text style={{ color: entry().enabled ? color.accent : color.muted, fontSize: 12 }}>
                            {entry().enabled ? "Enabled" : "Disabled"}
                          </Text>
                        </Button>
                      </View>
                      <View style={{ flexDirection: "row", gap: 8 }}>
                        <Input testID={"settings-lsp-" + entry().name + "-command"} value={entry().command}
                          placeholder="Executable or path" autoCorrect={false} autoCapitalize="none"
                          onChange={({ value }) => updateLsp(entry().name, { command: value })} style={{ ...inputStyle, flex: 1 }} />
                        <Input testID={"settings-lsp-" + entry().name + "-args"} value={entry().argsText}
                          placeholder="Arguments" autoCorrect={false} autoCapitalize="none"
                          onChange={({ value }) => updateLsp(entry().name, { argsText: value })} style={{ ...inputStyle, flex: 1 }} />
                      </View>
                    </View>
                  )}
                </Each>
                <If when={customServers().length > 0}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>
                    Custom configured servers preserved: {customServers().map((server) => server.name).join(", ")}
                  </Text>
                </If>
              </View>
            </If>

            <If when={scope() === "workspace"}>
              <View style={sectionStyle}>
                <Text style={{ color: color.text, fontSize: 13, fontWeight: 700 }}>Workspace Overrides</Text>
                <Text style={{ color: color.muted, fontSize: 12 }}>
                  Stored in .outpost/settings.json. Terminal shell and language server executables are configured in Daemon settings.
                </Text>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ color: color.text, fontSize: 13 }}>Word wrap</Text>
                  <View style={{ flexDirection: "row", gap: 4 }}>
                    <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => mode}>
                      {(mode) => (
                        <Button testID={"settings-workspace-word-wrap-" + mode()} selected={workspaceWordWrap() === mode()}
                          onPress={() => workspaceWordWrap.set(mode())}
                          style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                          <Text style={{ color: workspaceWordWrap() === mode() ? color.accent : color.text, fontSize: 12 }}>
                            {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                          </Text>
                        </Button>
                      )}
                    </Each>
                  </View>
                </View>
                <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between" }}>
                  <Text style={{ color: color.text, fontSize: 13 }}>Format on save</Text>
                  <View style={{ flexDirection: "row", gap: 4 }}>
                    <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => mode}>
                      {(mode) => (
                        <Button testID={"settings-workspace-format-on-save-" + mode()} selected={workspaceFormatOnSave() === mode()}
                          onPress={() => workspaceFormatOnSave.set(mode())}
                          style={chip} selectedStyle={{ backgroundColor: color.selected }}>
                          <Text style={{ color: workspaceFormatOnSave() === mode() ? color.accent : color.text, fontSize: 12 }}>
                            {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                          </Text>
                        </Button>
                      )}
                    </Each>
                  </View>
                </View>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Editor font size override (8-72, blank inherits Local)</Text>
                  <Input testID="settings-workspace-editor-font-size" value={workspaceEditorFontSize()} placeholder="Inherit from Local"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => workspaceEditorFontSize.set(value)} style={inputStyle} />
                </View>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Terminal font size override (8-72, blank inherits Local)</Text>
                  <Input testID="settings-workspace-terminal-font-size" value={workspaceTerminalFontSize()} placeholder="Inherit from Local"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => workspaceTerminalFontSize.set(value)} style={inputStyle} />
                </View>
                <View style={{ gap: 4 }}>
                  <Text style={{ color: color.muted, fontSize: 12 }}>Explorer hidden patterns override (comma-separated, blank inherits Local)</Text>
                  <Input testID="settings-workspace-hidden-patterns" value={workspaceHiddenPatterns()} placeholder="Inherit from Local"
                    autoCorrect={false} autoCapitalize="none"
                    onChange={({ value }) => workspaceHiddenPatterns.set(value)} style={inputStyle} />
                </View>
              </View>
            </If>
          </View>
        </Scroll>
      }>
        <View style={{ flex: 1, minHeight: 0, padding: 10 }}>
          <Editor testID="settings-raw-json" value={rawText()} language="settings.json"
            onChange={({ value }) => rawText.set(value)} style={{ flex: 1, minHeight: 0 }} />
        </View>
      </If>
    </View>
  );
}
