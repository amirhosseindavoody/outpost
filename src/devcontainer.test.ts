import { expect, test } from "nsh/test";
import {
  containerIdFromHost,
  containerWorkspaceTarget,
  devcontainerCommandSpecs,
  devcontainerLifecycle,
  devcontainerLogDocument,
  devcontainerLogOffset,
  devcontainerOpensContainer,
  devcontainerOperationRoot,
  devcontainerStatusLabel,
  devcontainerWorkspaceKind,
  emptyDevcontainerLog,
  localWorkspaceTarget,
  mergeDevcontainerLog,
  parseDevcontainerDetection,
  parseDevcontainerJob,
  parseDevcontainerPoll,
  parseDevcontainerStatus,
  readDevcontainerLink,
  writeDevcontainerLink,
} from "./devcontainer";

test("shows dev container commands only when they apply", () => {
  expect(devcontainerWorkspaceKind(null, false)).toBe("none");
  expect(devcontainerWorkspaceKind(null, true)).toBe("local");
  expect(devcontainerWorkspaceKind("dev@lab", true)).toBe("ssh");
  expect(devcontainerWorkspaceKind("container abc", true)).toBe("container");
  expect(containerIdFromHost("container abc")).toBe("abc");
  expect(containerIdFromHost("dev@lab")).toBe("");

  expect(devcontainerCommandSpecs("local", false).map((command) => command.action)).toEqual([]);
  expect(devcontainerCommandSpecs("ssh", true).map((command) => command.action)).toEqual([]);
  expect(devcontainerCommandSpecs("none", true).map((command) => command.action)).toEqual([]);
  expect(devcontainerCommandSpecs("local", true).map((command) => command.label)).toEqual([
    "Dev Container: Reopen in Container",
    "Dev Container: Rebuild",
    "Dev Container: Stop",
    "Dev Container: Show Log",
  ]);
  expect(devcontainerCommandSpecs("container", false).map((command) => command.label)).toEqual([
    "Dev Container: Rebuild",
    "Dev Container: Stop",
    "Dev Container: Reopen Locally",
    "Dev Container: Show Log",
  ]);
  expect(devcontainerCommandSpecs("local", true).map((command) => command.id)).toEqual([
    "devcontainer-reopen",
    "devcontainer-rebuild",
    "devcontainer-stop",
    "devcontainer-show-log",
  ]);
});

test("builds container and local workspace targets", () => {
  expect(devcontainerLifecycle("reopen")).toBe("up");
  expect(devcontainerLifecycle("rebuild")).toBe("rebuild");
  expect(devcontainerLifecycle("stop")).toBe("down");
  expect(devcontainerLifecycle("log")).toBe(null);
  expect(devcontainerLifecycle("local")).toBe(null);
  expect(devcontainerOpensContainer("up", "local")).toBe(true);
  expect(devcontainerOpensContainer("rebuild", "local")).toBe(false);
  expect(devcontainerOpensContainer("rebuild", "container")).toBe(true);
  expect(devcontainerOpensContainer("down", "container")).toBe(false);

  expect(devcontainerOperationRoot("local", " /work/app ", null)).toBe("/work/app");
  expect(devcontainerOperationRoot("container", "/workspaces/app", " /work/app ")).toBe("/work/app");
  expect(() => devcontainerOperationRoot("container", "/workspaces/app", null)).toThrow("No local folder");
  expect(() => devcontainerOperationRoot("ssh", "/src", "/work/app")).toThrow("local workspace");
  expect(() => devcontainerOperationRoot("local", "  ", null)).toThrow("local workspace");

  expect(containerWorkspaceTarget("abc", "/workspaces/app")).toBe("container:abc:/workspaces/app");
  expect(containerWorkspaceTarget(" abc ", " /workspaces/app ")).toBe("container:abc:/workspaces/app");
  expect(() => containerWorkspaceTarget("", "/workspaces/app")).toThrow("id is missing");
  expect(() => containerWorkspaceTarget("ab:c", "/workspaces/app")).toThrow("id is missing");
  expect(() => containerWorkspaceTarget("abc", "  ")).toThrow("workspace folder");
  expect(localWorkspaceTarget(" /work/app ")).toBe("/work/app");
  expect(() => localWorkspaceTarget("")).toThrow("No local folder");
  expect(() => localWorkspaceTarget("container:abc:/workspaces/app")).toThrow("No local folder");
});

