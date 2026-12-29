/** Leave room for a typing pause while keeping long edits visible. */
/** @param {number} elapsed */
export function previewDelay(elapsed) {
  return Math.max(0, Math.min(420, 2400 - elapsed));
}

/** @param {number} failures */
export function pollDelay(failures) {
  return 1500 * 2 ** Math.min(4, failures);
}
