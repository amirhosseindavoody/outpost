import type { EditorDecoration, EditorRange } from "nsh/base";
import { colors as theme } from "../theme";
import { px } from "../uiScale";

export type Rgba = { r: number; g: number; b: number; a: number };
/** A color written in the text of a file. */
export type ColorText = { range: EditorRange; text: string; color: Rgba };

/** Files with more text than this show no swatches, and lines longer than this none either. */
const MOST_TEXT = 500_000;
const LONGEST_LINE = 2_000;
const MOST = 2_000;

/** Where `#fff` is a color for sure; elsewhere three digits are as likely an issue's number. */
const STYLES = /\.(css|scss|sass|less|styl|html?|svg|vue|svelte|astro)$/i;
const COLOR = /(?<![\w&/#-])#([0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|(?<![\w-])(?:rgb|hsl)a?\([^()\n]{5,60}\)/iy;

const unit = (value: number) => Math.min(1, Math.max(0, value));
const byte = (value: number) => Math.min(255, Math.max(0, Math.round(value)));

/** The color a CSS notation names: hex, `rgb()` or `hsl()`, with commas or without. */
export function parseColor(text: string): Rgba | null {
  if (text.startsWith("#")) {
    const digits = text.slice(1);
    if (!/^[0-9a-f]+$/i.test(digits)) return null;
    const pairs = digits.length <= 4 ? [...digits].map((digit) => digit + digit) : digits.match(/../g) ?? [];
    if (pairs.length < 3 || pairs.length > 4 || (digits.length > 4 && digits.length % 2)) return null;
    const [r, g, b, a = 255] = pairs.map((pair) => parseInt(pair, 16));
    return { r: r!, g: g!, b: b!, a: a / 255 };
  }
  const call = /^(rgb|hsl)a?\((.*)\)$/i.exec(text);
  const parts = call?.[2]!.trim().split(/\s*[,/]\s*|\s+/) ?? [];
  if (!call || parts.length < 3 || parts.length > 4 || !parts.every((part) => /^[+-]?(\d+\.?\d*|\.\d+)(%|deg)?$/.test(part))) return null;
  const share = (part: string, whole: number) => part.endsWith("%") ? parseFloat(part) / 100 : parseFloat(part) / whole;
  const a = parts[3] === undefined ? 1 : unit(share(parts[3], 1));
  if (call[1]!.toLowerCase() === "rgb") {
    const [r, g, b] = parts.map((part) => byte(share(part, 255) * 255));
    return { r: r!, g: g!, b: b!, a };
  }
  if (!parts[1]!.endsWith("%") || !parts[2]!.endsWith("%")) return null;
  return { ...fromHsl(parseFloat(parts[0]!), unit(share(parts[1]!, 1)), unit(share(parts[2]!, 1))), a };
}

function fromHsl(hue: number, s: number, l: number): Omit<Rgba, "a"> {
  const h = ((hue % 360) + 360) % 360;
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return byte(255 * (l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return { r: channel(0), g: channel(8), b: channel(4) };
}

function toHsl({ r, g, b }: Rgba): [number, number, number] {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const d = max - min;
  const l = (max + min) / 2;
  if (!d) return [0, 0, Math.round(l * 100)];
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [Math.round(h * 60) % 360, Math.round((d / (1 - Math.abs(2 * l - 1))) * 100), Math.round(l * 100)];
}

export function hexOf({ r, g, b, a }: Rgba): string {
  const pair = (value: number) => byte(value).toString(16).padStart(2, "0");
  return `#${pair(r)}${pair(g)}${pair(b)}${a < 1 ? pair(a * 255) : ""}`;
}

/** `color` in the notation `text` uses: hex in its case, or the function with its separators. */
export function writeLike(text: string, color: Rgba): string {
  if (text.startsWith("#")) {
    const hex = hexOf(color);
    return /[A-F]/.test(text) ? hex.toUpperCase() : hex;
  }
  const alpha = Math.round(color.a * 100) / 100;
  const commas = text.includes(",");
  const name = /^hsl/i.test(text) ? "hsl" : "rgb";
  const [h, s, l] = toHsl(color);
  const parts = name === "hsl" ? [`${h}`, `${s}%`, `${l}%`] : [color.r, color.g, color.b].map((value) => `${byte(value)}`);
  if (alpha >= 1) return `${name}(${parts.join(commas ? ", " : " ")})`;
  return commas ? `${name}a(${parts.join(", ")}, ${alpha})` : `${name}(${parts.join(" ")} / ${alpha})`;
}

/** Where a color can begin. This runs at every key, and `indexOf` is many times faster than a pattern. */
function candidates(text: string): number[] {
  const small = text.toLowerCase();
  // A few letters get longer in lower case, and then the places would be wrong.
  const searched = small.length === text.length ? small : text;
  const found: number[] = [];
  for (const [start, next] of [["#", /[0-9a-f]/i], ["rgb", /[(a]/i], ["hsl", /[(a]/i]] as const) {
    for (let at = searched.indexOf(start); at !== -1; at = searched.indexOf(start, at + 1)) {
      if (next.test(searched[at + start.length] ?? "")) found.push(at);
    }
  }
  return found.sort((one, other) => one - other);
}

/** The colors in a file's text, from the top. */
export function findColors(path: string, text: string): ColorText[] {
  if (text.length > MOST_TEXT) return [];
  const styles = STYLES.test(path);
  const found: ColorText[] = [];
  let line = 0;
  let start = 0;
  let end = text.indexOf("\n");
  for (const at of candidates(text)) {
    if (found.length >= MOST) break;
    for (; end !== -1 && end < at; end = text.indexOf("\n", start)) {
      line++;
      start = end + 1;
    }
    if ((end === -1 ? text.length : end) - start > LONGEST_LINE) continue;
    COLOR.lastIndex = at;
    const match = COLOR.exec(text);
    if (!match) continue;
    const written = match[0];
    const quoted = /["'`]/.test(text[at - 1] ?? "");
    if (match[1] && match[1].length < 6 && !styles && !quoted) continue;
    const color = parseColor(written);
    if (!color) continue;
    const column = at - start;
    found.push({ range: { start: { line, column }, end: { line, column: column + written.length } }, text: written, color });
  }
  return found;
}

/** How wide a swatch and the room after it are, in points. */
export const SWATCH = 14;

/** A small square of each color, before it. */
export function swatches(found: readonly ColorText[]): EditorDecoration[] {
  return found.map(({ range, color }) => ({
    range: { start: range.start, end: range.start },
    label: " ",
    labelStyle: {
      width: px(SWATCH) - 4, height: px(SWATCH) - 4, marginRight: px(4), borderRadius: px(2), borderWidth: 1, borderColor: theme.border,
      backgroundColor: `rgba(${color.r}, ${color.g}, ${color.b}, ${color.a})`,
    },
  }));
}
