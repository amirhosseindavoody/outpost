import { Scroll, Text, View, effect, signal, type JSX } from "nsh";
import { Button, Editor, Input, ShortcutInput, Tab, Tabs } from "nsh/base";
import { WorkspaceHost } from "outpost-native";
import { formatRulerText, parseRulerText } from "./editorView";
import { Icon, IconButton, type IconName } from "./Icon";
import {
  ACTION_META,
  DEFAULT_KEYBINDINGS,
  keystrokeLabel,
  normalizeKeystroke,
  recordedKeystroke,
} from "./keybindings";
import {
  applyLspUi,
  associationsInDocument,
  ensureNestedObject,
  formatArgs,
  formatAssociations,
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
  writeAssociations,
  type ConfigPayload,
  type KeybindingContext,
  type KeybindingRule,
  type LspServerEntry,
  type LspUiEntry,
} from "./settings";

import { compileHighlighters, describeRequirements, flattenColorTokens, unmetRequirements, type PackageEntry } from "./packages";
import { PackageInstallCard, PackageRowTools } from "./settings/PackageManager";
import { rtlLabel, t } from "./i18n";
import { agentSetupLine, parseAgentSetup, setupOn, type AgentSetup } from "./state/agentSetup";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import type { ModuleName, Modules } from "./modules";
import { ModuleSwitches } from "./settings/ModuleSwitches";
import { parseAnimationStyle, parsePaneStyle, Segmented, Switch as UiSwitch, type AnimationStyle, type PaneStyle } from "./ui";

export type SettingsScope = "local" | "daemon" | "workspace";
type CategoryItem = { id: string; label: string; icon: IconName };

const SCOPE_CATEGORIES: Record<SettingsScope, CategoryItem[]> = {
  local: [
    { id: "editor", label: t("settings.category.editor"), icon: "code" },
    { id: "terminal", label: t("settings.category.terminal"), icon: "terminal" },
    { id: "explorer", label: t("settings.category.explorer"), icon: "folder-open" },
    { id: "interface", label: t("settings.category.interface"), icon: "sparkles" },
    { id: "modules", label: t("settings.category.modules"), icon: "list-checks" },
    { id: "keybindings", label: t("settings.category.keybindings"), icon: "command" },
    { id: "packages", label: t("settings.category.packages"), icon: "package" },
  ],
  daemon: [
    { id: "terminal", label: t("settings.category.terminalShell"), icon: "terminal" },
    { id: "agents", label: t("settings.category.agents"), icon: "bot" },
    { id: "lsp", label: t("settings.category.lsp"), icon: "server" },
    { id: "packages", label: t("settings.category.packages"), icon: "package" },
  ],
  workspace: [
    { id: "editor", label: t("settings.category.editor"), icon: "code" },
    { id: "terminal", label: t("settings.category.terminal"), icon: "terminal" },
    { id: "explorer", label: t("settings.category.explorer"), icon: "folder-open" },
    { id: "packages", label: t("settings.category.packages"), icon: "package" },
  ],
};

const button = { paddingHorizontal: space.base, paddingVertical: space.snug, borderRadius: radius.base };
const chip = { paddingHorizontal: space.cozy, paddingVertical: space.snug, borderRadius: radius.base, borderWidth: 1, borderColor: colors.border };
const inputStyle = {
  color: colors.foreground,
  fontSize: fontSize.sm,
  paddingHorizontal: space.base,
  paddingVertical: space.cozy,
  backgroundColor: colors.background,
  borderRadius: radius.base,
  borderWidth: 1,
  borderColor: colors.border,
};
/** ShortcutInput draws its own text, which takes its color and size from classes. */
function recorderText(color: string): string {
  return `text-[${color.replace(/\s+/g, "_")}] text-[${fontSize.sm}px]`;
}

function keybindingLabel(action: string | null | undefined): string {
  if (!action) return t("settings.label.unbound");
  const key = `keybinding.${action}`;
  const text = t(key);
  return text === key ? action : text;
}

const sectionHeaderStyle = {
  color: colors.muted,
  fontSize: fontSize.label,
  fontWeight: 600 as const,
  ...rtlLabel,
};
const cardStyle = {
  backgroundColor: colors.surface,
  borderRadius: radius.md,
  borderWidth: 1,
  borderColor: colors.border,
  overflow: "hidden" as const,
};

function SettingRow(props: {
  label: string;
  description: string;
  first?: boolean;
  testID?: string;
  children: JSX.Element;
}) {
  return (
    <View
      testID={props.testID}
      style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        justifyContent: "space-between",
        columnGap: space.wide,
        rowGap: space.base,
        paddingHorizontal: space.section,
        paddingVertical: space.comfy,
        minHeight: 48,
        borderTopWidth: props.first ? 0 : 1,
        borderColor: colors.border,
      }}
    >
      <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 2 }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500, ...rtlLabel }}>{props.label}</Text>
        <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{props.description}</Text>
      </View>
      <View style={{ flexShrink: 0, alignItems: "flex-end" }}>
        {props.children}
      </View>
    </View>
  );
}

function SettingSwitch(props: {
  testID: string;
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}) {
  return <UiSwitch testID={props.testID} label={props.label} checked={props.checked} onChange={props.onChange} />;
}

