import { expect, test } from "nsh/test";
import { commandMatchesQuery } from "./CommandPalette";
import { createI18n, englishText, interpolate, isRtl, localizeCommand, resolveDisplayLocale, type Catalog, type Message } from "./i18n";
import { de } from "./locales/de";
import { en } from "./locales/en";
import { fa } from "./locales/fa";
import { zhHans } from "./locales/zhHans";
import { zhHant } from "./locales/zhHant";

const catalogs: Record<string, Catalog> = {
  "de-AT": { hello: "Servus {name}" },
  de: {
    hello: "Hallo {name}",
    files: { one: "{count} Datei", other: "{count} Dateien" },
  },
  en: {
    hello: "Hello {name}",
    files: { one: "{count} file", other: "{count} files" },
    only: "Only English",
    "language.en": "English",
  },
};

test("resolveDisplayLocale uses auto, then the process tag, then English", () => {
  expect(resolveDisplayLocale("auto", "de_AT.UTF-8")).toBe("de-AT");
  expect(resolveDisplayLocale("AUTO", "en_US.UTF-8@euro")).toBe("en-US");
  expect(resolveDisplayLocale("", "C")).toBe("en");
  expect(resolveDisplayLocale("auto", "POSIX")).toBe("en");
  expect(resolveDisplayLocale("fa_IR", "en_US.UTF-8")).toBe("fa-IR");
  expect(resolveDisplayLocale("de", "en_US.UTF-8")).toBe("de");
});

test("isRtl is true for Persian, Arabic, and Hebrew", () => {
  expect(isRtl("fa")).toBe(true);
  expect(isRtl("fa_IR.UTF-8")).toBe(true);
  expect(isRtl("ar-EG")).toBe(true);
  expect(isRtl("he")).toBe(true);
  expect(isRtl("en")).toBe(false);
  expect(isRtl("de-AT")).toBe(false);
});

test("t falls back from the exact tag to the base language, English, then the key", () => {
  const { t } = createI18n(catalogs, "de-AT", () => null);
  expect(t("hello", { name: "Ada" })).toBe("Servus Ada");
  expect(t("files", { count: 1 })).toBe("1 Datei");
  expect(t("only")).toBe("Only English");
  expect(t("missing.key")).toBe("missing.key");
  expect(createI18n(catalogs, "fr", () => null).t("only")).toBe("Only English");
});

test("t interpolates params as raw text and does not translate them", () => {
  const { t } = createI18n(catalogs, "de", () => null);
  expect(t("hello", { name: "language.en" })).toBe("Hallo language.en");
  expect(t("hello", { name: "/tmp/project" })).toBe("Hallo /tmp/project");
  expect(t("hello", { name: "Ctrl+K" })).toBe("Hallo Ctrl+K");
  expect(interpolate("Open {path}", { path: "language.en" })).toBe("Open language.en");
  expect(t("hello")).toBe("Hallo {name}");
});

test("plural selection uses Intl when it returns a category and count === 1 otherwise", () => {
  const intl = createI18n(catalogs, "en");
  expect(intl.t("files", { count: 1 })).toBe("1 file");
  expect(intl.t("files", { count: 2 })).toBe("2 files");

  const fallback = createI18n(catalogs, "de", () => null);
  expect(fallback.t("files", { count: 0 })).toBe("0 Dateien");
  expect(fallback.t("files", { count: 1 })).toBe("1 Datei");

  const frenchZero = createI18n(catalogs, "fr", () => "one");
  expect(frenchZero.t("files", { count: 0 })).toBe("0 file");
  const few = createI18n(catalogs, "ar", () => "few");
  expect(few.t("files", { count: 1 })).toBe("1 files");
});

function messageShape(message: Message): string {
  return typeof message === "string" ? "string" : "plural";
}

test("every catalog has exactly the keys in en, with the same message shape", () => {
  const english = Object.keys(en).sort();
  const params = (message: Message) => [...JSON.stringify(message).matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
  for (const catalog of [de, fa, zhHans, zhHant]) {
    expect(Object.keys(catalog).sort()).toEqual(english);
    for (const key of english) {
      expect(messageShape(catalog[key]!)).toBe(messageShape(en[key]!));
      expect([key, new Set(params(catalog[key]!))]).toEqual([key, new Set(params(en[key]!))]);
    }
  }
});

test("Chinese goes by script, whatever the region", () => {
  const catalogs = { en, "zh-Hans": zhHans, "zh-Hant": zhHant };
  const title = (locale: string) => createI18n(catalogs, resolveDisplayLocale("auto", locale)).t("settings.title");
  for (const locale of ["zh", "zh_CN.UTF-8", "zh_SG", "zh-Hans-HK"]) expect(title(locale)).toBe("设置");
  for (const locale of ["zh_TW.UTF-8", "zh_HK", "zh-Hant", "zh_MO"]) expect(title(locale)).toBe("設定");
});

test("palette search matches the English title and the translated title", () => {
  const command = localizeCommand({ id: "save", label: "Save file", run: () => {} });
  expect(command.english).toBe("Save file");
  expect(command.label).toBe(englishText("command.saveFile"));
  expect(commandMatchesQuery(command, "save file")).toBe(true);
  expect(commandMatchesQuery({ label: "Datei speichern", english: "Save file" }, "speichern")).toBe(true);
  expect(commandMatchesQuery({ label: "Datei speichern", english: "Save file" }, "Save file")).toBe(true);
  expect(commandMatchesQuery({ label: "User Tools: Echo" }, "Save file")).toBe(false);
  expect(commandMatchesQuery({ label: "Run: Lint", english: "Run: Lint" }, "lint")).toBe(true);
});

test("bundled catalogs name the display languages and the restart message", () => {
  const english = createI18n({ en, de, fa }, "en").t;
  expect(english("command.selectDisplayLanguage")).toBe("Select Display Language");
  expect(english("message.restartLanguage")).toBe("Restart outpost to apply the language");
  expect(english("language.auto")).toBe("Auto");
  expect(english("language.en")).toBe("English");
  expect(english("language.de")).toBe("Deutsch");
  expect(english("language.fa")).toBe("فارسی");
  expect(createI18n({ en, de, fa }, "de-AT").t("command.selectDisplayLanguage")).toBe("Anzeigesprache auswählen");
  expect(createI18n({ en, de, fa }, "fa-IR").t("message.restartLanguage")).toBe("برای اعمال زبان، outpost را دوباره راه‌اندازی کنید");
  expect(isRtl("fa")).toBe(true);
});
