"use client";

import type { ViewConfig } from "@platform/team/table";
import { useRouter } from "next/navigation";
import { useOptimistic, useTransition } from "react";
import { viewQuery } from "@/lib/view";

/** Which database is looked at, and through which view. */
export interface Where {
  databaseId: string;
  viewId: string | null;
  /** The page of the table, to stay on it where that makes sense. */
  page?: number | undefined;
}

/**
 * How a database is looked at, and a way to look at it differently, which goes in
 * the address. It's shown straight away, before the server has answered.
 */
export function useLook({ databaseId, viewId, page }: Where, config: ViewConfig) {
  const router = useRouter();
  const [, start] = useTransition();
  const [now, set] = useOptimistic(config);
  const go = (next: ViewConfig, o: { stay?: boolean } = {}) =>
    start(() => {
      set(next);
      const q = viewQuery(next, viewId);
      if (o.stay && page && page > 1) q.set("page", String(page));
      router.push(`/databases/${databaseId}?${q}`, { scroll: false });
    });
  return [now, go] as const;
}
