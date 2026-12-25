interface PuckState {
  config: { components: object };
  getPermissions: () => { insert: boolean };
}
export type ReadPuck = <Selected>(select: (state: PuckState) => Selected) => Selected;

interface PuckHook {
  read: ReadPuck;
}

/** The mock editor has no blocks and nothing may be inserted. */
export const readMockPuck: ReadPuck = (select) =>
  select({ config: { components: {} }, getPermissions: () => ({ insert: false }) });

/**
 * How the editor's modules read Puck's state: from the preload's mock, or from the Puck a test file mounts
 * (`installed-puck.tsx`). They keep the hook they made as they first loaded, for every test file after it, so what it
 * reads can change only here.
 */
export const puckHook: PuckHook = { read: readMockPuck };
