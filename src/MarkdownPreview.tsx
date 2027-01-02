import { isAbsolutePath } from "./absolutePath";
import { Clipboard, Image, Scroll, Text, View, cleanup, effect, openUrl, signal } from "nsh";
import { WindowHost } from "outpost-native";
import { TextView, type MarkdownExtension, type TextViewCustomNode } from "nsh/base";
import type { FileLocation } from "./terminal/locations";
import { fsImage, fsStat, type FileStat } from "./blocks/fs";
import { IconButton } from "./Icon";
import { contentScale, px, textPx, uiScale } from "./uiScale";
import { PictureOverlay, type Picture } from "./markdown/PictureOverlay";
import { SizedPage } from "./markdown/pageWidth";
import { t } from "./i18n";
import { KeyScroll } from "./vim/places";
import { colors, font, fontSize, layout, radius, space } from "./theme";
import { isDarkColor } from "./themes";
import { useHost } from "./host";

export type MarkdownViewMode = "source" | "preview" | "split";

export type MarkdownLinkTarget =
  | { kind: "anchor"; anchor: string }
  | { kind: "external"; url: string }
  | { kind: "unsupported"; url: string }
  /** Above the folder that the document's path starts from; `path` begins with `../`. */
  | { kind: "outside"; url: string; path: string; location?: FileLocation }
  | { kind: "workspace"; path: string; location?: FileLocation; anchor?: string };

const MARKDOWN_EXTENSIONS: MarkdownExtension[] = [
  { name: "mermaid", language: "mermaid" },
];

export function isMarkdownFile(path: string | null | undefined): boolean {
  return Boolean(path && /\.(md|markdown|mdx)$/i.test(path));
}

type LineCol = { line: number; column?: number };

function parseLineSuffix(raw: string): { path: string; location?: LineCol } {
  const match = /^(.*?):(\d+)(?::(\d+))?$/.exec(raw);
  if (!match || !match[1]) return { path: raw };
  const line = Number(match[2]);
  const column = match[3] ? Number(match[3]) : undefined;
  return Number.isFinite(line) && line >= 1
    ? { path: match[1], location: { line, column: column && Number.isFinite(column) && column >= 1 ? column : undefined } }
    : { path: raw };
}

function parseAnchorLine(anchor: string): LineCol | undefined {
  const match = /^L(\d+)(?:C(\d+))?$/i.exec(anchor);
  if (!match) return undefined;
  const line = Number(match[1]);
  const column = match[2] ? Number(match[2]) : undefined;
  return Number.isFinite(line) && line >= 1
    ? { line, column: column && Number.isFinite(column) && column >= 1 ? column : undefined }
    : undefined;
}

export function resolveMarkdownTarget(currentFile: string, rawUrl: string): MarkdownLinkTarget {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("#")) {
    return { kind: "anchor", anchor: trimmed.slice(1) };
  }

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(trimmed);
  if (schemeMatch) {
    const scheme = schemeMatch[1]!.toLowerCase();
    if (scheme === "http" || scheme === "https" || scheme === "mailto") {
      return { kind: "external", url: trimmed };
    }
    return { kind: "unsupported", url: trimmed };
  }

  const hashIndex = trimmed.indexOf("#");
  const withoutHash = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  const anchor = hashIndex >= 0 ? trimmed.slice(hashIndex + 1) : undefined;
  const queryIndex = withoutHash.indexOf("?");
  const rawPath = queryIndex >= 0 ? withoutHash.slice(0, queryIndex) : withoutHash;

  let decodedPath = rawPath;
  try {
    decodedPath = decodeURIComponent(rawPath);
  } catch {
    decodedPath = rawPath;
  }

  const parsed = parseLineSuffix(decodedPath);
  const lineCol = parsed.location ?? (anchor ? parseAnchorLine(anchor) : undefined);

  const baseParts = currentFile.split("/").slice(0, -1).filter(Boolean);
  // A file outside the workspace has a full path, and so have its links.
  const top = isAbsolutePath(currentFile) && currentFile.startsWith("/") ? "/" : "";
  const resolved = parsed.path.startsWith("/") ? [] : [...baseParts];
  let above = "";
  for (const segment of parsed.path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length > 0) resolved.pop();
      else if (!top) above += "../";
    } else {
      resolved.push(segment);
    }
  }

  if (resolved.length === 0) {
    return { kind: "anchor", anchor: anchor ?? "" };
  }

  const path = (top || above) + resolved.join("/");
  if (above) return { kind: "outside", url: trimmed, path, location: lineCol ? { path, ...lineCol } : undefined };
  return {
    kind: "workspace",
    path,
    location: lineCol ? { path, ...lineCol } : undefined,
    anchor,
  };
}

