import { expect, test } from "nsh/test";
import { GRAPH_LANE_WIDTH, GRAPH_ROW_HEIGHT, graphSegments, graphWidth } from "./gitGraphLayout";
import type { GitGraphRow } from "./gitReview";
import { colors } from "./theme";

function row(partial: Pick<GitGraphRow, "lane" | "lanes"> & Partial<GitGraphRow>): GitGraphRow {
  return {
    sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    short_sha: "aaaaaaa",
    summary: "Commit",
    author: "Dev",
    date_unix: 1_700_000_000,
    refs: [],
    parents: [],
    ...partial,
  };
}

test("lays out a linear git graph row", () => {
  const linear = row({ lane: 0, lanes: [{ column: 0, color: 0, kind: "pass" }] });
  expect(graphWidth([linear])).toBe(GRAPH_LANE_WIDTH);
  expect(graphSegments(linear)).toEqual([
    { x: 5, y: 0, width: 2, height: GRAPH_ROW_HEIGHT, color: colors.primary, kind: "line" },
    { x: 2, y: 8, width: 8, height: 8, color: colors.primary, kind: "dot" },
  ]);
});

test("lays out a merge row with a fork_out connector", () => {
  const merge = row({
    summary: "Merge branch",
    parents: [
      "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      "cccccccccccccccccccccccccccccccccccccccc",
    ],
    lane: 0,
    lanes: [
      { column: 0, color: 0, kind: "start" },
      { column: 1, color: 1, kind: "fork_out" },
    ],
  });
  expect(graphWidth([merge])).toBe(GRAPH_LANE_WIDTH * 2);
  expect(graphSegments(merge)).toEqual([
    { x: 5, y: 12, width: 2, height: 12, color: colors.primary, kind: "line" },
    { x: 17, y: 12, width: 2, height: 12, color: colors.success, kind: "line" },
    { x: 6, y: 11, width: 12, height: 2, color: colors.success, kind: "line" },
    { x: 2, y: 8, width: 8, height: 8, color: colors.primary, kind: "dot" },
  ]);
});

test("segment edges touch the row", () => {
  const mid = GRAPH_ROW_HEIGHT / 2;
  const vertical = (segments: ReturnType<typeof graphSegments>, column: number) => {
    const x = column * GRAPH_LANE_WIDTH + GRAPH_LANE_WIDTH / 2 - 1;
    const line = segments.find((segment) => segment.kind === "line" && segment.x === x && segment.height > 2);
    if (!line) throw new Error("missing vertical segment");
    return line;
  };
  const pass = vertical(graphSegments(row({ lane: 0, lanes: [{ column: 0, color: 0, kind: "pass" }] })), 0);
  expect(pass.y).toBe(0);
  expect(pass.y + pass.height).toBe(GRAPH_ROW_HEIGHT);
  const start = vertical(graphSegments(row({ lane: 0, lanes: [{ column: 0, color: 0, kind: "start" }] })), 0);
  expect(start.y).toBe(mid);
  expect(start.y + start.height).toBe(GRAPH_ROW_HEIGHT);
  const end = vertical(graphSegments(row({ lane: 0, lanes: [{ column: 0, color: 0, kind: "end" }] })), 0);
  expect(end.y).toBe(0);
  expect(end.y + end.height).toBe(mid);
  const merge = vertical(graphSegments(row({ lane: 0, lanes: [{ column: 1, color: 1, kind: "merge_in" }] })), 1);
  expect(merge.y).toBe(0);
  expect(merge.y + merge.height).toBe(mid);
  const fork = vertical(graphSegments(row({ lane: 0, lanes: [{ column: 1, color: 1, kind: "fork_out" }] })), 1);
  expect(fork.y).toBe(mid);
  expect(fork.y + fork.height).toBe(GRAPH_ROW_HEIGHT);
});

test("a continued start lane meets the row above at the top edge", () => {
  const above = row({ lane: 0, lanes: [{ column: 0, color: 0, kind: "start" }] });
  const below = row({ lane: 0, lanes: [{ column: 0, color: 3, kind: "start" }] });
  const mid = GRAPH_ROW_HEIGHT / 2;
  expect(graphSegments(below, above).filter((segment) => segment.kind === "line")).toEqual([
    { x: 5, y: 0, width: 2, height: mid, color: colors.primary, kind: "line" },
    { x: 5, y: mid, width: 2, height: mid, color: colors.info, kind: "line" },
  ]);
  const opened = row({ lane: 1, lanes: [{ column: 1, color: 1, kind: "start" }] });
  expect(graphSegments(opened, above).filter((segment) => segment.kind === "line")).toEqual([
    { x: 17, y: mid, width: 2, height: mid, color: colors.success, kind: "line" },
  ]);
});

test("caps git graph width at eight lanes", () => {
  const wide = row({
    lane: 10,
    lanes: [{ column: 15, color: 0, kind: "pass" }],
  });
  const fitted = row({ lane: 3, lanes: [{ column: 3, color: 4, kind: "end" }] });
  expect(graphWidth([wide])).toBe(8 * GRAPH_LANE_WIDTH);
  expect(graphWidth([wide])).toBe(96);
  expect(graphWidth([fitted, wide])).toBe(96);
  expect(graphWidth([])).toBe(0);
});
