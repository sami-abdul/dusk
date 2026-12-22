/**
 * IDs in the shapes T3 really writes, for test fixtures. Real message and request IDs carry `%3A`
 * and run long: assistant messages up to about 163 characters, user messages up to 563, approval
 * requests 388 to 534, user input requests 66 to 574, and child threads up to 700. A fixture that
 * names a row by a short name gets the same name back in a real shape, the same every time.
 */
export function t3Id(name: string, length: number): string {
  const base = `native-item:msg_${name}%3Atext%3A0`;
  if (base.length > length) throw new Error(`t3Id: ${name} does not fit in ${length} characters`);
  let id = base;
  while (id.length < length) id += '%3Ap'.slice(0, length - id.length);
  return id;
}

/** Lengths chosen for the short names the fixtures use; any other name gets the assistant length. */
const LENGTHS: Record<string, number> = {
  'req-approve': 534,
  'req-question': 574,
  'req-progress': 388,
  'm-run-user': 563,
  'm-reply': 700,
  'm-discard': 574,
  'm-d1': 163,
  'm-d2': 230,
};

/** A short fixture name in a real T3 shape. An ID already in that shape is kept. */
export function shaped(name: string): string {
  if (name.startsWith('native-item:')) return name;
  return t3Id(name, LENGTHS[name] ?? (name.startsWith('req-') ? 574 : name.startsWith('ti-') ? 230 : 163));
}
