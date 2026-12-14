import { expect, test } from "nsh/test";
import { createI18n, interpolate, isRtl, resolveDisplayLocale, type Catalog } from "./i18n";
import { de } from "./locales/de";
import { en } from "./locales/en";
import { fa } from "./locales/fa";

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
