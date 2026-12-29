// Dev containers from the window: looking for a configuration in the folder,
// building and opening its container, and going back to the folder.
import { effect, signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import {
  DEVCONTAINER_LOG_TITLE, containerIdFromHost, containerWorkspaceTarget, devcontainerCommandSpecs, devcontainerLifecycle, devcontainerLogDocument,
  devcontainerLogOffset, devcontainerOpensContainer, devcontainerOperationRoot, devcontainerWorkspaceKind, emptyDevcontainerLog, localWorkspaceTarget,
  mergeDevcontainerLog, parseDevcontainerDetection, parseDevcontainerJob, parseDevcontainerPoll, readDevcontainerLink, writeDevcontainerLink,
  type DevcontainerCommandAction, type DevcontainerLifecycle, type DevcontainerLog,
} from "../devcontainer";
import type { Command } from "../CommandPalette";
import type { FileEditorState } from "../FileEditor";
import type { IconName } from "../Icon";
import { t } from "../i18n";
import { normalizeTargetString, workspaceTargetString } from "../session";
import { VIRTUAL_BUFFER_PREFIX } from "../clientCommands";

export function createDevcontainers(host: {
  editor: FileEditorState;
  workspace: () => { root: string; host: string | null } | null;
  /** Grows each time a workspace opens. */
  workspaceGeneration: () => number;
  connectionState: () => string;
  switchWorkspace: (item: { name: string; target: string }) => Promise<unknown>;
  /** The window's error line. */
  error: { (): string; set: (message: string) => void };
  reportError: (failure: unknown) => void;
  /** The window's saved state, and how to change it on disk. */
  state: () => string;
  changeState: (change: (state: string) => string) => Promise<void>;
  leaveDashboard: () => void;
  disposed: () => boolean;
}) {
  const detection = signal<{ found: boolean; name: string; configPath: string } | null>(null);
  const link = signal<{ hostRoot: string; name: string } | null>(null);
  const failed = signal<{ action: DevcontainerLifecycle; root: string; reopen: boolean; message: string } | null>(null);
  let log: DevcontainerLog = emptyDevcontainerLog();
  let epochs = 0;
  let running = false;
  const ICONS: Record<DevcontainerCommandAction, IconName> = {
    reopen: "server",
    rebuild: "refresh-cw",
    stop: "x",
    local: "laptop",
    log: "file-text",
  };

  function refreshLink(name: string | null) {
    const id = containerIdFromHost(name);
    link.set(id ? readDevcontainerLink(host.state(), id) : null);
  }

  function wait(ms: number) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function reveal(focus: boolean) {
    const path = `${VIRTUAL_BUFFER_PREFIX}${DEVCONTAINER_LOG_TITLE}`;
    const open = host.editor.files().some((file) => file.path === path);
    if (!focus && !open) return;
    if (focus) host.leaveDashboard();
    host.editor.showVirtual(DEVCONTAINER_LOG_TITLE, devcontainerLogDocument(log), focus);
  }

  function fail(action: DevcontainerLifecycle, root: string, reopen: boolean, message: string) {
    log = { ...log, error: message, done: true };
    failed.set({ action, root, reopen, message });
    host.error.set(message);
    reveal(false);
  }

  function showLog() {
    reveal(true);
  }

  async function remember(containerId: string, hostRoot: string, name: string) {
    await host.changeState((state) => writeDevcontainerLink(state, containerId, hostRoot, name));
    link.set({ hostRoot, name });
  }

  async function runJob(action: DevcontainerLifecycle, root: string, reopen: boolean) {
    if (running) {
      host.error.set(t("error.devcontainerBusy"));
      return;
    }
    if (typeof WorkspaceHost.devcontainerStart !== "function" || typeof WorkspaceHost.devcontainerPoll !== "function") {
      fail(action, root, reopen, "Dev container support is unavailable");
      return;
    }
    running = true;
    const epoch = ++epochs;
    failed.set(null);
    host.error.set("");
    log = emptyDevcontainerLog();
    reveal(true);
    try {
      const started = parseDevcontainerJob(await WorkspaceHost.devcontainerStart(root, action));
      while (!host.disposed() && epoch === epochs) {
        const poll = parseDevcontainerPoll(await WorkspaceHost.devcontainerPoll(started.jobId, devcontainerLogOffset(log)));
        log = mergeDevcontainerLog(log, poll);
        if (poll.lines.length || poll.done) reveal(false);
        if (!log.done) {
          await wait(200);
          continue;
        }
        if (log.error) {
          fail(action, root, reopen, log.error);
          return;
        }
        if (!reopen) return;
        const target = containerWorkspaceTarget(log.containerId, log.workspaceFolder);
        const name = detection()?.name || link()?.name || root.split("/").filter(Boolean).pop() || "Dev Container";
        await remember(log.containerId, root, name);
        const before = host.workspace() ? workspaceTargetString(host.workspace()!.root, host.workspace()!.host) : "";
        await host.switchWorkspace({ name, target });
        if (host.disposed() || epoch !== epochs) return;
        const after = host.workspace() ? workspaceTargetString(host.workspace()!.root, host.workspace()!.host) : "";
        if (host.error() || normalizeTargetString(after) === normalizeTargetString(before)) {
          fail(action, root, true, host.error() || "Could not open the dev container workspace");
        }
        return;
      }
    } catch (failure) {
      if (host.disposed() || epoch !== epochs) return;
      const message = failure instanceof Error ? failure.message : String(failure);
      fail(action, root, reopen, message);
    } finally {
      if (epoch === epochs) running = false;
    }
  }

  function retry() {
    const failure = failed();
    if (!failure || running) return;
    void runJob(failure.action, failure.root, failure.reopen);
  }

  async function runCommand(action: DevcontainerCommandAction) {
    if (action === "log") {
      showLog();
      return;
    }
    if (action === "local") {
      const id = containerIdFromHost(host.workspace()?.host);
      const saved = link() ?? readDevcontainerLink(host.state(), id);
      try {
        const target = localWorkspaceTarget(saved?.hostRoot ?? "");
        const name = target.split("/").filter(Boolean).pop() || "local";
        await host.switchWorkspace({ name, target });
      } catch (failure) {
        host.reportError(failure);
      }
      return;
    }
    const lifecycle = devcontainerLifecycle(action);
    if (!lifecycle) return;
    const current = host.workspace();
    const kind = devcontainerWorkspaceKind(current?.host, current !== null);
    const saved = link()?.hostRoot ?? readDevcontainerLink(host.state(), containerIdFromHost(current?.host))?.hostRoot ?? null;
    let root: string;
    try {
      root = devcontainerOperationRoot(kind, current?.root ?? "", saved);
    } catch (failure) {
      host.reportError(failure);
      return;
    }
    await runJob(lifecycle, root, devcontainerOpensContainer(lifecycle, kind));
  }

  effect(() => {
    const current = host.workspace();
    const connected = host.connectionState() === "connected";
    host.workspaceGeneration();
    if (!current || !connected) {
      detection.set(null);
      return;
    }
    const kind = devcontainerWorkspaceKind(current.host, true);
    if (kind === "container") {
      detection.set(null);
      refreshLink(current.host);
      return;
    }
    link.set(null);
    if (kind !== "local" || typeof WorkspaceHost.devcontainerDetect !== "function") {
      detection.set(null);
      return;
    }
    const root = current.root;
    let cancelled = false;
    void (async () => {
      try {
        const detected = parseDevcontainerDetection(await WorkspaceHost.devcontainerDetect(root));
        if (cancelled || host.disposed() || host.workspace()?.root !== root) return;
        detection.set(detected.found ? detected : null);
      } catch (failure) {
        if (cancelled || host.disposed() || host.workspace()?.root !== root) return;
        detection.set(null);
        host.reportError(failure);
      }
    })();
    return () => { cancelled = true; };
  });

  const kind = () => devcontainerWorkspaceKind(host.workspace()?.host, host.workspace() !== null);
  return {
    detection, link, failed, refreshLink, retry, showLog, runCommand, kind,
    commands: (): Command[] => devcontainerCommandSpecs(kind(), detection()?.found === true).map((spec) => ({
      id: spec.id, label: spec.label, detail: "Dev Container", icon: ICONS[spec.action], run: () => runCommand(spec.action),
    })),
  };
}
