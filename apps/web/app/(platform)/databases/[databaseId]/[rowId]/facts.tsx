"use client";

import type { EntityRef } from "@platform/team/model";
import { NAME, type RowData, type TableField } from "@platform/team/table";
import { useState } from "react";
import { Cell, type Person } from "../../cell";
import { Words } from "../../words";

/** Every field of one row. Each saves itself. */
export function Facts({ databaseId, rowId, name, fields, data, refs, people, canEdit }: { databaseId: string; rowId: string; name: string; fields: TableField[]; data: RowData; refs: Record<string, EntityRef>; people: Person[]; canEdit: boolean }) {
  const [error, setError] = useState<string>();
  const all: TableField[] = canEdit ? [{ id: NAME, name: "Name", type: "text" }, ...fields] : fields;
  return (
    <>
      <dl className="facts facts--edit">
        {all.map((f) => {
          const value = f.id === NAME ? name || undefined : data[f.id];
          const target = f.type === "link" ? refs[String(value)] : undefined;
          return (
            <div key={f.id}>
              <dt>{f.name}</dt>
              <dd>{canEdit ? <Cell databaseId={databaseId} rowId={rowId} field={f} value={value} target={target} people={people} label={f.name} long={f.id !== NAME} onError={setError} /> : <Words field={f} value={value} target={target} people={people} />}</dd>
            </div>
          );
        })}
      </dl>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