export function toggleMarkdownTask(source: string, taskIndex: number, checked: boolean): string {
  if (taskIndex < 0) return source;
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.split(/\r?\n/);
  let current = 0;
  let fence: { marker: "`" | "~"; count: number } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const seq = fenceMatch[1]!;
      const marker = seq[0] as "`" | "~";
      if (!fence) {
        fence = { marker, count: seq.length };
        continue;
      }
      if (fence.marker === marker && seq.length >= fence.count && /^\s*(?:`{3,}|~{3,})\s*$/.test(line)) {
        fence = null;
        continue;
      }
    }
    if (fence) continue;

    const taskMatch = /^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\](?:\s|$).*)$/.exec(line);
    if (!taskMatch) continue;
    if (current === taskIndex) {
      lines[i] = `${taskMatch[1]}${checked ? "x" : " "}${taskMatch[3]}`;
      return lines.join(eol);
    }
    current++;
  }
  return source;
}

type MermaidDiagram = { uri: string; width: number; height: number };

const MERMAID_MIN_SCALE = 0.6;

// Drawn diagrams by source, so an edit elsewhere in the file does not draw them again.
const mermaidDiagrams = new Map<string, Promise<MermaidDiagram>>();

function drawMermaid(source: string): Promise<MermaidDiagram> {
  let drawn = mermaidDiagrams.get(source);
  if (!drawn) {
    const palette = JSON.stringify({
      dark: isDarkColor(colors.background) ?? false,
      background: colors.background,
      surface: colors.surface,
      foreground: colors.foreground,
      muted: colors.muted,
      border: colors.border,
      accent: colors.accent,
    });
    drawn = Promise.resolve()
      .then(() => WindowHost.renderMermaid(source, palette))
      .then((json) => JSON.parse(json) as MermaidDiagram);
    mermaidDiagrams.set(source, drawn);
    if (mermaidDiagrams.size > 64) mermaidDiagrams.delete(mermaidDiagrams.keys().next().value!);
  }
  return drawn;
}

/** How much larger than its own size a page draws a figure: what its text grows by. */
const figureScale = () => contentScale() * uiScale();

function MermaidBlock(props: { diagram: string; monoSize: number; onCopy: (code: string) => void; onPicture: (picture: Picture) => void }) {
  const drawn = signal<MermaidDiagram | null>(null);
  const failure = signal<string | null>(null);
  const showSource = signal(false);
  const cardWidth = signal(0);
  // Scale a wide diagram down to the card, to 60% at most; past that it scrolls.
  const fitted = () => {
    const diagram = drawn()!;
    const room = cardWidth() - 2 * space.comfy - 2;
    const own = figureScale();
    const scale = room > 0 ? Math.max(Math.min(MERMAID_MIN_SCALE, own), Math.min(own, room / diagram.width)) : own;
    return { width: Math.round(diagram.width * scale), height: Math.round(diagram.height * scale) };
  };
  drawMermaid(props.diagram).then(
    (diagram) => drawn.set(diagram),
    (error) => failure.set(error instanceof Error ? error.message : String(error)),
  );
  const asSource = () => !drawn() || showSource();
  return (
    <View testID={drawn() ? "mermaid-card" : "mermaid-fallback"} onLayout={({ bounds }) => cardWidth.set(bounds.size.width)} style={{
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: radius.md,
      backgroundColor: colors.surface,
      overflow: "hidden",
    }}>
      <View style={{
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: space.comfy,
        paddingVertical: space.cozy,
        backgroundColor: colors.accent,
        borderBottomWidth: 1,
        borderColor: colors.border,
        gap: space.base,
      }}>
        <View style={{ flexDirection: "row", alignItems: "center", gap: space.base, flex: 1, minWidth: 0 }}>
          <Text style={{ color: colors.foreground, fontSize: fontSize.sm, fontWeight: 600 }}>Mermaid diagram</Text>
          {failure() ? (
            <Text testID="mermaid-error" class="truncate" style={{ color: colors.muted, fontSize: fontSize.label, flex: 1, minWidth: 0 }}>
              {"Showing source: " + failure()}
            </Text>
          ) : !drawn() ? (
            <Text style={{ color: colors.muted, fontSize: fontSize.label }}>Drawing…</Text>
          ) : null}
        </View>
        <View style={{ flexDirection: "row", gap: space.snug }}>
          {drawn() ? (
            <IconButton testID="mermaid-toggle-source" icon="code" label={showSource() ? t("preview.showDiagram") : t("preview.showSource")} selected={showSource()}
              size={layout.controlXs} iconSize={layout.iconSm} onPress={() => showSource.set(!showSource())} />
          ) : null}
          <IconButton testID="mermaid-copy" icon="copy" label={t("preview.copySource")} size={layout.controlXs} iconSize={layout.iconSm} onPress={() => props.onCopy(props.diagram)} />
        </View>
      </View>
      {asSource() ? (
        <Scroll horizontal contentStyle={{ padding: space.comfy }}>
          <View selectable>
            <Text testID="mermaid-source" style={{ fontFamily: font.mono, fontSize: props.monoSize, lineHeight: Math.round(props.monoSize * 1.45), color: colors.codeText }}>
              {props.diagram}
            </Text>
          </View>
        </Scroll>
      ) : (
        <Scroll horizontal contentStyle={{ padding: space.comfy, flexDirection: "row", minWidth: Math.max(0, cardWidth() - 2 - 2 * space.comfy), justifyContent: "center" }}>
          <View testID="mermaid-open" role="imagebutton" accessibilityLabel={t("preview.enlarge")} style={{ cursor: "zoom-in" }}
            onPress={() => props.onPicture({ ...drawn()!, name: "Mermaid" })}>
            <Image
              testID="mermaid-diagram"
              src={drawn()!.uri}
              accessibilityLabel="Mermaid diagram"
              style={fitted()}
            />
          </View>
        </Scroll>
      )}
    </View>
  );
}

type LoadedImage = { uri: string; width: number; height: number };

/**
 * The workspace images of one preview. nsh loads only web and `data:`
 * addresses, so these come through the daemon, from the host that has the
 * file. Each is kept, so an edit elsewhere in the text doesn't fetch it again,
 * and read again only when the file has changed.
 */
function workspaceImages() {
  const workspaceHost = useHost();
  const kept = new Map<string, { stat: string; image: LoadedImage }>();
  const stamp = (stat: FileStat) => `${stat.size}:${stat.modified_ms ?? ""}`;
  let queue: Promise<unknown> = Promise.resolve();

  async function read(path: string): Promise<LoadedImage> {
    const stat = await fsStat(workspaceHost, path);
    const before = kept.get(path);
    if (before?.stat === stamp(stat)) return before.image;
    if (stat.content !== "image") throw new Error(`${path} is not an image`);
    const view = await fsImage(workspaceHost, path, stat.mime ?? "image/png");
    const size = view.width && view.height ? { width: view.width, height: view.height } : await Image.getSize(view.uri);
    const image = { uri: view.uri, width: size.width, height: size.height };
    kept.set(path, { stat: stamp(stat), image });
    return image;
  }

  return {
    kept: (path: string) => kept.get(path)?.image ?? null,
    /** One at a time, so that many images don't hold up the rest of the window on a slow connection. */
    load(path: string): Promise<LoadedImage> {
      const loading = queue.then(() => read(path));
      queue = loading.catch(() => undefined);
      return loading;
    },
  };
}

async function loadWebImage(uri: string): Promise<LoadedImage> {
  if (!/^(https?:|data:image\/)/i.test(uri)) throw new Error("This image is not in the workspace or on the web");
  const { width, height } = await Image.getSize(uri);
  return { uri, width, height };
}

/** What the text says of an image: `<img width height>` give points or a share of the text's width. */
type MarkdownImageNode = { src: string; alt?: string; width?: number | string; height?: number | string };

/** Whether a link leads to a picture, as around one that is shown small: it opens like the picture itself. */
export function linksToPicture(url: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|avif|bmp)([?#].*)?$/i.test(url.trim());
}

/** The size an image is shown at: what the text asks for, else its own, times `scale`. The height follows the width. */
export function markdownImageSize(
  node: Pick<MarkdownImageNode, "width" | "height">,
  natural: { width: number; height: number },
  scale = 1,
): { width: number | `${number}%`; aspectRatio: number } {
  const points = (length: number | string | undefined) => typeof length === "number" && length > 0 ? length : undefined;
  const [width, height] = [points(node.width), points(node.height)];
  const own = natural.width > 0 && natural.height > 0 ? natural.width / natural.height : 1;
  const aspectRatio = width && height ? width / height : own;
  if (typeof node.width === "string" && /^\d+(\.\d+)?%$/.test(node.width)) return { width: node.width as `${number}%`, aspectRatio };
  return { width: Math.round((width ?? (height ? height * aspectRatio : natural.width)) * scale), aspectRatio };
}

function MarkdownImage(props: {
  /** The Markdown file, which a relative address starts from. */
  path: string;
  image: MarkdownImageNode;
  images: ReturnType<typeof workspaceImages>;
  /** Each change looks at the file again. */
  shown: boolean;
  /** Shows it large. Left out for one in a link to somewhere else, which the press follows. */
  onPicture?: (picture: Picture) => void;
}) {
  const target = () => resolveMarkdownTarget(props.path, props.image.src);
  const start = target();
  const loaded = signal<LoadedImage | null>(start.kind === "workspace" ? props.images.kept(start.path) : null);
  effect(() => {
    void props.shown;
    const to = target();
    let current = true;
    cleanup(() => { current = false; });
    const show = (image: LoadedImage | null) => { if (current) loaded.set(image); };
    const loading = to.kind === "workspace" ? props.images.load(to.path) : loadWebImage(props.image.src.trim());
    loading.then(show, () => show(null));
  });
  const size = () => markdownImageSize(props.image, loaded()!, figureScale());
  const name = () => props.image.alt || props.image.src.split("/").at(-1) || "";
  return (
    // One that stands alone gets the whole width here, so this puts it in the middle.
    <View testID="markdown-image" style={{ maxWidth: "100%", alignItems: "center" }}>
      {loaded() ? (
        <View
          testID={props.onPicture ? "markdown-image-open" : "markdown-image-box"}
          role={props.onPicture ? "imagebutton" : undefined}
          accessibilityLabel={props.onPicture ? `${t("preview.enlarge")}: ${name()}` : undefined}
          onPress={props.onPicture && (() => props.onPicture!({ ...loaded()!, name: name() }))}
          style={{ width: size().width, maxWidth: "100%", cursor: props.onPicture ? "zoom-in" : undefined }}
        >
          <Image
            testID="markdown-image-shown"
            src={loaded()!.uri}
            accessibilityLabel={props.image.alt ?? ""}
            onError={() => loaded.set(null)}
            style={{ width: "100%", aspectRatio: size().aspectRatio, objectFit: "contain", borderRadius: radius.base }}
          />
        </View>
      ) : (
        <Text testID="markdown-image-alt" style={{ color: colors.muted }}>{props.image.alt || props.image.src}</Text>
      )}
    </View>
  );
}

function renderCustomNode(node: TextViewCustomNode, monoSize: number, onCopyMermaid: (code: string) => void, onPicture: (picture: Picture) => void) {
  if (node.name === "mermaid") {
    return <MermaidBlock diagram={node.text ?? ""} monoSize={monoSize} onCopy={onCopyMermaid} onPicture={onPicture} />;
  }

  if (node.children?.length) {
    return (
      <View style={{ borderLeftWidth: 2, borderColor: colors.border, paddingLeft: space.comfy }}>
        <TextView document={{ blocks: node.children }} />
      </View>
    );
  }

  return (
    <View selectable>
      <Text style={{ fontFamily: font.mono, fontSize: monoSize, color: colors.codeText }}>
        {node.text ?? ""}
      </Text>
    </View>
  );
}

export function MarkdownPreview(props: {
  testID?: string;
  path: string;
  markdown: string;
  fontSize?: number;
  /** Whether its tab is the one shown. Coming back to it looks at the images' files again. */
  shown?: boolean;
  /** Whether the width of its text can be dragged. */
  sized?: boolean;
  onEdit: (next: string) => void;
  onOpenFile: (path: string, location?: FileLocation) => Promise<void>;
  onError: (failure: unknown) => void;
}) {
  const notice = signal("");
  const large = signal<Picture | null>(null);
  const images = workspaceImages();
  let noticeTimer: number | undefined;
  let disposed = false;

  cleanup(() => {
    disposed = true;
    clearTimeout(noticeTimer);
  });

  function showNotice(message: string) {
    clearTimeout(noticeTimer);
    notice.set(message);
    noticeTimer = setTimeout(() => {
      if (!disposed) notice.set("");
    }, 2500);
  }

  function handleLinkPress(url: string) {
    const target = resolveMarkdownTarget(props.path, url);
    switch (target.kind) {
      case "anchor":
        showNotice(target.anchor ? `Anchor: #${target.anchor}` : "Top of document");
        break;
      case "external":
        void openUrl(target.url).catch(props.onError);
        break;
      case "unsupported":
        props.onError(new Error(`Unsupported link scheme: ${target.url}`));
        break;
      case "outside":
      case "workspace":
        void props.onOpenFile(target.path, target.location).catch(props.onError);
        break;
    }
  }

  function copyMermaid(code: string) {
    void Clipboard.writeText(code)
      .then(() => showNotice("Copied Mermaid source"))
      .catch(props.onError);
  }

  const own = () => props.fontSize ?? textPx(13) * contentScale();
  const baseSize = () => Math.max(9, own() + 1);
  const monoSize = () => Math.max(8, own());

  const page = (margin: () => number) => (
      <KeyScroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ paddingVertical: space.group, paddingHorizontal: margin(), gap: space.comfy }}>
        {notice() ? (
          <View testID="markdown-notice" style={{
            paddingHorizontal: space.comfy,
            paddingVertical: space.cozy,
            borderRadius: radius.base,
            backgroundColor: colors.accent,
            borderWidth: 1,
            borderColor: colors.border,
          }}>
            <Text style={{ color: colors.muted, fontSize: fontSize.sm }}>{notice()}</Text>
          </View>
        ) : null}
        <TextView
          testID={props.testID ?? "markdown-preview"}
          markdown={props.markdown}
          selectable
          links="report"
          extensions={MARKDOWN_EXTENSIONS}
          codeBlockActions={[{ id: "copy", label: "Copy code" }]}
          renderCustom={(node) => renderCustomNode(node, monoSize(), copyMermaid, large.set)}
          renderImage={(image, { link }) => <MarkdownImage path={props.path} image={image} images={images} shown={props.shown ?? true}
            onPicture={!link || linksToPicture(link.url) ? large.set : undefined} />}
          onLinkPress={({ url }) => handleLinkPress(url)}
          onTaskPress={({ index, checked }) => props.onEdit(toggleMarkdownTask(props.markdown, index, checked))}
          styles={{
            root: { color: colors.foreground, fontSize: baseSize(), lineHeight: Math.round(baseSize() * 1.6), gap: space.comfy },
            heading: { color: colors.foreground, fontWeight: 700, marginTop: space.cozy },
            heading1: { fontSize: Math.round(baseSize() * 1.6), lineHeight: Math.round(baseSize() * 1.9) },
            heading2: { fontSize: Math.round(baseSize() * 1.35), lineHeight: Math.round(baseSize() * 1.65) },
            heading3: { fontSize: Math.round(baseSize() * 1.15), lineHeight: Math.round(baseSize() * 1.45) },
            link: { color: colors.primary },
            code: { fontFamily: font.mono, fontSize: monoSize(), backgroundColor: colors.accent, color: colors.codeText },
            codeBlock: { backgroundColor: colors.surface, borderColor: colors.border, borderWidth: 1, borderRadius: radius.md },
            codeBlockCode: { fontFamily: font.mono, fontSize: monoSize(), color: colors.codeText, padding: space.comfy },
            blockquote: { borderLeftWidth: 3, borderColor: colors.border, paddingLeft: space.section, color: colors.muted },
            table: { borderColor: colors.border },
            tableHead: { backgroundColor: colors.surface },
            tableHeaderCell: { color: colors.foreground, fontWeight: 600, padding: space.base },
            tableCell: { padding: space.base, borderColor: colors.border },
            rule: { borderColor: colors.border },
          }}
        />
      </KeyScroll>
  );

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      {props.sized ? <SizedPage>{page}</SizedPage> : page(() => space.group)}
      <If when={large()}>
        <PictureOverlay picture={large()!} onClose={() => large.set(null)} />
      </If>
    </View>
  );
}
