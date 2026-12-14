import { WorkspaceHost } from "outpost-native";
import { readThemeSources, resolveThemeColors } from "./themes";
import geistFamily from "../assets/fonts/Geist-Regular.ttf";
import "../assets/fonts/Geist-Medium.ttf";
import "../assets/fonts/Geist-SemiBold.ttf";
import "../assets/fonts/Geist-Bold.ttf";
import "../assets/fonts/Geist-Italic.ttf";
import geistMonoFamily from "../assets/fonts/GeistMono-Regular.ttf";
import "../assets/fonts/GeistMono-Bold.ttf";

export const lightColors = {
  background: "#ffffff",
  surface: "#f8f8fa",
  elevated: "#ffffff",
  accent: "#f0f0f3",
  selected: "#e6e7ec",
  border: "#e4e5e9",
  foreground: "#282a30",
  muted: "#555962",
  subtle: "#6f737b",
  primary: "#416fd2",
  selection: "rgba(65, 111, 210, 0.18)",
  destructive: "#c0392f",
  success: "#1b7f55",
  warning: "#8f5a12",
  info: "#1667c9",
  codeText: "#282a30",
  destructiveBg: "rgba(192, 57, 47, 0.10)",
  warningBg: "rgba(143, 90, 18, 0.12)",
  primaryBg: "rgba(65, 111, 210, 0.12)",
  git: {
    modified: "#8f5a12",
    modifiedStaged: "#a66c18",
    added: "#1b7f55",
    deleted: "#c0392f",
    untracked: "#1667c9",
    renamed: "#6b4ec7",
  },
};

export const darkColors = {
  background: "#0f1011",
  surface: "#08090a",
  elevated: "#141518",
  accent: "#1a1b1e",
  selected: "#26282d",
  border: "#23252a",
  foreground: "#f7f8f8",
  muted: "#8a8f98",
  subtle: "#787d86",
  primary: "#638fee",
  selection: "rgba(99, 143, 238, 0.32)",
  destructive: "#eb5757",
  success: "#4cb782",
  warning: "#f2c94c",
  info: "#4ea7fc",
  codeText: "#d6d9e0",
  destructiveBg: "rgba(235, 87, 87, 0.14)",
  warningBg: "rgba(242, 201, 76, 0.14)",
  primaryBg: "rgba(99, 143, 238, 0.16)",
  git: {
    modified: "#f2c94c",
    modifiedStaged: "#f7d978",
    added: "#4cb782",
    deleted: "#eb5757",
    untracked: "#4ea7fc",
    renamed: "#b59aff",
  },
};
function loadColors(): typeof lightColors {
  try {
    const saved = WorkspaceHost.clientTheme();
    const files = readThemeSources(WorkspaceHost.themeFiles());
    return resolveThemeColors(typeof saved === "string" ? saved : "", files, lightColors, darkColors);
  } catch {
    return lightColors;
  }
}

/** The active palette, resolved once at startup. Light is the default. */
export const colors: typeof lightColors = loadColors();

/** Maps a Git short status code to its Athas Dark semantic color. */
export function gitStatusColor(status: string, staged = false): string {
  if (status === "M") return staged ? colors.git.modifiedStaged : colors.git.modified;
  if (status === "D" || status === "U") return colors.git.deleted;
  if (status === "R" || status === "C") return colors.git.renamed;
  if (status === "?") return colors.git.untracked;
  return colors.git.added;
}

export const space = {
  0: 0,
  hair: 1,
  tight: 2,
  snug: 4,
  cozy: 6,
  base: 8,
  comfy: 10,
  section: 12,
  group: 16,
  page: 20,
  wide: 24,
  broad: 32,
} as const;

export const radius = {
  sm: 2,
  base: 4,
  md: 6,
  lg: 8,
} as const;

export const font = {
  ui: `${geistFamily}, Inter, sans-serif`,
  mono: `${geistMonoFamily}, JetBrains Mono, monospace`,
} as const;

export const fontSize = {
  label: 11,
  sm: 12,
  base: 13,
  lg: 15,
  title: 18,
} as const;

export const layout = {
  iconXs: 12,
  iconSm: 14,
  icon: 16,
  activityIcon: 18,
  activityBarWidth: 42,
  sidebarWidth: 248,
  topBarHeight: 38,
  sidebarHeaderHeight: 32,
  tabBarHeight: 34,
  statusBarHeight: 22,
  treeRowHeight: 22,
  controlXs: 20,
  controlSm: 24,
  controlMd: 28,
  controlLg: 32,
  paletteWidth: 600,
} as const;

export const styles = {
  tooltip: {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: space.base,
    paddingVertical: space.snug,
    boxShadow: "0 4px 12px rgba(0, 0, 0, 0.14)",
  },
  tooltipText: {
    color: colors.foreground,
    fontSize: fontSize.sm,
  },
  popover: {
    backgroundColor: colors.elevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: space.cozy,
    gap: space.cozy,
    boxShadow: "0 6px 18px rgba(0, 0, 0, 0.16)",
  },
  input: {
    color: colors.foreground,
    fontSize: fontSize.base,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.base,
    paddingHorizontal: space.base,
    paddingVertical: space.cozy,
  },
  compactInput: {
    color: colors.foreground,
    fontSize: fontSize.sm,
    backgroundColor: colors.background,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.base,
    paddingHorizontal: space.cozy,
    paddingVertical: space.snug,
  },
  iconButton: {
    width: layout.controlSm,
    height: layout.controlSm,
    borderRadius: radius.base,
    alignItems: "center",
    justifyContent: "center",
  },
  pillButton: {
    paddingHorizontal: space.base,
    paddingVertical: space.snug,
    borderRadius: radius.base,
  },
} as const;
