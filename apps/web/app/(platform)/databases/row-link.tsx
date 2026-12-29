"use client";

import { useRouter } from "next/navigation";
import type { ComponentProps } from "react";
import Link from "@/components/link";
import { openBeside } from "@/components/split";

const hrefTo = (databaseId: string, rowId: string) => `/databases/${databaseId}/${rowId}`;

/** Opens a row as a page. With Shift, it's in the second view beside this one, if there's room. */
export function RowLink({ databaseId, rowId, onClick, ...rest }: Omit<ComponentProps<typeof Link>, "href"> & { databaseId: string; rowId: string }) {
  const href = hrefTo(databaseId, rowId);
  return (
    <Link
      {...rest}
      href={href}
      onClick={(e) => {
        onClick?.(e);
        if (!e.isDefaultPrevented() && e.shiftKey && openBeside(href)) e.preventDefault();
      }}
    />
  );
}

/** Opens a row beside what's here, to go through several without leaving. Only shown where there's room for both. */
export function Beside({ databaseId, rowId, title }: { databaseId: string; rowId: string; title: string }) {
  const router = useRouter();
  const href = hrefTo(databaseId, rowId);
  return (
    <button type="button" className="quiet beside" aria-label={`Open ${title} beside this`} title="Open beside this" onClick={() => openBeside(href) || router.push(href)}>
      Beside
    </button>
  );
}

/** Says a row has something written in it, past its fields. */
export const Written = ({ on }: { on: boolean }) =>
  on ? (
    <span className="written" role="img" aria-label="Has text" title="Something is written in it">
      ¶
    </span>
  ) : null;
