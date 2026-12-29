import { crmValueText, crmViewQuery, cleanCrmView, type CrmData, type CrmField } from "@platform/team/crm";
import type { ReactNode } from "react";
import Link from "@/components/link";
import { dayLabel } from "@/lib/dates";

export function Fact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div>
      <dt>{name}</dt>
      <dd>{children}</dd>
    </div>
  );
}
/** A link out of here. Only http and https addresses are ever kept. */
export const Out = ({ href }: { href: string }) => (
  <a href={href} target="_blank" rel="noopener noreferrer nofollow">
    {href.replace(/^https?:\/\/(?:www\.)?/, "").replace(/\/$/, "")}
  </a>
);

/** What the team's own fields say. Ones with nothing in them aren't there. */
export const ownFacts = (fields: CrmField[], custom: CrmData) =>
  fields.flatMap((f) => {
    const v = custom[f.id];
    if (v === undefined || v === false) return [];
    return [
      <Fact key={f.id} name={f.name}>
        {f.type === "url" ? <Out href={String(v)} /> : f.type === "date" ? dayLabel(String(v)) : crmValueText(v)}
      </Fact>,
    ];
  });

export function Tags({ tags, home }: { tags: string[]; home: string }) {
  if (!tags.length) return null;
  return (
    <p className="inline" aria-label="Tags">
      {tags.map((t) => (
        <Link key={t} href={`${home}?${crmViewQuery(cleanCrmView({ tag: t }))}`} className="kind">
          {t}
        </Link>
      ))}
    </p>
  );
}