export function SettingsView(props: {
  initialScope?: SettingsScope;
  initialCategory?: string;
  clientConfig: ConfigPayload;
  daemonConfig: ConfigPayload;
  workspaceConfig: ConfigPayload;
  hasWorkspace: boolean;
  packages: () => PackageEntry[];
  packagesBusy: () => boolean;
  modules: Modules;
  onModule: (name: ModuleName, on: boolean) => void;
  onSetPackageEnabled: (id: string, enabled: boolean) => void;
  onReloadPackages: () => void;
  /** Installing, removing or updating a package gave a new list. */
  onPackagesChanged?: (entries: PackageEntry[]) => void;
  /** Where the daemon runs, for the install question: "this computer" or a host name. */
  daemonHost?: string;
  onClientSaved: (payload: ConfigPayload) => void;
  onDaemonSaved: (payload: ConfigPayload) => void;
  onWorkspaceSaved: (payload: ConfigPayload) => void;
  onClose: () => void;
}) {
  const initialScope = props.initialScope ?? "local";
  const scope = signal<SettingsScope>(initialScope);
  const validInitialCategory = SCOPE_CATEGORIES[initialScope].some((c) => c.id === props.initialCategory)
    ? props.initialCategory!
    : SCOPE_CATEGORIES[initialScope][0]!.id;
  const category = signal<string>(validInitialCategory);
  // Settings ▸ Agents: the skill and session hook that teach coding agents
  // on the daemon's host to use `outpost`.
  const agentSetup = signal<AgentSetup | null>(null);
  const agentSetupBusy = signal(false);
  const agentSetupMessage = signal("");
  async function runAgentSetup(action: "status" | "install" | "remove") {
    if (typeof (WorkspaceHost as { agentSetup?: unknown }).agentSetup !== "function") {
      agentSetupMessage.set("This outpost cannot set up agents.");
      return;
    }
    agentSetupBusy.set(true);
    try {
      const setup = parseAgentSetup(await WorkspaceHost.agentSetup(action));
      agentSetup.set(setup);
      agentSetupMessage.set(action === "status" ? "" : setup && setup.changed.length > 0 ? setup.changed.join("\n") : "Nothing to change.");
    } catch (failure) {
      agentSetupMessage.set(failure instanceof Error ? failure.message : String(failure));
      if (action !== "status") void runAgentSetup("status");
    } finally {
      agentSetupBusy.set(false);
    }
  }
  effect(() => {
    if (scope() === "daemon" && category() === "agents") void runAgentSetup("status");
  });
  const rawMode = signal(false);
  // Settings is a dock tab now, so it can sit in a narrow split: under this
  // width the categories become a column of icons.
  const narrow = signal(false);
  const rawText = signal("{}");
  const busy = signal(false);
  const status = signal("");
  const localError = signal("");

  // Local settings state
  const localEditorFontSize = signal("");
  const localTerminalFontSize = signal("");
  const localWordWrap = signal(false);
  const localFormatOnSave = signal(false);
  const localSaveActions = signal<string[]>([]);
  const localAutoSave = signal(false);
  const localTrimTrailing = signal(false);
  const localFinalNewline = signal(false);
  const localShowWhitespaces = signal(false);
  const localInlayHints = signal(true);
  const localIndentGuides = signal(true);
  const localRulers = signal("");
  const localHiddenPatterns = signal("");
  const localAssociations = signal("");
  const localAnimation = signal<AnimationStyle>("snappy");
  const localPanes = signal<PaneStyle>("comfortable");
  const userBindings = signal<KeybindingRule[]>([]);
  const kbKey = signal("");
  const kbRecording = signal(false);
  let kbRecorder: { blur(): void } | undefined;
  const kbAction = signal<string>("commands");
  const kbContext = signal<KeybindingContext>("global");

  // Daemon settings state
  const daemonShell = signal("");
  const daemonArgs = signal("");
  const daemonAgents = signal("");
  const lspEntries = signal<LspUiEntry[]>([]);
  const customServers = signal<LspServerEntry[]>([]);

  // Workspace settings state
  const workspaceWordWrap = signal<"inherit" | "on" | "off">("inherit");
  const workspaceFormatOnSave = signal<"inherit" | "on" | "off">("inherit");
  const workspaceAutoSave = signal<"inherit" | "on" | "off">("inherit");
  const workspaceTrimTrailing = signal<"inherit" | "on" | "off">("inherit");
  const workspaceFinalNewline = signal<"inherit" | "on" | "off">("inherit");
  const workspaceShowWhitespaces = signal<"inherit" | "on" | "off">("inherit");
  const workspaceIndentGuides = signal<"inherit" | "on" | "off">("inherit");
  const workspaceRulers = signal("");
  const workspaceEditorFontSize = signal("");
  const workspaceTerminalFontSize = signal("");
  const workspaceHiddenPatterns = signal("");
  const workspaceAssociations = signal("");

  function loadLocalFromDoc(doc: Record<string, unknown>) {
    const ed = isPlainObject(doc.editor) ? doc.editor : {};
    const term = isPlainObject(doc.terminal) ? doc.terminal : {};
    const exp = isPlainObject(doc.explorer) ? doc.explorer : {};
    localEditorFontSize.set(typeof ed.fontSize === "number" ? String(ed.fontSize) : "");
    localTerminalFontSize.set(typeof term.fontSize === "number" ? String(term.fontSize) : "");
    localWordWrap.set(ed.wordWrap === true);
    localFormatOnSave.set(ed.formatOnSave === true);
    localSaveActions.set(Array.isArray(ed.codeActionsOnSave) ? ed.codeActionsOnSave.filter((kind) => typeof kind === "string") : []);
    localAutoSave.set(ed.autoSave === true);
    localTrimTrailing.set(ed.trimTrailingWhitespace === true);
    localFinalNewline.set(ed.insertFinalNewline === true);
    localShowWhitespaces.set(ed.showWhitespaces === true);
    localInlayHints.set(ed.inlayHints !== false);
    localIndentGuides.set(ed.indentGuides !== false);
    localRulers.set(Array.isArray(ed.rulers) ? formatRulerText(ed.rulers.filter((item): item is number => typeof item === "number")) : "");
    localHiddenPatterns.set(Array.isArray(exp.hiddenPatterns)
      ? formatPatterns(exp.hiddenPatterns.filter((x): x is string => typeof x === "string"))
      : "");
    localAssociations.set(formatAssociations(associationsInDocument(doc)));
    const look = isPlainObject(doc.appearance) ? doc.appearance : {};
    localAnimation.set(parseAnimationStyle(look.animation));
    localPanes.set(parsePaneStyle(look.panes));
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
    workspaceAutoSave.set(ed.autoSave === true ? "on" : ed.autoSave === false ? "off" : "inherit");
    workspaceTrimTrailing.set(ed.trimTrailingWhitespace === true ? "on" : ed.trimTrailingWhitespace === false ? "off" : "inherit");
    workspaceFinalNewline.set(ed.insertFinalNewline === true ? "on" : ed.insertFinalNewline === false ? "off" : "inherit");
    workspaceShowWhitespaces.set(ed.showWhitespaces === true ? "on" : ed.showWhitespaces === false ? "off" : "inherit");
    workspaceIndentGuides.set(ed.indentGuides === true ? "on" : ed.indentGuides === false ? "off" : "inherit");
    workspaceRulers.set(Array.isArray(ed.rulers)
      ? ed.rulers.length ? formatRulerText(ed.rulers.filter((item): item is number => typeof item === "number")) : "none"
      : "");
    workspaceEditorFontSize.set(typeof ed.fontSize === "number" ? String(ed.fontSize) : "");
    workspaceTerminalFontSize.set(typeof term.fontSize === "number" ? String(term.fontSize) : "");
    workspaceHiddenPatterns.set(Array.isArray(exp.hiddenPatterns)
      ? formatPatterns(exp.hiddenPatterns.filter((x): x is string => typeof x === "string"))
      : "");
    workspaceAssociations.set(formatAssociations(associationsInDocument(doc)));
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

  function writeRulers(editor: Record<string, unknown>, text: string, blankNone: boolean) {
    const trimmed = text.trim();
    if (!trimmed || (blankNone && trimmed.toLowerCase() === "none")) {
      delete editor.rulers;
      return;
    }
    if (trimmed.toLowerCase() === "none") {
      editor.rulers = [];
      return;
    }
    editor.rulers = parseRulerText(trimmed);
  }

  function buildJsonFromForm(target = scope()): string {
    const base = tryParseJsonObject(currentPayload(target).json);
    const doc: Record<string, unknown> = { ...base };
    if (target === "local") {
      const editor = ensureNestedObject(doc, "editor");
      setOrDelete(editor, "fontSize", parseOptionalFontSize(localEditorFontSize(), "Editor font size"));
      if (localWordWrap()) editor.wordWrap = true;
      else if ("wordWrap" in editor) editor.wordWrap = false;
      setOrDelete(editor, "codeActionsOnSave", localSaveActions().length ? localSaveActions() : undefined);
      if (localFormatOnSave()) editor.formatOnSave = true;
      else if ("formatOnSave" in editor) editor.formatOnSave = false;
      if (localAutoSave()) editor.autoSave = true;
      else if ("autoSave" in editor) editor.autoSave = false;
      if (localTrimTrailing()) editor.trimTrailingWhitespace = true;
      else if ("trimTrailingWhitespace" in editor) editor.trimTrailingWhitespace = false;
      if (localFinalNewline()) editor.insertFinalNewline = true;
      else if ("insertFinalNewline" in editor) editor.insertFinalNewline = false;
      setOrDelete(editor, "inlayHints", localInlayHints() ? undefined : false);
      if (localShowWhitespaces()) editor.showWhitespaces = true;
      else if ("showWhitespaces" in editor) editor.showWhitespaces = false;
      if (localIndentGuides()) delete editor.indentGuides;
      else editor.indentGuides = false;
      writeRulers(editor, localRulers(), true);
      pruneEmptySection(doc, "editor");

      const terminal = ensureNestedObject(doc, "terminal");
      setOrDelete(terminal, "fontSize", parseOptionalFontSize(localTerminalFontSize(), "Terminal font size"));
      pruneEmptySection(doc, "terminal");

      const explorer = ensureNestedObject(doc, "explorer");
      const patterns = parsePatterns(localHiddenPatterns());
      setOrDelete(explorer, "hiddenPatterns", localHiddenPatterns().trim() ? patterns : undefined);
      pruneEmptySection(doc, "explorer");
      writeAssociations(doc, localAssociations());

      const look = ensureNestedObject(doc, "appearance");
      setOrDelete(look, "animation", localAnimation() === "snappy" ? undefined : localAnimation());
      setOrDelete(look, "panes", localPanes() === "comfortable" ? undefined : localPanes());
      pruneEmptySection(doc, "appearance");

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
    const auto = workspaceAutoSave();
    setOrDelete(editor, "autoSave", auto === "inherit" ? undefined : auto === "on");
    const trim = workspaceTrimTrailing();
    setOrDelete(editor, "trimTrailingWhitespace", trim === "inherit" ? undefined : trim === "on");
    const newline = workspaceFinalNewline();
    setOrDelete(editor, "insertFinalNewline", newline === "inherit" ? undefined : newline === "on");
    const spaces = workspaceShowWhitespaces();
    setOrDelete(editor, "showWhitespaces", spaces === "inherit" ? undefined : spaces === "on");
    const guides = workspaceIndentGuides();
    setOrDelete(editor, "indentGuides", guides === "inherit" ? undefined : guides === "on");
    writeRulers(editor, workspaceRulers(), false);
    pruneEmptySection(doc, "editor");

    const terminal = ensureNestedObject(doc, "terminal");
    setOrDelete(terminal, "fontSize", parseOptionalFontSize(workspaceTerminalFontSize(), "Terminal font size"));
    pruneEmptySection(doc, "terminal");

    const explorer = ensureNestedObject(doc, "explorer");
    const patterns = parsePatterns(workspaceHiddenPatterns());
    setOrDelete(explorer, "hiddenPatterns", workspaceHiddenPatterns().trim() ? patterns : undefined);
    pruneEmptySection(doc, "explorer");
    writeAssociations(doc, workspaceAssociations());

    return formatJsonObject(doc);
  }

  function switchScope(next: SettingsScope) {
    if (next === scope()) return;
    localError.set("");
    status.set("");
    scope.set(next);
    category.set(SCOPE_CATEGORIES[next][0]!.id);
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
      localError.set("Click the keystroke box and press the keys first");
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
    <View testID="settings-view" style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <View style={{
        flexDirection: "row",
        flexWrap: "wrap",
        alignItems: "center",
        paddingHorizontal: space.comfy,
        paddingVertical: space.tight,
        minHeight: 40,
        gap: space.base,
      }}>
        <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 600, ...rtlLabel }}>{t("settings.title")}</Text>
        <Tabs orientation="horizontal" accessibilityLabel="Settings scope" style={{ flexDirection: "row", gap: space.snug, flexGrow: 1 }}>
          <Tab testID="settings-scope-local" selected={scope() === "local"} onPress={() => switchScope("local")}
            selectedStyle={{ backgroundColor: colors.selected }} style={button}>
            <Text style={{ color: scope() === "local" ? colors.foreground : colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{t("settings.local")}</Text>
          </Tab>
          <Tab testID="settings-scope-daemon" selected={scope() === "daemon"} onPress={() => switchScope("daemon")}
            selectedStyle={{ backgroundColor: colors.selected }} style={button}>
            <Text style={{ color: scope() === "daemon" ? colors.foreground : colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{t("settings.daemon")}</Text>
          </Tab>
          <If when={props.hasWorkspace}>
            <Tab testID="settings-scope-workspace" selected={scope() === "workspace"} onPress={() => switchScope("workspace")}
              selectedStyle={{ backgroundColor: colors.selected }} style={button}>
              <Text style={{ color: scope() === "workspace" ? colors.foreground : colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{t("settings.workspace")}</Text>
            </Tab>
          </If>
        </Tabs>
        <If when={scope() === "daemon"}>
          <IconButton testID="settings-daemon-reload" icon="refresh-cw" label="Reload from disk" disabled={busy()} size={layout.controlSm} iconSize={layout.iconSm} onPress={reloadDaemon} />
        </If>
        <If when={status()}>
          <Text testID="settings-status" style={{ color: colors.success, fontSize: fontSize.sm }}>{status()}</Text>
        </If>
        <IconButton testID="settings-toggle-raw" icon="braces" label={rawMode() ? t("settings.showForm") : t("settings.editJson")} tooltip={rawMode() ? t("settings.showForm") : t("settings.editPath", { path: pathLabel() })}
          selected={rawMode()} disabled={busy()} size={layout.controlSm} iconSize={layout.iconSm} onPress={toggleRaw} />
        <Button testID="settings-save" disabled={busy()} onPress={save} style={{ ...button, backgroundColor: colors.selected }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>Save</Text>
        </Button>
      </View>


      <If when={localError()}>
        <View style={{ paddingHorizontal: space.section, paddingVertical: space.base, backgroundColor: colors.destructiveBg }}>
          <Text testID="settings-error" style={{ color: colors.destructive, fontSize: fontSize.sm }}>{localError()}</Text>
        </View>
      </If>

      <If when={rawMode()} else={
        <View style={{ flex: 1, minHeight: 0, flexDirection: "row" }} onLayout={({ bounds }) => narrow.set(bounds.size.width < 640)}>
          <View
            testID="settings-categories"
            style={{
              width: narrow() ? 48 : 196,
              backgroundColor: colors.surface,
              borderRightWidth: 1,
              borderColor: colors.border,
              padding: space.base,
              gap: space.tight,
            }}
          >
            <If when={!narrow()}>
              <Text style={{ ...sectionHeaderStyle, paddingHorizontal: space.base, paddingVertical: space.snug }}>
                {t("settings.section.categories")}
              </Text>
            </If>
            <Each of={SCOPE_CATEGORIES[scope()]} key={(item) => `${scope()}:${item.id}`}>
              {(item) => {
                const active = () => category() === item().id;
                return (
                  <Button
                    testID={"settings-category-" + item().id}
                    accessibilityLabel={item().label}
                    selected={active()}
                    onPress={() => category.set(item().id)}
                    hoverStyle={{ backgroundColor: colors.accent }}
                    selectedStyle={{ backgroundColor: colors.selected }}
                    style={{
                      flexDirection: "row",
                      alignItems: "center",
                      gap: space.base,
                      height: 30,
                      paddingHorizontal: space.base,
                      borderRadius: radius.base,
                      backgroundColor: active() ? colors.selected : "transparent",
                    }}
                  >
                    <Icon name={item().icon} size={layout.iconSm} color={active() ? colors.foreground : colors.muted} />
                    <If when={!narrow()}>
                      <Text class="truncate" style={{ color: active() ? colors.foreground : colors.muted, fontSize: fontSize.sm, fontWeight: active() ? 500 : 400, ...rtlLabel }}>
                        {item().label}
                      </Text>
                    </If>
                  </Button>
                );
              }}
            </Each>
          </View>
          <Scroll testID="settings-form" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ padding: narrow() ? space.section : space.page, gap: space.group, maxWidth: 780, width: "100%" }}>
              <If when={scope() === "local" && category() === "editor"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.editor")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.editorFontSize")} description="Font size in points (8–72, default 13).">
                      <Input testID="settings-local-editor-font-size" value={localEditorFontSize()} placeholder="13"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => localEditorFontSize.set(value)} style={{ ...inputStyle, width: 140 }} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.wordWrap")} description="Wrap long lines at the editor viewport edge.">
                      <SettingSwitch
                        testID="settings-local-word-wrap"
                        label={t("settings.label.wordWrap")}
                        checked={localWordWrap()}
                        onChange={(checked) => localWordWrap.set(checked)}
                      />
                    </SettingRow>
                    <SettingRow label={t("settings.label.formatOnSave")} description={t("settings.description.formatOnSave")}>
                      <SettingSwitch
                        testID="settings-local-format-on-save"
                        label={t("settings.label.formatOnSave")}
                        checked={localFormatOnSave()}
                        onChange={(checked) => localFormatOnSave.set(checked)}
                      />
                    </SettingRow>
                    <Each of={[["source.organizeImports", "organizeOnSave"], ["source.fixAll", "fixOnSave"]] as const} key={([kind]) => kind}>
                      {(row) => {
                        const [kind, name] = row();
                        return (
                          <SettingRow label={t(`settings.label.${name}`)} description={t(`settings.description.${name}`)}>
                            <SettingSwitch testID={"settings-local-" + kind} label={t(`settings.label.${name}`)} checked={localSaveActions().includes(kind)}
                              onChange={(checked) => localSaveActions.set([...localSaveActions().filter((item) => item !== kind), ...(checked ? [kind] : [])])} />
                          </SettingRow>
                        );
                      }}
                    </Each>
                    <SettingRow label={t("settings.label.autoSave")} description="Save a changed file one second after the last edit.">
                      <SettingSwitch
                        testID="settings-local-auto-save"
                        label={t("settings.label.autoSave")}
                        checked={localAutoSave()}
                        onChange={(checked) => localAutoSave.set(checked)}
                      />
                    </SettingRow>
                    <SettingRow label={t("settings.label.trimTrailing")} description="Remove spaces and tabs at the end of each line on save.">
                      <SettingSwitch
                        testID="settings-local-trim-trailing"
                        label={t("settings.label.trimTrailing")}
                        checked={localTrimTrailing()}
                        onChange={(checked) => localTrimTrailing.set(checked)}
                      />
                    </SettingRow>
                    <SettingRow label={t("settings.label.inlayHints")} description={t("settings.description.inlayHints")}>
                      <SettingSwitch testID="settings-local-inlay-hints" label={t("settings.label.inlayHints")} checked={localInlayHints()} onChange={(checked) => localInlayHints.set(checked)} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.showWhitespace")} description="Show spaces and tabs in the editor.">
                      <SettingSwitch
                        testID="settings-local-whitespace"
                        label={t("settings.label.showWhitespace")}
                        checked={localShowWhitespaces()}
                        onChange={(checked) => localShowWhitespaces.set(checked)}
                      />
                    </SettingRow>
                    <SettingRow label={t("settings.label.indentGuides")} description="Show vertical guides for indentation.">
                      <SettingSwitch
                        testID="settings-local-indent-guides"
                        label={t("settings.label.indentGuides")}
                        checked={localIndentGuides()}
                        onChange={(checked) => localIndentGuides.set(checked)}
                      />
                    </SettingRow>
                    <SettingRow label={t("settings.label.rulers")} description="Comma-separated columns, such as 80, 120.">
                      <Input testID="settings-local-rulers" value={localRulers()} placeholder="80, 120"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => localRulers.set(value)} style={{ ...inputStyle, width: 160 }} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.associations")} description="Comma-separated pattern=language, such as *.foo=rust. Saved as files.associations.">
                      <Input testID="settings-local-associations" value={localAssociations()} placeholder="*.foo=rust"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => localAssociations.set(value)} style={{ ...inputStyle, width: 280 }} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.finalNewline")} description="Add a newline at the end of the file on save when it is missing.">
                      <SettingSwitch
                        testID="settings-local-final-newline"
                        label={t("settings.label.finalNewline")}
                        checked={localFinalNewline()}
                        onChange={(checked) => localFinalNewline.set(checked)}
                      />
                    </SettingRow>
                  </View>
                </View>
              </If>

              <If when={scope() === "local" && category() === "terminal"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.terminal")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.terminalFontSize")} description="Font size in points (8–72, inherits editor when blank).">
                      <Input testID="settings-local-terminal-font-size" value={localTerminalFontSize()} placeholder="Inherit editor"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => localTerminalFontSize.set(value)} style={{ ...inputStyle, width: 160 }} />
                    </SettingRow>
                  </View>
                </View>
              </If>

              <If when={scope() === "local" && category() === "explorer"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.explorer")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.hiddenGlobs")} description="Comma-separated file or directory patterns to hide (default .git).">
                      <Input testID="settings-local-hidden-patterns" value={localHiddenPatterns()} placeholder=".git"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => localHiddenPatterns.set(value)} style={{ ...inputStyle, width: 220 }} />
                    </SettingRow>
                  </View>
                </View>
              </If>

              <If when={scope() === "local" && category() === "interface"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.interface")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first testID="settings-local-animation-row" label={t("settings.animation.label")} description={t("settings.animation.description")}>
                      <Segmented
                        testID="settings-local-animation"
                        label={t("settings.animation.label")}
                        value={localAnimation()}
                        options={[
                          { value: "snappy", label: t("settings.animation.snappy") },
                          { value: "natural", label: t("settings.animation.natural") },
                          { value: "off", label: t("settings.animation.off") },
                        ]}
                        onChange={(value) => localAnimation.set(value)}
                      />
                    </SettingRow>
                    <SettingRow testID="settings-local-panes-row" label={t("settings.panes.label")} description={t("settings.panes.description")}>
                      <Segmented
                        testID="settings-local-panes"
                        label={t("settings.panes.label")}
                        value={localPanes()}
                        options={[
                          { value: "comfortable", label: t("settings.panes.comfortable") },
                          { value: "compact", label: t("settings.panes.compact") },
                        ]}
                        onChange={(value) => localPanes.set(value)}
                      />
                    </SettingRow>
                  </View>
                </View>
              </If>

              <If when={scope() === "local" && category() === "modules"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.category.modules")}</Text>
                  <View style={cardStyle}>
                    <ModuleSwitches modules={props.modules} onChange={props.onModule} />
                  </View>
                </View>
              </If>

              <If when={scope() === "local" && category() === "keybindings"}>
                <View style={{ gap: space.group }}>
                  <View style={{ gap: space.cozy }}>
                    <Text style={sectionHeaderStyle}>{t("settings.section.keybinding")}</Text>
                    <View style={cardStyle}>
                      <SettingRow first label={t("settings.label.keystroke")} description="Click the box and press the keys. While it waits, Backspace clears it and Escape keeps it.">
                        <ShortcutInput testID="settings-kb-key" value={kbKey()}
                          placeholder={kbRecording() ? "Press the keys..." : "Click to record"}
                          accessibilityLabel={t("settings.label.keystroke")}
                          onFocus={() => kbRecording.set(true)}
                          onBlur={() => kbRecording.set(false)}
                          ref={(node) => { kbRecorder = node; }}
                          onChange={({ value }) => {
                            kbKey.set(recordedKeystroke(value));
                            localError.set("");
                            // One press is the shortcut. Recording on would keep
                            // every other shortcut off until something else took
                            // the focus, which a press on a button may not.
                            if (value) kbRecorder?.blur();
                          }}
                          class={recorderText(kbKey() ? colors.foreground : colors.subtle)}
                          style={{
                            width: 200,
                            paddingHorizontal: inputStyle.paddingHorizontal,
                            paddingVertical: inputStyle.paddingVertical,
                            backgroundColor: inputStyle.backgroundColor,
                            borderRadius: inputStyle.borderRadius,
                            borderWidth: inputStyle.borderWidth,
                            borderColor: kbRecording() ? colors.primary : colors.border,
                          }} />
                      </SettingRow>
                      <SettingRow label={t("settings.label.actionId")} description="Command identifier or choose a preset action below.">
                        <Input testID="settings-kb-action" value={kbAction()} placeholder="Action ID"
                          autoCorrect={false} autoCapitalize="none"
                          onChange={({ value }) => kbAction.set(value)} style={{ ...inputStyle, width: 200 }} />
                      </SettingRow>
                      <SettingRow label={t("settings.label.focusContext")} description="Where this binding applies: global, editor, or terminal.">
                        <View style={{ flexDirection: "row", gap: space.snug, alignItems: "center" }}>
                          <Each of={["global", "editor", "terminal"] as KeybindingContext[]} key={(ctx) => ctx}>
                            {(ctx) => (
                              <Button testID={"settings-kb-context-" + ctx()} selected={kbContext() === ctx()}
                                onPress={() => kbContext.set(ctx())}
                                style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                                <Text style={{ color: kbContext() === ctx() ? colors.foreground : colors.muted, fontSize: fontSize.label }}>{ctx()}</Text>
                              </Button>
                            )}
                          </Each>
                        </View>
                      </SettingRow>
                      <SettingRow label={t("settings.label.applyRule")} description="Bind or unbind the keystroke for the chosen focus context.">
                        <View style={{ flexDirection: "row", gap: space.cozy }}>
                          <Button testID="settings-add-keybinding" onPress={() => addBindingRule(false)}
                            style={{ ...button, backgroundColor: colors.selected }}>
                            <Text style={{ color: colors.foreground, fontSize: fontSize.sm, ...rtlLabel }}>{t("settings.label.addRule")}</Text>
                          </Button>
                          <Button testID="settings-unbind-keybinding" onPress={() => addBindingRule(true)} style={chip}>
                            <Text style={{ color: colors.muted, fontSize: fontSize.sm, ...rtlLabel }}>{t("settings.label.unbind")}</Text>
                          </Button>
                        </View>
                      </SettingRow>
                      <View style={{ paddingHorizontal: space.section, paddingVertical: space.comfy, gap: space.cozy, borderTopWidth: 1, borderColor: colors.border }}>
                        <Text style={{ color: colors.muted, fontSize: fontSize.label, ...rtlLabel }}>{t("settings.section.presets")}</Text>
                        <View style={{ flexDirection: "row", gap: space.snug, alignItems: "center", flexWrap: "wrap" }}>
                          <Each of={ACTION_META} key={(item) => item.id}>
                            {(item) => (
                              <Button testID={"settings-kb-pick-" + item().id} selected={kbAction() === item().id}
                                onPress={() => kbAction.set(item().id)}
                                style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                                <Text style={{ color: kbAction() === item().id ? colors.foreground : colors.muted, fontSize: fontSize.label, ...rtlLabel }}>{keybindingLabel(item().id)}</Text>
                              </Button>
                            )}
                          </Each>
                        </View>
                      </View>
                    </View>
                  </View>

                  <If when={userBindings().length > 0}>
                    <View style={{ gap: space.cozy }}>
                      <Text style={sectionHeaderStyle}>{t("settings.section.overrides")}</Text>
                      <View style={cardStyle}>
                        <Each of={userBindings()} key={(_, index) => index}>
                          {(rule, index) => (
                            <View
                              testID={"settings-kb-user-" + index()}
                              style={{
                                flexDirection: "row",
                                alignItems: "center",
                                gap: space.base,
                                paddingHorizontal: space.section,
                                paddingVertical: space.base,
                                borderTopWidth: index() === 0 ? 0 : 1,
                                borderColor: colors.border,
                              }}
                            >
                              <Text style={{ color: colors.primary, fontSize: fontSize.sm, fontFamily: font.mono, width: 120 }}>{keystrokeLabel(rule().key)}</Text>
                              <Text style={{ color: colors.muted, fontSize: fontSize.sm, width: 70 }}>{rule().context ?? "global"}</Text>
                              <Text style={{ color: colors.foreground, fontSize: fontSize.sm, flex: 1, ...rtlLabel }}>
                                {keybindingLabel(rule().action)}
                              </Text>
                              <Button testID={"settings-kb-remove-" + index()} onPress={() => removeBinding(index())} style={chip}>
                                <Text style={{ color: colors.destructive, fontSize: fontSize.label, ...rtlLabel }}>{t("dialog.remove")}</Text>
                              </Button>
                            </View>
                          )}
                        </Each>
                      </View>
                    </View>
                  </If>

                  <View style={{ gap: space.cozy }}>
                    <Text style={sectionHeaderStyle}>{t("settings.section.defaults")}</Text>
                    <View style={cardStyle}>
                      <Each of={[...DEFAULT_KEYBINDINGS]} key={(rule) => `${rule.context ?? "global"}:${rule.key}`}>
                        {(rule, index) => (
                          <View
                            style={{
                              flexDirection: "row",
                              alignItems: "center",
                              gap: space.base,
                              paddingHorizontal: space.section,
                              paddingVertical: space.base,
                              borderTopWidth: index() === 0 ? 0 : 1,
                              borderColor: colors.border,
                            }}
                          >
                            <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontFamily: font.mono, width: 120 }}>{keystrokeLabel(rule().key)}</Text>
                            <Text style={{ color: colors.muted, fontSize: fontSize.sm, width: 70 }}>{rule().context ?? "global"}</Text>
                            <Text style={{ color: colors.muted, fontSize: fontSize.sm, flex: 1, ...rtlLabel }}>
                              {keybindingLabel(rule().action)}
                            </Text>
                            <Button testID={"settings-kb-default-unbind-" + index()} onPress={() => unbindDefault(rule())} style={chip}>
                              <Text style={{ color: colors.muted, fontSize: fontSize.label, ...rtlLabel }}>{t("settings.label.unbind")}</Text>
                            </Button>
                          </View>
                        )}
                      </Each>
                    </View>
                  </View>
                </View>
              </If>

              <If when={scope() === "daemon" && category() === "terminal"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.shell")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.shellPath")} description="Executable used for new PTY sessions (blank uses $SHELL or /bin/sh).">
                      <Input testID="settings-daemon-shell" value={daemonShell()} placeholder="/bin/bash"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => daemonShell.set(value)} style={{ ...inputStyle, width: 220 }} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.shellArgs")} description="Space-separated flags or a JSON array passed to the shell.">
                      <Input testID="settings-daemon-args" value={daemonArgs()} placeholder="-l"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => daemonArgs.set(value)} style={{ ...inputStyle, width: 220 }} />
                    </SettingRow>
                  </View>
                </View>
              </If>

              <If when={scope() === "daemon" && category() === "agents"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.agents")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.agentDefinitions")} description="JSON list of name, command, optional args, and backend. Blank uses built-in Codex, Claude Code, Cursor, Gemini, and GitHub Copilot.">
                      <Input testID="settings-daemon-agents" value={daemonAgents()} placeholder={'[{"name":"Codex","command":"codex"}]'}
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => daemonAgents.set(value)} style={{ ...inputStyle, width: 260 }} />
                    </SettingRow>
                  </View>
                  <View style={cardStyle}>
                    <SettingRow first testID="settings-agent-setup" label="Teach agents to use outpost"
                      description="Adds a skill and a session hook for Claude Code, Codex, OpenCode and Pi on this daemon's host, so an agent in an outpost terminal knows the outpost command. Turning it off removes only outpost's files and hooks.">
                      <SettingSwitch
                        testID="settings-agent-setup-switch"
                        label="Teach agents to use outpost"
                        checked={setupOn(agentSetup())}
                        onChange={(checked) => { if (!agentSetupBusy()) void runAgentSetup(checked ? "install" : "remove"); }}
                      />
                    </SettingRow>
                    <View style={{ paddingHorizontal: space.section, paddingBottom: space.comfy, gap: space.tight }}>
                      <Each of={agentSetup()?.agents ?? []} key={(agent) => agent.name}>
                        {(agent) => (
                          <Text testID={"settings-agent-setup-" + agent().name.split(/[^A-Za-z]+/)[0].toLowerCase()}
                            style={{ color: colors.muted, fontSize: fontSize.sm }}>{agentSetupLine(agent())}</Text>
                        )}
                      </Each>
                      <If when={agentSetupMessage() !== ""}>
                        <Text testID="settings-agent-setup-message" style={{ color: colors.foreground, fontSize: fontSize.sm }}>{agentSetupMessage()}</Text>
                      </If>
                    </View>
                  </View>
                </View>
              </If>

              <If when={scope() === "daemon" && category() === "lsp"}>
                <View style={{ gap: space.group }}>
                  <View style={{ gap: space.cozy }}>
                    <Text style={sectionHeaderStyle}>{t("settings.section.lsp")}</Text>
                    <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
                      Saving or reloading restarts changed or disabled language servers immediately without restarting outpostd.
                    </Text>
                  </View>
                  <Each of={lspEntries()} key={(entry) => entry.name}>
                    {(entry) => (
                      <View style={{ gap: space.cozy }}>
                        <Text style={sectionHeaderStyle}>{entry().label}</Text>
                        <View style={cardStyle}>
                          <SettingRow first label={t("settings.label.enableServer")} description={`Run ${entry().label} diagnostics, hover, and formatting.`}>
                            <SettingSwitch
                              testID={"settings-lsp-" + entry().name + "-enabled"}
                              label={"Enable " + entry().label}
                              checked={entry().enabled}
                              onChange={(checked) => updateLsp(entry().name, { enabled: checked })}
                            />
                          </SettingRow>
                          <SettingRow label={t("settings.label.executable")} description="Server command name or absolute executable path.">
                            <Input testID={"settings-lsp-" + entry().name + "-command"} value={entry().command}
                              placeholder="Executable or path" autoCorrect={false} autoCapitalize="none"
                              onChange={({ value }) => updateLsp(entry().name, { command: value })} style={{ ...inputStyle, width: 220 }} />
                          </SettingRow>
                          <SettingRow label={t("settings.label.arguments")} description="Optional command-line arguments for the language server.">
                            <Input testID={"settings-lsp-" + entry().name + "-args"} value={entry().argsText}
                              placeholder="Arguments" autoCorrect={false} autoCapitalize="none"
                              onChange={({ value }) => updateLsp(entry().name, { argsText: value })} style={{ ...inputStyle, width: 220 }} />
                          </SettingRow>
                        </View>
                      </View>
                    )}
                  </Each>
                  <If when={customServers().length > 0}>
                    <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
                      Additional configured servers preserved: {customServers().map((server) => server.name).join(", ")}
                    </Text>
                  </If>
                </View>
              </If>

              <If when={scope() === "workspace" && category() === "editor"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.workspaceEditor")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.wordWrap")} description="Override the Local word wrap setting for this workspace.">
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-word-wrap-" + mode()} selected={workspaceWordWrap() === mode()}
                              onPress={() => workspaceWordWrap.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceWordWrap() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.formatOnSave")} description={t("settings.description.workspaceFormatOnSave")}>
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-format-on-save-" + mode()} selected={workspaceFormatOnSave() === mode()}
                              onPress={() => workspaceFormatOnSave.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceFormatOnSave() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.autoSave")} description="Override the Local auto-save setting for this workspace.">
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => "auto-" + mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-auto-save-" + mode()} selected={workspaceAutoSave() === mode()}
                              onPress={() => workspaceAutoSave.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceAutoSave() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.trimTrailing")} description="Override the Local trim setting for this workspace.">
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => "trim-" + mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-trim-trailing-" + mode()} selected={workspaceTrimTrailing() === mode()}
                              onPress={() => workspaceTrimTrailing.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceTrimTrailing() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.finalNewline")} description="Override the Local final-newline setting for this workspace.">
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => "newline-" + mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-final-newline-" + mode()} selected={workspaceFinalNewline() === mode()}
                              onPress={() => workspaceFinalNewline.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceFinalNewline() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.showWhitespace")} description="Override the Local whitespace setting for this workspace.">
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => "space-" + mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-whitespace-" + mode()} selected={workspaceShowWhitespaces() === mode()}
                              onPress={() => workspaceShowWhitespaces.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceShowWhitespaces() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.indentGuides")} description="Override the Local indent-guide setting for this workspace.">
                      <View style={{ flexDirection: "row", gap: space.snug }}>
                        <Each of={["inherit", "on", "off"] as Array<"inherit" | "on" | "off">} key={(mode) => "guide-" + mode}>
                          {(mode) => (
                            <Button testID={"settings-workspace-indent-guides-" + mode()} selected={workspaceIndentGuides() === mode()}
                              onPress={() => workspaceIndentGuides.set(mode())}
                              style={chip} selectedStyle={{ backgroundColor: colors.selected }}>
                              <Text style={{ color: workspaceIndentGuides() === mode() ? colors.foreground : colors.muted, fontSize: fontSize.sm }}>
                                {mode() === "inherit" ? "Inherit" : mode() === "on" ? "On" : "Off"}
                              </Text>
                            </Button>
                          )}
                        </Each>
                      </View>
                    </SettingRow>
                    <SettingRow label={t("settings.label.rulers")} description="Blank inherits. Use none for no rulers. Or list columns, such as 80, 120.">
                      <Input testID="settings-workspace-rulers" value={workspaceRulers()} placeholder="Inherit from Local"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => workspaceRulers.set(value)} style={{ ...inputStyle, width: 180 }} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.associations")} description="Blank inherits Local. Otherwise pattern=language, such as *.foo=python.">
                      <Input testID="settings-workspace-associations" value={workspaceAssociations()} placeholder="Inherit from Local"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => workspaceAssociations.set(value)} style={{ ...inputStyle, width: 280 }} />
                    </SettingRow>
                    <SettingRow label={t("settings.label.editorFontSize")} description="Override size in points (8–72, blank inherits Local).">
                      <Input testID="settings-workspace-editor-font-size" value={workspaceEditorFontSize()} placeholder="Inherit from Local"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => workspaceEditorFontSize.set(value)} style={{ ...inputStyle, width: 160 }} />
                    </SettingRow>
                  </View>
                </View>
              </If>

              <If when={scope() === "workspace" && category() === "terminal"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.workspaceTerminal")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.terminalFontSize")} description="Override size in points (8–72, blank inherits Local).">
                      <Input testID="settings-workspace-terminal-font-size" value={workspaceTerminalFontSize()} placeholder="Inherit from Local"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => workspaceTerminalFontSize.set(value)} style={{ ...inputStyle, width: 160 }} />
                    </SettingRow>
                  </View>
                  <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
                    Stored in .outpost/settings.json. Terminal shell and language server executables are configured in Daemon settings.
                  </Text>
                </View>
              </If>

              <If when={category() === "packages"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.packages")}</Text>
                  <Text testID="packages-trust-note" style={{ color: colors.muted, fontSize: fontSize.sm }}>
                    A package adds block kinds. Its blocks run only in trusted workspaces, and workspace packages show once the workspace is trusted.
                  </Text>
                  <View style={{ flexDirection: "row" }}>
                    <Button
                      testID="reload-packages"
                      disabled={props.packagesBusy() || !props.hasWorkspace}
                      onPress={() => props.onReloadPackages()}
                      style={{ ...button, backgroundColor: colors.selected }}
                    >
                      <Text style={{ color: colors.foreground, fontSize: fontSize.sm }}>Reload packages</Text>
                    </Button>
                  </View>
                  <If when={!props.hasWorkspace}>
                    <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>Open a workspace to manage packages.</Text>
                  </If>
                  <If when={props.hasWorkspace && props.onPackagesChanged}>
                    <PackageInstallCard host={props.daemonHost ?? "this computer"} disabled={props.packagesBusy()}
                      onInstalled={(entries) => props.onPackagesChanged?.(entries)} />
                  </If>
                  <If when={props.hasWorkspace && props.packages().length === 0}>
                    <Text testID="packages-empty" style={{ color: colors.muted, fontSize: fontSize.sm }}>No packages</Text>
                  </If>
                  <If when={props.packages().length > 0}>
                    <View style={cardStyle}>
                      <Each of={props.packages()} key={(item) => `${item.source}:${item.id}`}>
                        {(item, index) => {
                          const problems = () => compileHighlighters(
                            [{ ...item(), enabled: true, error: undefined }],
                            flattenColorTokens(colors),
                          ).filter((highlighter) => highlighter.error);
                          const unmet = () => unmetRequirements(item());
                          return (
                            <View
                              testID={"package-row-" + item().source + "-" + item().id}
                              style={{
                                opacity: unmet().length ? 0.6 : 1,
                                flexDirection: "row",
                                alignItems: "center",
                                justifyContent: "space-between",
                                gap: space.wide,
                                paddingHorizontal: space.section,
                                paddingVertical: space.comfy,
                                borderTopWidth: index() === 0 ? 0 : 1,
                                borderColor: colors.border,
                              }}
                            >
                              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                <Text style={{ color: colors.foreground, fontSize: fontSize.base, fontWeight: 500 }}>{item().name}</Text>
                                <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>
                                  {`${item().id} · ${item().version} · ${item().source}`}
                                </Text>
                                <If when={item().description}>
                                  <Text style={{ color: colors.subtle, fontSize: fontSize.sm }}>{item().description}</Text>
                                </If>
                                <If when={unmet().length > 0}>
                                  <Text testID={"package-needs-" + item().id} style={{ color: colors.warning, fontSize: fontSize.sm }}>
                                    {`Needs ${describeRequirements(unmet())}, so it can't run here.`}
                                  </Text>
                                </If>
                                <If when={item().error}>
                                  <Text testID={"package-error-" + item().id} style={{ color: colors.destructive, fontSize: fontSize.sm }}>{item().error}</Text>
                                </If>
                                <Each of={problems()} key={(problem) => problem.id}>
                                  {(problem) => (
                                    <Text style={{ color: colors.destructive, fontSize: fontSize.sm }}>
                                      {`${problem().id}: ${problem().error}`}
                                    </Text>
                                  )}
                                </Each>
                                <If when={props.onPackagesChanged}>
                                  <PackageRowTools entry={item()} disabled={props.packagesBusy()}
                                    onChanged={(entries) => props.onPackagesChanged?.(entries)} />
                                </If>
                              </View>
                              <SettingSwitch
                                testID={"package-enabled-" + item().source + "-" + item().id}
                                label={"Enable " + item().name}
                                checked={item().enabled}
                                onChange={(checked) => {
                                  if (!props.packagesBusy()) props.onSetPackageEnabled(item().id, checked);
                                }}
                              />
                            </View>
                          );
                        }}
                      </Each>
                    </View>
                  </If>
                </View>
              </If>

              <If when={scope() === "workspace" && category() === "explorer"}>
                <View style={{ gap: space.cozy }}>
                  <Text style={sectionHeaderStyle}>{t("settings.section.workspaceExplorer")}</Text>
                  <View style={cardStyle}>
                    <SettingRow first label={t("settings.label.hiddenGlobs")} description="Comma-separated pattern override (blank inherits Local).">
                      <Input testID="settings-workspace-hidden-patterns" value={workspaceHiddenPatterns()} placeholder="Inherit from Local"
                        autoCorrect={false} autoCapitalize="none"
                        onChange={({ value }) => workspaceHiddenPatterns.set(value)} style={{ ...inputStyle, width: 220 }} />
                    </SettingRow>
                  </View>
                </View>
              </If>
            </View>
          </Scroll>
        </View>
      }>
        <View style={{ flex: 1, minHeight: 0, padding: space.comfy }}>
          <Editor testID="settings-raw-json" value={rawText()} language="settings.json"
            onChange={({ value }) => rawText.set(value)} style={{ flex: 1, minHeight: 0 }} />
        </View>
      </If>
    </View>
  );
}
