// Ports that programs in the workspace's terminals listen on (protocol 45), and
// opening one: as `localhost` for a local workspace, through an SSH tunnel for
// a remote one.
import type { Host } from "../host";

export type ListeningPort = { port: number; address: string; pid: number; command: string; pty: string };
export type Forwarded = { port: number; local_port: number; url: string; tunnel: boolean };

type Native = {
  listeningPorts?: () => Promise<string>;
  forwardPort?: (port: number) => Promise<string>;
  stopForward?: (port: number) => Promise<void>;
  portTunnels?: () => Promise<string>;
};

function native(host: Host): Native {
  return host as unknown as Native;
}

export function portsAvailable(host: Host): boolean {
  return typeof native(host).listeningPorts === "function";
}

export async function listeningPorts(host: Host): Promise<ListeningPort[]> {
  const fn = native(host).listeningPorts;
  if (typeof fn !== "function") return [];
  return JSON.parse(await fn()) as ListeningPort[];
}

export async function forwardPort(host: Host, port: number): Promise<Forwarded> {
  const fn = native(host).forwardPort;
  if (typeof fn !== "function") throw new Error("This build of outpost cannot forward ports");
  return JSON.parse(await fn(port)) as Forwarded;
}

export async function stopForward(host: Host, port: number): Promise<void> {
  const fn = native(host).stopForward;
  if (typeof fn === "function") await fn(port);
}

/** Ports with a running tunnel: remote port to local port. */
export async function portTunnels(host: Host): Promise<Map<number, number>> {
  const fn = native(host).portTunnels;
  if (typeof fn !== "function") return new Map();
  return new Map(JSON.parse(await fn()) as Array<[number, number]>);
}

/** Ports that are new since `before`, lowest first. */
export function newPorts(before: readonly ListeningPort[], after: readonly ListeningPort[]): ListeningPort[] {
  const known = new Set(before.map((item) => item.port));
  return after.filter((item) => !known.has(item.port)).sort((a, b) => a.port - b.port);
}

/** Whether a port takes connections from other machines (`0.0.0.0`, `::`). */
export function listensEverywhere(address: string): boolean {
  return address === "0.0.0.0" || address === "::";
}
