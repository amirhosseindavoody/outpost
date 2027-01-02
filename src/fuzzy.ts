/** Whether the letters of `query` come in `value` in their order. */
export function fuzzy(value: string, query: string) {
  const text = value.toLowerCase();
  let offset = 0;
  for (const character of query.toLowerCase()) {
    const found = text.indexOf(character, offset);
    if (found === -1) return false;
    offset = found + character.length;
  }
  return true;
}
