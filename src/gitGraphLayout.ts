import type { GitGraphRow } from "./gitReview";
import { colors } from "./theme";
import { px } from "./uiScale";

export const GRAPH_ROW_HEIGHT = 24;
export const GRAPH_LANE_WIDTH = 12;
export const GRAPH_DOT_SIZE = 8;

const LINE = 2;
const MAX_LANES = 8;

const GRAPH_COLORS = [
  colors.primary,
  colors.success,
  colors.warning,
  colors.info,
  colors.git.renamed,
  colors.destructive,
  colors.git.modifiedStaged,
  colors.subtle,
];

export type GraphSegment = {
  x: number;
  y: number;
  width: number;
  height: number;
  color: string;
  kind: "line" | "dot";
};

export function graphColor(index: number): string {
  const count = GRAPH_COLORS.length;
  const wrapped = ((Math.trunc(index) % count) + count) % count;
  return GRAPH_COLORS[wrapped] ?? GRAPH_COLORS[0]!;
}

export function graphWidth(rows: readonly GitGraphRow[]): number {
  let maxColumn = -1;
  for (const row of rows) {
    maxColumn = Math.max(maxColumn, row.lane);
    for (const lane of row.lanes) maxColumn = Math.max(maxColumn, lane.column);
  }
  if (maxColumn < 0) return 0;
  return Math.min(MAX_LANES, maxColumn + 1) * px(GRAPH_LANE_WIDTH);
}

function laneCenter(column: number): number {
  return column * px(GRAPH_LANE_WIDTH) + px(GRAPH_LANE_WIDTH) / 2;
}

function verticalLine(column: number, y: number, height: number, color: string): GraphSegment {
  return {
    x: laneCenter(column) - px(LINE) / 2,
    y,
    width: px(LINE),
    height,
    color,
    kind: "line",
  };
}

function continuesDown(kind: GitGraphRow["lanes"][number]["kind"]): boolean {
  return kind === "pass" || kind === "start" || kind === "fork_out";
}

/** `start` draws from the dot down. If the row above already carries this lane
 * to the shared edge, keep the stroke going from that edge into the dot. */
function lineArrivesFromAbove(previous: GitGraphRow | null | undefined, column: number): GitGraphRow["lanes"][number] | undefined {
  return previous?.lanes.find((lane) => lane.column === column && continuesDown(lane.kind));
}

export function graphSegments(row: GitGraphRow, previous?: GitGraphRow | null): GraphSegment[] {
  const midY = px(GRAPH_ROW_HEIGHT) / 2;
  const segments: GraphSegment[] = [];
  const dotX = laneCenter(row.lane);
  const bridged = new Set<number>();
  for (const lane of row.lanes) {
    const color = graphColor(lane.color);
    if (lane.kind === "pass") {
      segments.push(verticalLine(lane.column, 0, px(GRAPH_ROW_HEIGHT), color));
    } else if (lane.kind === "start") {
      const fromAbove = lineArrivesFromAbove(previous, lane.column);
      const topCovered = row.lanes.some((other) => other.column === lane.column && (other.kind === "pass" || other.kind === "end" || other.kind === "merge_in"));
      if (fromAbove && !topCovered && !bridged.has(lane.column)) {
        bridged.add(lane.column);
        segments.push(verticalLine(lane.column, 0, midY, graphColor(fromAbove.color)));
      }
      segments.push(verticalLine(lane.column, midY, midY, color));
    } else if (lane.kind === "end") {
      segments.push(verticalLine(lane.column, 0, midY, color));
    } else if (lane.kind === "merge_in" || lane.kind === "fork_out") {
      if (lane.kind === "merge_in") segments.push(verticalLine(lane.column, 0, midY, color));
      else segments.push(verticalLine(lane.column, midY, midY, color));
      const from = laneCenter(lane.column);
      const width = Math.abs(dotX - from);
      if (width > 0) {
        segments.push({
          x: Math.min(from, dotX),
          y: midY - px(LINE) / 2,
          width,
          height: px(LINE),
          color,
          kind: "line",
        });
      }
    }
  }
  const dotLane = row.lanes.find((lane) => lane.column === row.lane);
  segments.push({
    x: dotX - px(GRAPH_DOT_SIZE) / 2,
    y: midY - px(GRAPH_DOT_SIZE) / 2,
    width: px(GRAPH_DOT_SIZE),
    height: px(GRAPH_DOT_SIZE),
    color: graphColor(dotLane ? dotLane.color : 0),
    kind: "dot",
  });
  return segments;
}
