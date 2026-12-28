export type TourStep = {
  file?: string;
  line?: number;
  title?: string;
  description?: string;
};

export type CodeTour = {
  id: string;
  title: string;
  description?: string;
  steps: TourStep[];
};

export type ActiveTour = {
  id: string;
  step: number;
};

const TOUR_PATH = /^(?:\.tours|\.outpost\/tours)\/[^/]+\.json$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isWorkspaceTourPath(path: string): boolean {
  return TOUR_PATH.test(path);
}

function isWorkspaceFile(path: string): boolean {
  if (!path || path.startsWith("/") || path.includes("\\") || path.includes("\0")) return false;
  return path.split("/").every((part) => part.length > 0 && part !== "." && part !== "..");
}

function parseStep(value: unknown): TourStep | null {
  if (!isRecord(value)) return null;
  const step: TourStep = {};
  if (value.file != null) {
    if (typeof value.file !== "string") return null;
    if (isWorkspaceFile(value.file)) step.file = value.file;
  }
  if (value.line != null) {
    if (typeof value.line !== "number" || !Number.isInteger(value.line) || value.line < 1) return null;
    step.line = value.line;
  }
  if (value.title != null) {
    if (typeof value.title !== "string") return null;
    const title = value.title.trim();
    if (title) step.title = title;
  }
  if (value.description != null) {
    if (typeof value.description !== "string") return null;
    if (value.description) step.description = value.description;
  }
  if (!step.file && step.line === undefined && !step.title && !step.description) return null;
  return step;
}

/** One CodeTour document. Returns null when the file is not a tour. Invalid steps are skipped. */
export function parseCodeTour(text: string, id: string): CodeTour | null {
  if (!id) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  if (typeof parsed.title !== "string" || !parsed.title.trim()) return null;
  if (!Array.isArray(parsed.steps)) return null;
  const steps: TourStep[] = [];
  for (const entry of parsed.steps) {
    const step = parseStep(entry);
    if (step) steps.push(step);
  }
  if (!steps.length) return null;
  const tour: CodeTour = { id, title: parsed.title.trim(), steps };
  if (typeof parsed.description === "string" && parsed.description.trim()) {
    tour.description = parsed.description;
  }
  return tour;
}

/** Short markdown descriptions use the preview. HTML and very long text stay plain. */
export function tourDescriptionIsSimpleMarkdown(text: string): boolean {
  if (!text || text.length > 4000 || /[<>]/.test(text)) return false;
  return /[*_`#\[]/.test(text) || text.includes("\n");
}

export function sanitizeActiveTour(value: unknown): ActiveTour | undefined {
  if (!isRecord(value)) return undefined;
  if (typeof value.id !== "string" || !value.id || value.id.includes("\0")) return undefined;
  if (typeof value.step !== "number" || !Number.isInteger(value.step) || value.step < 0) return undefined;
  return { id: value.id, step: value.step };
}
