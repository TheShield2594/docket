"use client";

import { useState, type DragEvent } from "react";
import type { Field } from "../../schema/fields";
import type { FormDefinition } from "../../schema/form";
import type { IssuePath } from "../../schema/structure";
import { FIELD_TYPE_LABELS } from "./ops";

export type Selection = { kind: "form" } | { kind: "page" | "section" | "field"; id: string };

export const sameSelection = (a: Selection, b: Selection) => a.kind === b.kind && (a.kind === "form" || a.id === (b as { id: string }).id);

/**
 * The page, section or field a validation path points into (the deepest one),
 * or "form", with how many path segments lead to it: `path[depth]` is then the
 * property the problem is about.
 */
export function ownerOf(def: FormDefinition, path: IssuePath): { id: string; depth: number } {
  let owner = { id: "form", depth: 0 };
  if (path[0] !== "pages") return owner;
  const page = def.pages[path[1] as number];
  if (!page) return owner;
  owner = { id: page.id, depth: 2 };
  if (path[2] !== "sections") return owner;
  const section = page.sections[path[3] as number];
  if (!section) return owner;
  owner = { id: section.id, depth: 4 };
  if (path[4] !== "fields") return owner;
  const field = section.fields[path[5] as number];
  if (!field) return owner;
  owner = { id: field.id, depth: 6 };
  if (field.type === "group" && path[6] === "fields") {
    const child = field.fields[path[7] as number];
    if (child) owner = { id: child.id, depth: 8 };
  }
  return owner;
}

const DRAG_TYPE = "application/x-docket-field";

export function Outline({
  def,
  selection,
  onSelect,
  onDrop,
  problemCounts,
}: {
  def: FormDefinition;
  selection: Selection;
  onSelect(s: Selection): void;
  onDrop(fieldId: string, sectionId: string, index: number): void;
  problemCounts: Map<string, number>;
}) {
  const [dropTarget, setDropTarget] = useState<string | null>(null);
  const current = (s: Selection) => (sameSelection(s, selection) ? ("true" as const) : undefined);
  const count = (id: string) => problemCounts.get(id) ?? 0;

  const dropHandlers = (key: string, sectionId: string, index: number) => ({
    onDragOver(e: DragEvent) {
      if (!e.dataTransfer.types.includes(DRAG_TYPE)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      setDropTarget(key);
    },
    onDragLeave() {
      setDropTarget((t) => (t === key ? null : t));
    },
    onDrop(e: DragEvent) {
      const id = e.dataTransfer.getData(DRAG_TYPE);
      setDropTarget(null);
      if (!id) return;
      e.preventDefault();
      onDrop(id, sectionId, index);
    },
  });

  const fieldButton = (f: Field, inGroup: boolean) => {
    const s: Selection = { kind: "field", id: f.id };
    const text = f.type === "content" ? f.label || f.body : f.label;
    return (
      <button type="button" className="bd-node bd-node--field" aria-current={current(s)} onClick={() => onSelect(s)}>
        {!inGroup && (
          <span className="bd-grip" aria-hidden="true">
            ⋮⋮
          </span>
        )}
        <span className="bd-node__text">{text || "Untitled"}</span>
        <span className="bd-node__meta">
          {FIELD_TYPE_LABELS[f.type]}
          {"required" in f && f.required ? " · required" : ""}
          {"visibleIf" in f && f.visibleIf ? " · conditional" : ""}
        </span>
        {count(f.id) > 0 && <span className="bd-badge">{count(f.id) === 1 ? "1 problem" : `${count(f.id)} problems`}</span>}
      </button>
    );
  };

  return (
    <nav className="bd-outline" aria-label="Form outline">
      <button type="button" className="bd-node bd-node--form" aria-current={current({ kind: "form" })} onClick={() => onSelect({ kind: "form" })}>
        <span className="bd-node__text">{def.title || "Untitled form"}</span>
        <span className="bd-node__meta">Title and description</span>
        {count("form") > 0 && <span className="bd-badge">{count("form") === 1 ? "1 problem" : `${count("form")} problems`}</span>}
      </button>
      <ol className="bd-tree">
        {def.pages.map((p, pi) => (
          <li key={p.id}>
            <button type="button" className="bd-node bd-node--page" aria-current={current({ kind: "page", id: p.id })} onClick={() => onSelect({ kind: "page", id: p.id })}>
              <span className="bd-node__text">
                Page {pi + 1}
                {p.title ? `: ${p.title}` : ""}
              </span>
              {p.visibleIf ? <span className="bd-node__meta">conditional</span> : null}
              {count(p.id) > 0 && <span className="bd-badge">{count(p.id)}</span>}
            </button>
            <ol className="bd-tree">
              {p.sections.map((s) => (
                <li key={s.id}>
                  <button
                    type="button"
                    className="bd-node bd-node--section"
                    aria-current={current({ kind: "section", id: s.id })}
                    onClick={() => onSelect({ kind: "section", id: s.id })}
                  >
                    <span className="bd-node__text">{s.title || "Section"}</span>
                    {count(s.id) > 0 && <span className="bd-badge">{count(s.id)}</span>}
                  </button>
                  <ol className="bd-tree bd-tree--fields">
                    {s.fields.map((f, fi) => (
                      <li
                        key={f.id}
                        draggable
                        className={dropTarget === `${s.id}:${fi}` ? "bd-drop" : undefined}
                        onDragStart={(e) => {
                          e.dataTransfer.setData(DRAG_TYPE, f.id);
                          e.dataTransfer.effectAllowed = "move";
                        }}
                        {...dropHandlers(`${s.id}:${fi}`, s.id, fi)}
                      >
                        {fieldButton(f, false)}
                        {f.type === "group" && (
                          <ol className="bd-tree bd-tree--fields">
                            {f.fields.map((c) => (
                              <li key={c.id}>{fieldButton(c, true)}</li>
                            ))}
                          </ol>
                        )}
                      </li>
                    ))}
                    <li className={dropTarget === `${s.id}:end` ? "bd-dropzone bd-drop" : "bd-dropzone"} {...dropHandlers(`${s.id}:end`, s.id, s.fields.length)}>
                      {s.fields.length === 0 ? "No questions yet. Select the section to add one." : <span className="bd-visually-hidden">End of section</span>}
                    </li>
                  </ol>
                </li>
              ))}
            </ol>
          </li>
        ))}
      </ol>
      <p className="bd-hint">Drag questions to reorder them, or select one and use Move up / Move down.</p>
    </nav>
  );
}
