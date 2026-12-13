// The keys each bound editor holds for a body on its way back; they exist nowhere else.
export const heldKeyLists = new Set<string[]>();
// Per bound editor: whether it holds a stale Source fix to copy, which exists nowhere else.
export const heldFixes = new Set<() => boolean>();

/** Some editor holds typed keys for a body not back yet, or a stale Source fix to copy; a leave guard counts them. */
export function hasHeldWork(): boolean {
  return [...heldKeyLists].some((keys) => keys.length > 0) || [...heldFixes].some((holds) => holds());
}
