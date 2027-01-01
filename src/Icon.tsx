import { Image, type ImageAsset, type ImageStyle, type StyleProp, type ViewStyle } from "nsh";
import { Button, Tooltip, type AccessibilityRole } from "nsh/base";
import { Text, type JSX } from "nsh";
import { rtlLabel } from "./i18n";
import { colors, layout, radius, styles } from "./theme";
import { colorTransition } from "./ui/tokens";

import arrowDown from "../assets/icons/arrow-down.svg";
import arrowLeftRight from "../assets/icons/arrow-left-right.svg";
import arrowUp from "../assets/icons/arrow-up.svg";
import bot from "../assets/icons/bot.svg";
import check from "../assets/icons/check.svg";
import chevronDown from "../assets/icons/chevron-down.svg";
import chevronLeft from "../assets/icons/chevron-left.svg";
import chevronRight from "../assets/icons/chevron-right.svg";
import chevronUp from "../assets/icons/chevron-up.svg";
import chevronsDownUp from "../assets/icons/chevrons-down-up.svg";
import chevronsUpDown from "../assets/icons/chevrons-up-down.svg";
import circleAlert from "../assets/icons/circle-alert.svg";
import code from "../assets/icons/code.svg";
import columns2 from "../assets/icons/columns-2.svg";
import command from "../assets/icons/command.svg";
import copy from "../assets/icons/copy.svg";
import download from "../assets/icons/download.svg";
import ellipsis from "../assets/icons/ellipsis.svg";
import eye from "../assets/icons/eye.svg";
import fileDiff from "../assets/icons/file-diff.svg";
import filePen from "../assets/icons/file-pen.svg";
import filePlus from "../assets/icons/file-plus.svg";
import folderPlus from "../assets/icons/folder-plus.svg";
import fileText from "../assets/icons/file-text.svg";
import files from "../assets/icons/files.svg";
import filter from "../assets/icons/filter.svg";
import folderOpen from "../assets/icons/folder-open.svg";
import gitBranch from "../assets/icons/git-branch.svg";
import gitFork from "../assets/icons/git-fork.svg";
import gitCommitHorizontal from "../assets/icons/git-commit-horizontal.svg";
import history from "../assets/icons/history.svg";
import info from "../assets/icons/info.svg";
import laptop from "../assets/icons/laptop.svg";
import link from "../assets/icons/link.svg";
import list from "../assets/icons/list.svg";
import listChecks from "../assets/icons/list-checks.svg";
import listTree from "../assets/icons/list-tree.svg";
import map from "../assets/icons/map.svg";
import messageCircleQuestion from "../assets/icons/message-circle-question-mark.svg";
import packageIcon from "../assets/icons/package.svg";
import layers from "../assets/icons/layers.svg";
import panelRight from "../assets/icons/panel-right.svg";
import panelLeft from "../assets/icons/panel-left.svg";
import pencil from "../assets/icons/pencil.svg";
import pinOff from "../assets/icons/pin-off.svg";
import pictureInPicture from "../assets/icons/picture-in-picture-2.svg";
import pin from "../assets/icons/pin.svg";
import plus from "../assets/icons/plus.svg";
import refreshCw from "../assets/icons/refresh-cw.svg";
import rotateCcw from "../assets/icons/rotate-ccw.svg";
import rows2 from "../assets/icons/rows-2.svg";
import save from "../assets/icons/save.svg";
import search from "../assets/icons/search.svg";
import server from "../assets/icons/server.svg";
import settings from "../assets/icons/settings.svg";
import slidersHorizontal from "../assets/icons/sliders-horizontal.svg";
import sparkles from "../assets/icons/sparkles.svg";
import terminal from "../assets/icons/terminal.svg";
import trash2 from "../assets/icons/trash-2.svg";
import triangleAlert from "../assets/icons/triangle-alert.svg";
import shieldAlert from "../assets/icons/shield-alert.svg";
import upload from "../assets/icons/upload.svg";
import wifiOff from "../assets/icons/wifi-off.svg";
import wifi from "../assets/icons/wifi.svg";
import wrapText from "../assets/icons/wrap-text.svg";
import x from "../assets/icons/x.svg";
import externalLink from "../assets/icons/external-link.svg";
import square from "../assets/icons/square.svg";
import minus from "../assets/icons/minus.svg";
import panelBottom from "../assets/icons/panel-bottom.svg";
import circleX from "../assets/icons/circle-x.svg";
import bell from "../assets/icons/bell.svg";
import braces from "../assets/icons/braces.svg";
import pause from "../assets/icons/pause.svg";
import play from "../assets/icons/play.svg";
import replace from "../assets/icons/replace.svg";
import replaceAll from "../assets/icons/replace-all.svg";
import textSelect from "../assets/icons/text-select.svg";
import checkCheck from "../assets/icons/check-check.svg";
import clock from "../assets/icons/clock.svg";
import image from "../assets/icons/image.svg";
import folder from "../assets/icons/folder.svg";
import undo2 from "../assets/icons/undo-2.svg";
import quote from "../assets/icons/quote.svg";
import logIn from "../assets/icons/log-in.svg";
import cornerDownLeft from "../assets/icons/corner-down-left.svg";
import atSign from "../assets/icons/at-sign.svg";
import globe from "../assets/icons/globe.svg";
import { px } from "./uiScale";

