/** Whether a path of the host starts at its root: `/srv`, or `C:/work` on Windows. */
export function isAbsolutePath(path: string): boolean {
  return /^(\/|[A-Za-z]:[\\/])/.test(path);
}
