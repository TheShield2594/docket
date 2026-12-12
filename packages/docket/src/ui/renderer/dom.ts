/**
 * Element IDs for answers. Error keys from the engine (`email`,
 * `dependents[0].dep_school`, `dependents[1]`) map to the ID of the control the
 * error summary links to.
 */
export function domId(key: string): string {
  return `dk-${key.replace(/\[(\d+)\]\.?/g, "-$1-").replace(/\./g, "-").replace(/-+$/, "")}`;
}

/** The error key for a slot, matching the engine's `AnswerError.key`. */
export function errorKey(fieldId: string, group?: string, rowIndex?: number): string {
  return group === undefined ? fieldId : `${group}[${rowIndex}].${fieldId}`;
}
