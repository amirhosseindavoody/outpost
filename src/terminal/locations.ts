/** A place in a file, as a program prints it. */
export type FileLocation = { path: string; line?: number; column?: number };

function unwrapOuterDelimiters(raw: string): string {
  let token = raw.trim().replace(/^[<"'`[{]+|[>"'`}]+$/g, "");
  token = token.replace(/^\[(.*)\]$/, "$1").replace(/[,;:]+$/, "");
  if (token.startsWith("(") && token.endsWith(")")) {
    token = token.slice(1, -1);
  } else {
    token = token.replace(/^\(+/, "");
    if (!/\(\d+(?:,\d+)?\)$/.test(token)) {
      token = token.replace(/\)+$/, "");
    }
  }
  token = token.replace(/[\]]+$/, "");
  return token.trim();
}

export function parseTerminalLocation(value: string): FileLocation | undefined {
  let token = unwrapOuterDelimiters(value);
  if (!token) return;

  let path = token;
  let line: number | undefined;
  let column: number | undefined;

  const fragmentMatch = /^(.+?)#L(\d+)(?:C(\d+))?(?:-L\d+(?:C\d+)?)?$/.exec(token);
  const parenMatch = fragmentMatch ? null : /^(.+?)\((\d+)(?:,(\d+))?\)$/.exec(token);
  const colonMatch = fragmentMatch || parenMatch ? null : /^(.+?):(\d+)(?::(\d+))?[:.]?$/.exec(token);

  if (fragmentMatch) {
    path = fragmentMatch[1];
    line = Number(fragmentMatch[2]);
    column = fragmentMatch[3] ? Number(fragmentMatch[3]) : undefined;
  } else if (parenMatch) {
    path = parenMatch[1];
    line = Number(parenMatch[2]);
    column = parenMatch[3] ? Number(parenMatch[3]) : undefined;
  } else if (colonMatch) {
    path = colonMatch[1];
    line = Number(colonMatch[2]);
    column = colonMatch[3] ? Number(colonMatch[3]) : undefined;
  } else if (token !== "." && token !== "..") {
    path = token.replace(/([^.])\.+$/, "$1");
  }

  const fileUri = /^file:\/\/(?:localhost)?(\/.*)$/i.exec(path);
  if (fileUri) path = fileUri[1];
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return;

  if (!path || /[\r\n]/.test(path)) return;
  if ([line, column].some((part) => part !== undefined && (!Number.isSafeInteger(part) || part < 1))) return;
  return { path, line, column };
}

export function terminalLocationAt(text: string, index: number): FileLocation | undefined {
  const pattern =
    /"[^"\r\n]+"(?:\(\d+(?:,\d+)?\)|#L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?|(?::\d+){0,2})|'[^'\r\n]+'(?:\(\d+(?:,\d+)?\)|#L\d+(?:C\d+)?(?:-L\d+(?:C\d+)?)?|(?::\d+){0,2})|[^\s<>"'`]+/g;
  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (index >= start && index < start + match[0].length) {
      const unquoted = match[0].replace(/^(["'])(.*?)\1/, "$2");
      return parseTerminalLocation(unquoted);
    }
  }
}
