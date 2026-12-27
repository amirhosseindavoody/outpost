/** What an image type is saved as; undefined for anything else. */
export function imageExtension(type: string): string | undefined {
  const name = /^image\/([a-z0-9.+-]+)/i.exec(type.trim())?.[1]?.toLowerCase();
  if (!name) return undefined;
  const known: Record<string, string> = {
    png: "png",
    jpeg: "jpg",
    jpg: "jpg",
    gif: "gif",
    webp: "webp",
    bmp: "bmp",
    "x-bmp": "bmp",
    "x-ms-bmp": "bmp",
    tiff: "tiff",
    avif: "avif",
    "svg+xml": "svg",
  };
  return known[name];
}

/** The folder of a workspace path: empty at the root. */
export function parentFolder(path: string): string {
  return path.slice(0, Math.max(0, path.lastIndexOf("/")));
}

/** The Markdown link to an image that sits beside the file that shows it. */
export function imageLink(imagePath: string): string {
  const name = imagePath.slice(imagePath.lastIndexOf("/") + 1);
  return `![image](${encodeURI(name)})`;
}
