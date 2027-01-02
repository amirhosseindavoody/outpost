import { expect, test } from "nsh/test";
import { leastRecent } from "./unload";

const loaded = [5, 2, 9, 4].map((lastShown, index) => ({ number: index + 1, lastShown }));

test("the workspaces that were away longest go first, and never the one on screen", () => {
  expect(leastRecent(loaded, 1, 4)).toEqual([]);
  expect(leastRecent(loaded, 1, 3).map((item) => item.number)).toEqual([2]);
  expect(leastRecent(loaded, 2, 2).map((item) => item.number)).toEqual([4, 1]);
  expect(leastRecent(loaded, 2, 0).map((item) => item.number)).toEqual([4, 1, 3]);
});