export const ICONS = {
  "arrow-down": arrowDown,
  "arrow-left-right": arrowLeftRight,
  "arrow-up": arrowUp,
  bot,
  check,
  "chevron-down": chevronDown,
  "chevron-left": chevronLeft,
  "chevron-right": chevronRight,
  "chevron-up": chevronUp,
  "chevrons-down-up": chevronsDownUp,
  "chevrons-up-down": chevronsUpDown,
  "circle-alert": circleAlert,
  code,
  "columns-2": columns2,
  command,
  copy,
  download,
  ellipsis,
  eye,
  "file-diff": fileDiff,
  "file-pen": filePen,
  "file-plus": filePlus,
  "folder-plus": folderPlus,
  "file-text": fileText,
  files,
  filter,
  "folder-open": folderOpen,
  "git-branch": gitBranch,
  "git-fork": gitFork,
  "git-commit-horizontal": gitCommitHorizontal,
  history,
  info,
  laptop,
  link,
  list,
  "list-checks": listChecks,
  "list-tree": listTree,
  map,
  "message-circle-question-mark": messageCircleQuestion,
  package: packageIcon,
  layers,
  "panel-right": panelRight,
  "panel-left": panelLeft,
  pencil,
  pin,
  "pin-off": pinOff,
  minus,
  "picture-in-picture": pictureInPicture,
  plus,
  "refresh-cw": refreshCw,
  "rotate-ccw": rotateCcw,
  "rows-2": rows2,
  save,
  search,
  server,
  settings,
  "sliders-horizontal": slidersHorizontal,
  sparkles,
  terminal,
  "trash-2": trash2,
  "triangle-alert": triangleAlert,
  "shield-alert": shieldAlert,
  upload,
  wifi,
  "wifi-off": wifiOff,
  "wrap-text": wrapText,
  x,
  "external-link": externalLink,
  square,
  "panel-bottom": panelBottom,
  "circle-x": circleX,
  bell,
  braces,
  pause,
  play,
  replace,
  "replace-all": replaceAll,
  "text-select": textSelect,
  "check-check": checkCheck,
  clock,
  image,
  folder,
  "undo-2": undo2,
  quote,
  "log-in": logIn,
  "corner-down-left": cornerDownLeft,
  "at-sign": atSign,
  globe,
} satisfies Record<string, ImageAsset>;

export type IconName = keyof typeof ICONS;

/** Renders a tinted monochrome SVG icon from the bundled Lucide set. */
export function Icon(props: {
  name: IconName;
  size?: number;
  color?: string;
  testID?: string;
  style?: StyleProp<ImageStyle>;
}) {
  const size = () => props.size ?? layout.icon;
  return (
    <Image
      testID={props.testID}
      src={ICONS[props.name]}
      style={[
        {
          width: size(),
          height: size(),
          tintColor: props.color ?? colors.muted,
          objectFit: "contain",
        },
        props.style,
      ]}
    />
  );
}

/** Compact icon button with accessible label, tooltip, and Athas hover/selected states. */
export function IconButton(props: {
  icon: IconName;
  label: string;
  /** What shows on hover: the label when left out, nothing when empty. */
  tooltip?: string;
  tooltipPlacement?: "top" | "bottom" | "left" | "right";
  size?: number;
  iconSize?: number;
  color?: string;
  selected?: boolean;
  disabled?: boolean;
  testID?: string;
  role?: AccessibilityRole | null;
  hitSlop?: number;
  hasPopup?: boolean;
  expanded?: boolean | null;
  onPress?: () => void;
  style?: StyleProp<ViewStyle>;
  hoverStyle?: StyleProp<ViewStyle>;
  selectedStyle?: StyleProp<ViewStyle>;
  /** Shows only while the pointer or the keyboard is on the row (a `class="group"` view) it sits in. */
  onRowHover?: boolean;
  children?: JSX.Element;
}) {
  const boxSize = () => props.size ?? layout.controlSm;
  const iconSize = () => props.iconSize ?? Math.min(layout.icon, Math.max(layout.iconXs, boxSize() - 8));
  const iconColor = () => {
    if (props.color) return props.color;
    if (props.disabled) return colors.subtle;
    return props.selected ? colors.foreground : colors.muted;
  };
  return (
    <Button
      testID={props.testID}
      class={props.onRowHover ? "opacity-0 group-hover:opacity-100 focus-visible:opacity-100" : undefined}
      accessibilityLabel={props.label}
      role={props.role}
      selected={props.selected}
      disabled={props.disabled}
      hasPopup={props.hasPopup}
      expanded={props.expanded}
      hitSlop={props.hitSlop}
      onPress={props.onPress}
      tooltip={props.tooltip === "" ? undefined :
        <Tooltip placement={props.tooltipPlacement ?? "bottom"} offset={px(4)} style={styles.tooltip}>
          <Text style={{ ...styles.tooltipText, ...rtlLabel }}>{props.tooltip ?? props.label}</Text>
        </Tooltip>
      }
      style={[
        {
          width: boxSize(),
          height: boxSize(),
          borderRadius: radius.base,
          alignItems: "center",
          justifyContent: "center",
          ...colorTransition(),
        },
        props.style,
      ]}
      hoverStyle={[{ backgroundColor: colors.accent }, props.hoverStyle]}
      activeStyle={{ backgroundColor: colors.selected }}
      selectedStyle={[{ backgroundColor: colors.selected }, props.selectedStyle]}
      disabledStyle={{ opacity: 0.45 }}
    >
      <Icon name={props.icon} size={iconSize()} color={iconColor()} />
      {props.children}
    </Button>
  );
}