test("merges polled dev container log lines", () => {
  const started = emptyDevcontainerLog();
  expect(devcontainerLogOffset(started)).toBe(0);
  const first = mergeDevcontainerLog(started, {
    lines: ["pull image", "build"],
    done: false,
    error: null,
    containerId: "",
    workspaceFolder: "",
  });
  expect(first.lines).toEqual(["pull image", "build"]);
  expect(devcontainerLogOffset(first)).toBe(2);
  expect(first.done).toBe(false);
  const same = mergeDevcontainerLog(first, {
    lines: [],
    done: false,
    error: null,
    containerId: "",
    workspaceFolder: "",
  });
  expect(same.lines).toBe(first.lines);
  const finished = mergeDevcontainerLog(first, {
    lines: ["started"],
    done: true,
    error: null,
    containerId: "abc",
    workspaceFolder: "/workspaces/app",
  });
  expect(finished).toEqual({
    lines: ["pull image", "build", "started"],
    done: true,
    error: null,
    containerId: "abc",
    workspaceFolder: "/workspaces/app",
  });
  const failed = mergeDevcontainerLog(finished, {
    lines: [],
    done: true,
    error: "docker run failed",
    containerId: "",
    workspaceFolder: "",
  });
  expect(failed.containerId).toBe("abc");
  expect(failed.workspaceFolder).toBe("/workspaces/app");
  expect(failed.error).toBe("docker run failed");
  expect(devcontainerLogDocument(failed)).toBe("pull image\nbuild\nstarted\ndocker run failed");
  expect(devcontainerLogDocument({ lines: ["docker run failed"], error: "docker run failed" })).toBe("docker run failed");
  expect(devcontainerLogDocument({ lines: [], error: "  " })).toBe("");
});

test("parses native dev container payloads and saved host roots", () => {
  expect(parseDevcontainerDetection(JSON.stringify({
    found: true,
    name: "Demo",
    configPath: "/work/app/.devcontainer/devcontainer.json",
  }))).toEqual({
    found: true,
    name: "Demo",
    configPath: "/work/app/.devcontainer/devcontainer.json",
  });
  expect(() => parseDevcontainerDetection("{")).toThrow("Invalid dev container detection");
  expect(() => parseDevcontainerDetection(JSON.stringify({ found: "yes", name: "", configPath: "" }))).toThrow("Invalid dev container detection");

  expect(parseDevcontainerStatus(JSON.stringify({
    state: "running",
    id: "abc",
    image: "app:dev",
    ports: "127.0.0.1:3000->3000/tcp",
  }))).toEqual({
    state: "running",
    id: "abc",
    image: "app:dev",
    ports: "127.0.0.1:3000->3000/tcp",
  });
  expect(parseDevcontainerJob(JSON.stringify({ jobId: " 7 " }))).toEqual({ jobId: "7" });
  expect(() => parseDevcontainerJob(JSON.stringify({ jobId: " " }))).toThrow("Invalid dev container job");

  expect(parseDevcontainerPoll(JSON.stringify({
    lines: ["one"],
    done: false,
    error: null,
    containerId: "",
    workspaceFolder: "",
  }))).toEqual({
    lines: ["one"],
    done: false,
    error: null,
    containerId: "",
    workspaceFolder: "",
  });
  expect(parseDevcontainerPoll(JSON.stringify({ lines: [], done: true, error: "  " })).error).toBe(null);
  expect(() => parseDevcontainerPoll(JSON.stringify({ lines: [1], done: true, error: null }))).toThrow("Invalid dev container log");

  const saved = writeDevcontainerLink(JSON.stringify({
    workspaces: { "local:/work/app": { tabs: ["README.md"] } },
  }), "abc", " /work/app ", " Demo ");
  const parsed = JSON.parse(saved) as { workspaces: { "local:/work/app": { tabs: string[] } } };
  expect(parsed.workspaces["local:/work/app"].tabs).toEqual(["README.md"]);
  expect(readDevcontainerLink(saved, "abc")).toEqual({ hostRoot: "/work/app", name: "Demo" });
  expect(readDevcontainerLink(saved, "missing")).toBe(null);
  expect(readDevcontainerLink("{", "abc")).toBe(null);
  expect(readDevcontainerLink(writeDevcontainerLink(saved, "abc", "", "Demo"), "abc")).toBe(null);

  expect(devcontainerStatusLabel({ kind: "local", configFound: true, containerName: "" })).toEqual({
    label: "Dev Container",
    action: "reopen",
  });
  expect(devcontainerStatusLabel({ kind: "local", configFound: false, containerName: "" })).toBe(null);
  expect(devcontainerStatusLabel({ kind: "ssh", configFound: true, containerName: "Demo" })).toBe(null);
  expect(devcontainerStatusLabel({ kind: "container", configFound: false, containerName: " Demo " })).toEqual({
    label: "Container: Demo",
    action: "none",
  });
  expect(devcontainerStatusLabel({ kind: "container", configFound: false, containerName: "  " })).toEqual({
    label: "Container: container",
    action: "none",
  });
});
