import { expect, test } from "nsh/test";
import { formContent, startValues } from "./Requests";
import type { AgentField } from "./protocol";

const fields: AgentField[] = [
  { id: "name", title: "Name", kind: "text", required: true },
  { id: "count", title: "Count", kind: "integer", default: 2 },
  { id: "deep", title: "Deep", kind: "toggle" },
  { id: "tags", title: "Tags", kind: "choices", choices: [{ value: "a", name: "A" }] },
];

test("a form sends typed answers once what it requires is there", () => {
  const values = startValues(fields);
  expect(values).toEqual({ count: "2", deep: false });
  expect(formContent(fields, values)).toBe(null);
  expect(formContent(fields, { ...values, name: "x" })).toEqual({ name: "x", count: 2, deep: false });
  expect(formContent(fields, { ...values, name: "x", count: "2.5" })).toBe(null);
  expect(formContent(fields, { ...values, name: "x", count: "", tags: ["a"] })).toEqual({ name: "x", deep: false, tags: ["a"] });
});
