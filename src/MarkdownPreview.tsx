import { Clipboard, Image, Scroll, Text, View, cleanup, openUrl, signal } from "nsh";
import { WorkspaceHost } from "outpost-native";
import { Button, TextView, type MarkdownExtension, type TextViewCustomNode } from "nsh/base";
import type { FileLocation } from "./TerminalPane";
import { colors, font, fontSize, radius, space } from "./theme";

export type MarkdownViewMode = "source" | "preview" | "split";

export type MarkdownLinkTarget =
  | { kind: "anchor"; anchor: string }
  | { kind: "external"; url: string }
  | { kind: "unsupported"; url: string }
  | { kind: "outside"; url: string }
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
  const resolved = parsed.path.startsWith("/") ? [] : [...baseParts];
  for (const segment of parsed.path.split("/")) {
    if (!segment || segment === ".") continue;
    if (segment === "..") {
      if (resolved.length === 0) {
        return { kind: "outside", url: trimmed };
      }
      resolved.pop();
    } else {
      resolved.push(segment);
    }
  }

  if (resolved.length === 0) {
    return { kind: "anchor", anchor: anchor ?? "" };
  }

  const path = resolved.join("/");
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

function isDarkColor(color: string): boolean {
  const hex = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!hex) return false;
  const value = parseInt(hex[1]!, 16);
  const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

function drawMermaid(source: string): Promise<MermaidDiagram> {
  let drawn = mermaidDiagrams.get(source);
  if (!drawn) {
    const palette = JSON.stringify({
      dark: isDarkColor(colors.background),
      background: colors.background,
      surface: colors.surface,
      foreground: colors.foreground,
      muted: colors.muted,
      border: colors.border,
      accent: colors.accent,
    });
    drawn = Promise.resolve()
      .then(() => WorkspaceHost.renderMermaid(source, palette))
      .then((json) => JSON.parse(json) as MermaidDiagram);
    mermaidDiagrams.set(source, drawn);
    if (mermaidDiagrams.size > 64) mermaidDiagrams.delete(mermaidDiagrams.keys().next().value!);
  }
  return drawn;
}

function MermaidBlock(props: { diagram: string; monoSize: number; onCopy: (code: string) => void }) {
  const drawn = signal<MermaidDiagram | null>(null);
  const failure = signal<string | null>(null);
  const showSource = signal(false);
  const cardWidth = signal(0);
  // Scale a wide diagram down to the card, to 60% at most; past that it scrolls.
  const fitted = () => {
    const diagram = drawn()!;
    const room = cardWidth() - 2 * space.comfy - 2;
    const scale = room > 0 ? Math.max(MERMAID_MIN_SCALE, Math.min(1, room / diagram.width)) : 1;
    return { width: Math.round(diagram.width * scale), height: Math.round(diagram.height * scale) };
  };
  drawMermaid(props.diagram).then(
    (diagram) => drawn.set(diagram),
    (error) => failure.set(error instanceof Error ? error.message : String(error)),
  );
  const asSource = () => !drawn() || showSource();
  const headerButton = { paddingHorizontal: space.base, paddingVertical: space.tight, borderRadius: radius.base, backgroundColor: colors.selected };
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
            <Button testID="mermaid-toggle-source" onPress={() => showSource.set(!showSource())} style={headerButton}>
              <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>{showSource() ? "Diagram" : "Source"}</Text>
            </Button>
          ) : null}
          <Button testID="mermaid-copy" onPress={() => props.onCopy(props.diagram)} style={headerButton}>
            <Text style={{ color: colors.foreground, fontSize: fontSize.label }}>Copy</Text>
          </Button>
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
        <Scroll horizontal contentStyle={{ padding: space.comfy }}>
          <Image
            testID="mermaid-diagram"
            src={drawn()!.uri}
            accessibilityLabel="Mermaid diagram"
            style={fitted()}
          />
        </Scroll>
      )}
    </View>
  );
}

function renderCustomNode(node: TextViewCustomNode, monoSize: number, onCopyMermaid: (code: string) => void) {
  if (node.name === "mermaid") {
    return <MermaidBlock diagram={node.text ?? ""} monoSize={monoSize} onCopy={onCopyMermaid} />;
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
  onEdit: (next: string) => void;
  onOpenFile: (path: string, location?: FileLocation) => Promise<void>;
  onError: (failure: unknown) => void;
}) {
  const notice = signal("");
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
        props.onError(new Error(`Link escapes workspace root: ${target.url}`));
        break;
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

  const baseSize = () => Math.max(12, Math.min(26, (props.fontSize ?? 13) + 1));
  const monoSize = () => Math.max(11, Math.min(24, props.fontSize ?? 13));

  return (
    <View style={{ flex: 1, minHeight: 0, backgroundColor: colors.background }}>
      <Scroll style={{ flex: 1, minHeight: 0 }} contentStyle={{ padding: space.group, gap: space.comfy }}>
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
          renderCustom={(node) => renderCustomNode(node, monoSize(), copyMermaid)}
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
      </Scroll>
    </View>
  );
}
