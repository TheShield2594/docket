/** Putting things in an order people choose, changing as few of them as possible. Pure. */

/** The room left between two neighbours to start with. */
export const ORDER_STEP = 1024;
/** Closer than this, and there's soon no number left between them. */
const CLOSEST = 1e-6;

export interface Placed {
  id: string;
  position: number;
}

/**
 * The positions to write so that `id` comes just before `beforeId`, or last without one.
 * Usually that's one; when its neighbours are too close it's everything after them too.
 * `items` are in order, and may have `id` among them.
 */
export function placeBefore(items: readonly Placed[], id: string, beforeId: string | null): Placed[] {
  const rest = items.filter((x) => x.id !== id);
  const found = beforeId === null ? -1 : rest.findIndex((x) => x.id === beforeId);
  const at = found < 0 ? rest.length : found;
  const prev = rest[at - 1]?.position;
  const next = rest[at]?.position;
  if (next === undefined) return [{ id, position: (prev ?? 0) + ORDER_STEP }];
  if (prev === undefined) return [{ id, position: next - ORDER_STEP }];
  if (next - prev > CLOSEST) return [{ id, position: (prev + next) / 2 }];
  const out: Placed[] = [{ id, position: prev + ORDER_STEP }];
  for (const x of rest.slice(at)) {
    const last = out.at(-1)!.position;
    if (x.position > last) break;
    out.push({ id: x.id, position: last + ORDER_STEP });
  }
  return out;
}
