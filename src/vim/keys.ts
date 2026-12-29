// The grammar of normal and visual mode: which keys make a whole command.
import { MOTIONS, NEEDS_CHARACTER } from "./motions";

export type Command = {
  /** The register named with `"`, or null. */
  register: string | null;
  count: number | null;
  operator: string | null;
  /** The command, the motion, or the operator again for whole lines (`dd`). */
  key: string;
  arg?: string;
  object?: { name: string; around: boolean };
};

const PREFIXES = new Set(["g", "z", "Z", "[", "]", "C-w"]);
export const OPERATORS = new Set(["d", "c", "y", "<", ">", "=", "gu", "gU", "g~", "gc", "g?"]);
/** Commands that take one more character: `r`, `m`, `q`, `@`. */
const TAKES_CHARACTER = new Set(["r", "m", "q", "@"]);

/** `"more"` while the keys start a command, and null when they can't be one. */
export function parse(keys: readonly string[], visual: boolean, recording: boolean): Command | "more" | null {
  let at = 0;
  const take = () => keys[at++];
  const number = () => {
    let digits = "";
    while (/^\d$/.test(keys[at] ?? "") && (digits || keys[at] !== "0")) digits += take();
    return digits ? Math.min(Number(digits), 100_000) : null;
  };
  const whole = () => {
    const key = take();
    if (key === undefined || !PREFIXES.has(key)) return key;
    const next = take();
    return next === undefined ? undefined : key + next;
  };

  let register: string | null = null;
  let count = number();
  while (keys[at] === "\"") {
    take();
    register = take() ?? null;
    if (register === null) return "more";
    const again = number();
    if (again !== null) count = (count ?? 1) * again;
  }
  let key = whole();
  if (key === undefined) return "more";
  let operator: string | null = null;
  if (OPERATORS.has(key) && !visual) {
    operator = key;
    const inner = number();
    if (inner !== null) count = (count ?? 1) * inner;
    const first = keys[at];
    key = whole();
    if (key === undefined) return "more";
    // `dd`, `g~~`, `gUU` and `gUgU` take whole lines.
    if (key === operator || (operator.length === 2 && first === operator[1])) return { register, count, operator, key: operator };
    if (key === "i" || key === "a") {
      const name = take();
      return name === undefined ? "more" : { register, count, operator, key: "object", object: { name, around: key === "a" } };
    }
    if (!MOTIONS.has(key)) return null;
  }
  if (visual && (key === "i" || key === "a")) {
    const name = take();
    return name === undefined ? "more" : { register, count, operator, key: "object", object: { name, around: key === "a" } };
  }
  if (NEEDS_CHARACTER.has(key) || (TAKES_CHARACTER.has(key) && !(key === "q" && recording))) {
    const arg = take();
    return arg === undefined ? "more" : { register, count, operator, key, arg };
  }
  return { register, count, operator, key };
}
