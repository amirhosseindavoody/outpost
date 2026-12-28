import { effect, signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import { parseCodeTour, type ActiveTour, type CodeTour } from "./files";

/** The workspace's tours, in the order of their files. */
export async function readCodeTourList(): Promise<CodeTour[]> {
  const tours: CodeTour[] = [];
  for (const dir of [".tours", ".outpost/tours"]) {
    let listed: Array<{ name: string; kind: string }>;
    try {
      listed = JSON.parse(await WorkspaceHost.list(dir));
    } catch {
      continue;
    }
    const names = listed
      .filter((entry) => entry.kind === "file" && entry.name.endsWith(".json") && !entry.name.includes("/") && !entry.name.startsWith("."))
      .map((entry) => entry.name)
      .sort();
    for (const name of names) {
      const path = `${dir}/${name}`;
      try {
        const tour = parseCodeTour(await WorkspaceHost.read(path), path);
        if (tour) tours.push(tour);
      } catch {
        // Skip a tour file the daemon cannot read.
      }
    }
  }
  return tours;
}

/** The tours of the workspace and the one being followed, whose steps open their files. */
export function createTours(host: {
  root: () => string;
  openStep: (file: string, line?: number) => Promise<void>;
  onStart: () => void;
}) {
  const list = signal<CodeTour[]>([]);
  const active = signal<ActiveTour | null>(null);
  let shown = "";
  const current = () => list().find((item) => item.id === active()?.id);

  effect(() => {
    const following = active();
    const root = host.root();
    const step = following ? current()?.steps[following.step] : undefined;
    if (!following) {
      shown = "";
      return;
    }
    if (!root || !step?.file) return;
    const marker = `${root}|${following.id}|${following.step}|${step.file}|${step.line ?? ""}`;
    if (marker === shown) return;
    shown = marker;
    // A missing file still shows the step description.
    host.openStep(step.file, step.line).catch(() => {});
  });

  return {
    list,
    active,
    /** Shows a new list, and leaves a tour or a step that is gone from it. */
    show(tours: CodeTour[]) {
      list.set(tours);
      const following = active();
      if (!following) return;
      const tour = current();
      if (!tour) active.set(null);
      else if (following.step >= tour.steps.length) active.set({ id: following.id, step: Math.max(0, tour.steps.length - 1) });
    },
    start(id: string) {
      if (!list().find((item) => item.id === id)?.steps.length) return;
      shown = "";
      active.set({ id, step: 0 });
      host.onStart();
    },
    move(delta: number) {
      const following = active();
      const tour = current();
      if (!following || !tour) return;
      const step = Math.max(0, Math.min(tour.steps.length - 1, following.step + delta));
      if (step !== following.step) active.set({ id: following.id, step });
    },
  };
}
