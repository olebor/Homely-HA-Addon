/**
 * Get a value from an object based on a path, or undefined if any part is missing.
 * @example getValueByPath({ a: { b: { c: 1 } } }, 'a.b.c') === 1
 */
export function getValueByPath(obj: unknown, path: string): unknown {
  return path
    .split('.')
    .reduce<unknown>(
      (value, part) => (value as Record<string, unknown> | null)?.[part],
      obj
    );
}
