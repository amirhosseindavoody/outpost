import { WorkspaceHost } from "outpost-native";
import { de } from "./locales/de";
import { en } from "./locales/en";
import { fa } from "./locales/fa";
import { zhHans } from "./locales/zhHans";
import { zhHant } from "./locales/zhHant";

/** A catalog entry is a string, or `{ one, other }` chosen with `params.count`. */
export type Message = string | { one: string; other: string };
export type Catalog = Record<string, Message>;
export type MessageParams = Record<string, string | number>;
export type PluralSelect = (locale: string, count: number) => string | null;

const bundled = { en, de, fa, "zh-Hans": zhHans, "zh-Hant": zhHant } satisfies Record<string, Catalog>;
/** The languages to pick from: the value of `locale` in client.json, and the key of its name. */
export const DISPLAY_LANGUAGES = [
  ["auto", "language.auto"],
  ["en", "language.en"],
  ["de", "language.de"],
  ["fa", "language.fa"],
  ["zh-Hans", "language.zhHans"],
  ["zh-Hant", "language.zhHant"],
] as const;

const RTL = new Set(["fa", "ar", "he"]);

/** `de_AT.UTF-8` becomes `de-AT`. `C` and `POSIX` become empty. */
export function normalizeLocaleTag(raw: string): string {
  let tag = raw.trim();
  if (!tag) return "";
  const at = tag.indexOf("@");
  if (at >= 0) tag = tag.slice(0, at);
  const dot = tag.indexOf(".");
  if (dot >= 0) tag = tag.slice(0, dot);
  tag = tag.replace(/_/g, "-").trim();
  if (!tag || tag.toLowerCase() === "c" || tag.toLowerCase() === "posix") return "";
  return tag;
}

function languageBase(tag: string): string {
  return (tag.split("-")[0] ?? "").toLowerCase();
}

/** `auto` or a blank saved value uses the process locale. Unknown tags still return a tag. */
export function resolveDisplayLocale(saved: string, processLocale: string): string {
  const choice = saved.trim();
  if (!choice || choice.toLowerCase() === "auto") return normalizeLocaleTag(processLocale) || "en";
  return normalizeLocaleTag(choice) || "en";
}

/** Right-to-left for Persian, Arabic, and Hebrew, including regional tags. */
export function isRtl(locale: string): boolean {
  return RTL.has(languageBase(normalizeLocaleTag(locale)));
}

function localeCandidates(locale: string): string[] {
  const tag = normalizeLocaleTag(locale);
  const candidates: string[] = [];
  const push = (value: string) => {
    if (value && !candidates.includes(value)) candidates.push(value);
  };
  push(tag);
  // Chinese goes by its script: `zh-TW` and `zh-Hant-HK` are Traditional, `zh` and `zh-CN` Simplified.
  if (languageBase(tag) === "zh") push(/-(hant|tw|hk|mo)\b/i.test(tag) && !/-hans\b/i.test(tag) ? "zh-Hant" : "zh-Hans");
  if (tag) push(languageBase(tag));
  push("en");
  return candidates;
}

function lookup(catalogs: Record<string, Catalog>, locale: string, key: string): Message | undefined {
  for (const candidate of localeCandidates(locale)) {
    const message = catalogs[candidate]?.[key];
    if (message !== undefined) return message;
  }
  return undefined;
}

/** Insert `params` as raw text. Values are not passed through `t`. */
export function interpolate(template: string, params?: MessageParams): string {
  if (!params) return template;
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (match, name: string) => {
    if (!Object.prototype.hasOwnProperty.call(params, name)) return match;
    return String(params[name]);
  });
}

function intlPluralSelect(locale: string, count: number): string | null {
  try {
    const pluralRules = Intl.PluralRules;
    if (!pluralRules) return null;
    return new pluralRules(locale).select(count);
  } catch {
    return null;
  }
}

function pluralForm(locale: string, count: number | undefined, select: PluralSelect): "one" | "other" {
  const value = typeof count === "number" && Number.isFinite(count) ? count : 0;
  let category: string | null = null;
  try {
    category = select(locale, value);
  } catch {
    category = null;
  }
  if (category === null) return value === 1 ? "one" : "other";
  return category === "one" ? "one" : "other";
}

export function createI18n(
  catalogs: Record<string, Catalog>,
  locale: string,
  pluralSelect: PluralSelect = intlPluralSelect,
) {
  const resolved = normalizeLocaleTag(locale) || "en";
  function t(key: string, params?: MessageParams): string {
    const message = lookup(catalogs, resolved, key);
    if (message === undefined) return key;
    const count = params && typeof params.count === "number" ? params.count : undefined;
    const template = typeof message === "string" ? message : message[pluralForm(resolved, count, pluralSelect)];
    return interpolate(template, params);
  }
  return { t, locale: resolved };
}

function startupLocale(): string {
  try {
    const saved = WorkspaceHost.clientLocale();
    const process = WorkspaceHost.processLocale();
    return resolveDisplayLocale(typeof saved === "string" ? saved : "auto", typeof process === "string" ? process : "en");
  } catch {
    return "en";
  }
}

const active = createI18n(bundled, startupLocale());

/** Active translator. The locale is chosen once, before UI strings are built. */
export const t = active.t;

/** Resolved display locale for this process. */
export const displayLocale = active.locale;

/**
 * Label alignment for a right-to-left locale.
 * nsh 0.9 can set `textAlign` and `writingDirection` on a `<Text>` label, and
 * `direction` on a view (that mirrors layout). This only right-aligns the
 * label and sets its base direction. It does not change layout direction.
 */
export const rtlLabel: { textAlign?: "right"; writingDirection?: "rtl" } = isRtl(displayLocale)
  ? { textAlign: "right", writingDirection: "rtl" }
  : {};

/** English catalog text for a key, used so palette search still matches English. */
export function englishText(key: string): string {
  const message = en[key];
  if (typeof message === "string") return message;
  if (message && typeof message === "object" && "other" in message) return message.other;
  return key;
}

/** Translated command title plus the English title for palette search. */
export function commandTitle(key: string): { label: string; english: string } {
  return { label: t(key), english: englishText(key) };
}

const commandKeyByEnglish = new Map<string, string>();
for (const [key, message] of Object.entries(en)) {
  if (!key.startsWith("command.") || typeof message !== "string" || message.includes("{")) continue;
  if (!commandKeyByEnglish.has(message)) commandKeyByEnglish.set(message, key);
}

/**
 * Translate a built-in command title. Extension labels and other contributed
 * text stay as written. `english` keeps palette search on the English title.
 */
export function localizeCommand<T extends { label: string; english?: string }>(command: T): T & { english?: string } {
  if (command.english) return command;
  const key = commandKeyByEnglish.get(command.label);
  if (!key) return command;
  return { ...command, label: t(key), english: command.label };
}

/** Translate built-in command titles. The list stays typed as `Command`. */
