import { signal } from "nsh";
import type { MenuItem } from "nsh/desktop";
import { useHost } from "../host";
import type { FileEditorState } from "../FileEditor";
import { t } from "../i18n";
import {
  newCommandId,
  parseWorkspaceCommands,
  runFileInput,
  withCommand,
  workspaceCommandInput,
  type WorkspaceCommand,
} from "./commands";

export const COMMANDS_FILE = ".outpost/commands.json";

/** What the form holds: a command to change, or the start of a new one. */
export type RunDraft = Omit<WorkspaceCommand, "id"> & { id: string | null };

/** The workspace's run configurations, and running them and the file in front. */
export function createRuns(host: {
  editor: FileEditorState;
  trusted: () => boolean;
  /** Runs a line in a new terminal and shows it. */
  runLine: (line: string) => Promise<void>;
}) {
  const workspaceHost = useHost();
  const { editor } = host;
  const list = signal<WorkspaceCommand[]>([]);
  const form = signal<RunDraft | null>(null);

  function requireTrust() {
    if (!host.trusted()) throw new Error(t("run.trustFirst"));
  }

  async function read(): Promise<string> {
    try {
      return await workspaceHost.read(COMMANDS_FILE);
    } catch {
      return "";
    }
  }

  async function run(command: WorkspaceCommand) {
    requireTrust();
    await host.runLine(workspaceCommandInput(command));
  }

  /** The line that runs `path`, or null when it is no script. */
  function lineFor(path: string | null | undefined): string | null {
    const file = path ? editor.files().find((entry) => entry.path === path) : null;
    if (!file || file.path.startsWith("untitled:")) return null;
    return runFileInput(file.path, file.value.slice(0, 200));
  }

  /** Saves a script and runs it. */
  async function runFile(path = editor.selected()) {
    const line = lineFor(path);
    if (!path || !line) throw new Error(t("run.notAScript"));
    requireTrust();
    if (editor.files().find((entry) => entry.path === path)?.dirty) await editor.save(path);
    await host.runLine(line);
  }

  /** Opens the form: on a command, or on a new one that runs the file in front. */
  function edit(command?: WorkspaceCommand) {
    const line = lineFor(editor.selected());
    const name = editor.selected()?.split("/").pop();
    form.set(command ?? { id: null, title: line && name ? name : "", command: line?.trimEnd() ?? "" });
  }

  async function save(draft: RunDraft) {
    const text = await read();
    const command = { ...draft, id: draft.id ?? newCommandId(draft.title, parseWorkspaceCommands(text)) };
    const next = withCommand(text, command);
    const buffer = JSON.parse(await workspaceHost.bufferOpen(COMMANDS_FILE));
    if (buffer.dirty) throw new Error(t("run.unsaved", { file: COMMANDS_FILE }));
    const edited = JSON.parse(await workspaceHost.bufferEdit(COMMANDS_FILE, buffer.revision, next));
    await workspaceHost.bufferSave(COMMANDS_FILE, edited.revision);
    list.set(parseWorkspaceCommands(next));
    form.set(null);
    if (editor.files().some((file) => file.path === COMMANDS_FILE)) await editor.syncExternal([COMMANDS_FILE]);
  }

  /** The "Run" entry of the terminal menu: run, change or add a configuration. */
  function menu(onError: (error: unknown) => void, open: () => void): MenuItem {
    const commands = list();
    const none = !host.trusted();
    return {
      label: t("run.menu"),
      submenu: [
        ...commands.map((command) => ({ label: command.title, disabled: none, onSelect: () => { void run(command).catch(onError); } })),
        ...(commands.length ? [
          { type: "separator" as const },
          { label: t("run.changeMenu"), submenu: commands.map((command) => ({ label: command.title, onSelect: () => edit(command) })) },
        ] : []),
        { label: t("run.new"), onSelect: () => edit() },
        ...(commands.length ? [{ label: t("run.openFile"), onSelect: open }] : []),
      ],
    };
  }

  return {
    list,
    menu,
    form,
    read: async () => parseWorkspaceCommands(await read()),
    run,
    runFile,
    canRun: (path: string) => lineFor(path) !== null,
    edit,
    save,
  };
}
