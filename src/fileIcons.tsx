import { Image, type ImageAsset } from "nsh";
import { layout } from "./theme";

import astroColor from "../assets/file-icons/astro-color.svg";
import bashDuoColor from "../assets/file-icons/bash-duo-color.svg";
import braces from "../assets/file-icons/braces.svg";
import dockerColor from "../assets/file-icons/docker-color.svg";
import fileDuo from "../assets/file-icons/file-duo.svg";
import fileSymlinkDuo from "../assets/file-icons/file-symlink-duo.svg";
import fileTableDuo from "../assets/file-icons/file-table-duo.svg";
import fileTextDuo from "../assets/file-icons/file-text-duo.svg";
import fileZipDuo from "../assets/file-icons/file-zip-duo.svg";
import folderDuo from "../assets/file-icons/folder-duo.svg";
import folderOpenDuo from "../assets/file-icons/folder-open-duo.svg";
import fontIcon from "../assets/file-icons/font.svg";
import gitColor from "../assets/file-icons/git-color.svg";
import imageDuo from "../assets/file-icons/image-duo.svg";
import langCColor from "../assets/file-icons/lang-c-color.svg";
import langCppColor from "../assets/file-icons/lang-cpp-color.svg";
import langCsharpColor from "../assets/file-icons/lang-csharp-color.svg";
import langCssDuoColor from "../assets/file-icons/lang-css-duo-color.svg";
import langGoColor from "../assets/file-icons/lang-go-color.svg";
import langHtmlDuoColor from "../assets/file-icons/lang-html-duo-color.svg";
import langJavascriptDuoColor from "../assets/file-icons/lang-javascript-duo-color.svg";
import langMarkdown from "../assets/file-icons/lang-markdown.svg";
import langPythonColor from "../assets/file-icons/lang-python-color.svg";
import langRubyColor from "../assets/file-icons/lang-ruby-color.svg";
import langRustColor from "../assets/file-icons/lang-rust-color.svg";
import langSwiftColor from "../assets/file-icons/lang-swift-color.svg";
import langTypescriptDuoColor from "../assets/file-icons/lang-typescript-duo-color.svg";
import nextjs from "../assets/file-icons/nextjs.svg";
import reactColor from "../assets/file-icons/react-color.svg";
import svelteColor from "../assets/file-icons/svelte-color.svg";
import svg2Color from "../assets/file-icons/svg-2-color.svg";
import tailwindColor from "../assets/file-icons/tailwind-color.svg";
import vueColor from "../assets/file-icons/vue-color.svg";
import ymlColor from "../assets/file-icons/yml-color.svg";
import zigColor from "../assets/file-icons/zig-color.svg";

const EXACT_FILES: Record<string, ImageAsset> = {
  dockerfile: dockerColor,
  containerfile: dockerColor,
  ".dockerignore": dockerColor,
  ".gitignore": gitColor,
  ".gitattributes": gitColor,
  ".gitmodules": gitColor,
  ".gitkeep": gitColor,
  "next.config.js": nextjs,
  "next.config.mjs": nextjs,
  "next.config.ts": nextjs,
  "next.config.cjs": nextjs,
  "tailwind.config.js": tailwindColor,
  "tailwind.config.mjs": tailwindColor,
  "tailwind.config.ts": tailwindColor,
  "tailwind.config.cjs": tailwindColor,
  "astro.config.mjs": astroColor,
  "astro.config.ts": astroColor,
  "astro.config.js": astroColor,
  "svelte.config.js": svelteColor,
  "svelte.config.ts": svelteColor,
  "cargo.toml": ymlColor,
  "cargo.lock": braces,
  "package-lock.json": braces,
  license: fileTextDuo,
  licence: fileTextDuo,
  copying: fileTextDuo,
};

