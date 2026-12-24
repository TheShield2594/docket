"use client";

import type { EntityRef } from "@platform/team/model";
import { pullClass, pullName } from "@platform/team/pulls";
import type { ReactNode } from "react";
import { useRefs } from "./refs";

/** How a pull request is going, in words, coloured by what matters most. */
export function PullMark({ it }: { it: EntityRef }) {
  if (!it.pull || it.pull.state === "unknown") return null;
  return <span className={pullClass(it.pull)}>{it.detail}</span>;
}

/** A link to a pull request, with how it's going now. */
export function PullLink({ id, href, children }: { id: string; href: string; /** The words someone gave the link, if it isn't only an address. */ children?: ReactNode }) {
  const it = useRefs([`pull:${id}`]).get(`pull:${id}`);
  return (
    <>
      <a href={href} target="_blank" rel="noopener noreferrer nofollow">
        {children ?? it?.title ?? pullName(id)}
      </a>
      {it && (
        <>
          {" "}
          <PullMark it={it} />
        </>
      )}
    </>
  );
}
