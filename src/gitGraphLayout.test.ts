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