const EXTENSIONS: Record<string, ImageAsset> = {
  rs: langRustColor,
  ts: langTypescriptDuoColor,
  mts: langTypescriptDuoColor,
  cts: langTypescriptDuoColor,
  tsx: reactColor,
  jsx: reactColor,
  js: langJavascriptDuoColor,
  mjs: langJavascriptDuoColor,
  cjs: langJavascriptDuoColor,
  py: langPythonColor,
  pyi: langPythonColor,
  pyw: langPythonColor,
  go: langGoColor,
  c: langCColor,
  h: langCColor,
  cc: langCppColor,
  cpp: langCppColor,
  cxx: langCppColor,
  hh: langCppColor,
  hpp: langCppColor,
  hxx: langCppColor,
  cs: langCsharpColor,
  css: langCssDuoColor,
  scss: langCssDuoColor,
  sass: langCssDuoColor,
  less: langCssDuoColor,
  html: langHtmlDuoColor,
  htm: langHtmlDuoColor,
  xml: langHtmlDuoColor,
  svg: svg2Color,
  md: langMarkdown,
  mdx: langMarkdown,
  rb: langRubyColor,
  swift: langSwiftColor,
  zig: zigColor,
  vue: vueColor,
  svelte: svelteColor,
  astro: astroColor,
  sh: bashDuoColor,
  bash: bashDuoColor,
  zsh: bashDuoColor,
  fish: bashDuoColor,
  ps1: bashDuoColor,
  yml: ymlColor,
  yaml: ymlColor,
  toml: ymlColor,
  ini: ymlColor,
  conf: ymlColor,
  cfg: ymlColor,
  env: ymlColor,
  json: braces,
  jsonc: braces,
  json5: braces,
  lock: braces,
  csv: fileTableDuo,
  tsv: fileTableDuo,
  txt: fileTextDuo,
  rst: fileTextDuo,
  log: fileTextDuo,
  zip: fileZipDuo,
  tar: fileZipDuo,
  gz: fileZipDuo,
  bz2: fileZipDuo,
  xz: fileZipDuo,
  "7z": fileZipDuo,
  rar: fileZipDuo,
  png: imageDuo,
  jpg: imageDuo,
  jpeg: imageDuo,
  gif: imageDuo,
  webp: imageDuo,
  ico: imageDuo,
  bmp: imageDuo,
  avif: imageDuo,
  ttf: fontIcon,
  otf: fontIcon,
  woff: fontIcon,
  woff2: fontIcon,
};

const MUTED_DIRS = new Set([
  "target",
  "node_modules",
  "dist",
  "build",
  "vendor",
  ".cargo",
  "__pycache__",
  ".venv",
]);

/** Returns whether a directory name is a generated/build directory shown dimmed in trees. */
export function isMutedDirectory(name: string): boolean {
  return MUTED_DIRS.has(name);
}

/** Resolves a bundled MIT file-type SVG asset for a file, folder, or symlink entry. */
export function fileIconAsset(
  name: string,
  kind: "directory" | "file" | "other" = "file",
  open = false,
): ImageAsset {
  if (kind === "directory") return open ? folderOpenDuo : folderDuo;
  if (kind === "other") return fileSymlinkDuo;
  const base = name.split("/").pop()?.toLowerCase() ?? name.toLowerCase();
  const exact = EXACT_FILES[base];
  if (exact) return exact;
  const dot = base.lastIndexOf(".");
  if (dot > 0 && dot + 1 < base.length) {
    const ext = base.slice(dot + 1);
    const byExt = EXTENSIONS[ext];
    if (byExt) return byExt;
  }
  return fileDuo;
}

/** Renders a bundled file-type SVG icon without tinting multicolor artwork. */
export function FileIcon(props: {
  name: string;
  kind?: "directory" | "file" | "other";
  open?: boolean;
  size?: number;
  testID?: string;
}) {
  const size = () => props.size ?? layout.icon;
  return (
    <Image
      testID={props.testID}
      src={fileIconAsset(props.name, props.kind ?? "file", props.open ?? false)}
      style={{
        width: size(),
        height: size(),
        objectFit: "contain",
      }}
    />
  );
}
