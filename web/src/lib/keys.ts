/** Apple's computers and tablets have ⌘. Ctrl takes its place on every other one, and works on both. */
const hasCommand = () => typeof navigator !== 'undefined' && /^(Mac|iP)/.test(navigator.platform);

/** Keys to press together as this computer names them: "⌘K" or "Ctrl+K". */
export const keysHere = (keys: string): string => (hasCommand() ? keys : keys.replace('⌘', 'Ctrl+'));
