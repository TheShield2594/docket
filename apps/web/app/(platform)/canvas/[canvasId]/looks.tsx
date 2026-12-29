"use client";

import { DASHES, hasLook, HEADS, ROUTES, STROKES, TINT_LABEL, TINTS, type CanvasItem, type ItemChange, type Look, type Tint } from "@platform/team/canvas";

const DASH_LABEL = { solid: "Solid", dashed: "Dashed", dotted: "Dotted" };
const ROUTE_LABEL = { straight: "Straight", elbow: "Corners", curve: "Curved" };
const HEADS_LABEL = { end: "At the end", both: "Both ends", none: "None" };
const WIDTH_LABEL = { 1: "Thin", 3: "Thick", 6: "Very thick" };
const COLOURS: { look: "fill" | "stroke" | "ink"; label: string; none: boolean }[] = [
  { look: "fill", label: "Fill", none: true },
  { look: "stroke", label: "Line", none: true },
  { look: "ink", label: "Words", none: false },
];

/** How these look, and what else they could. Only what goes for at least one of them is offered. */
export function Looks({ items, onChange }: { items: CanvasItem[]; onChange: (change: ItemChange, which: CanvasItem[]) => void }) {
  const fit = (look: keyof Look) => items.filter((i) => hasLook(i.type, look));
  /** What they all say, or undefined if they differ. */
  const now = <K extends keyof Look>(look: K): Look[K] | undefined => {
    const all = new Set(fit(look).map((i) => i[look]));
    return all.size === 1 ? [...all][0] : undefined;
  };
  const set = (look: keyof Look, value: Look[keyof Look]) => onChange({ [look]: value }, fit(look));
  const choose = <K extends "dash" | "route" | "heads">(look: K, label: string, all: readonly NonNullable<Look[K]>[], names: Record<string, string>) =>
    fit(look).length > 0 && (
      <label>
        {label}
        <select value={now(look) === undefined ? "?" : (now(look) ?? all[0])} onChange={(e) => set(look, e.target.value === all[0] ? null : (e.target.value as Look[K]))}>
          {now(look) === undefined && (
            <option value="?" disabled>
              Different
            </option>
          )}
          {all.map((v) => (
            <option key={v} value={v}>
              {names[v]}
            </option>
          ))}
        </select>
      </label>
    );
  const width = now("strokeWidth");
  const opacity = now("opacity");
  return (
    <div className="looks">
      {COLOURS.filter((c) => fit(c.look).length).map(({ look, label, none }) => (
        <fieldset key={look}>
          <legend>{label}</legend>
          <button type="button" className="looks__plain" aria-pressed={now(look) === null} onClick={() => set(look, null)}>
            Usual
          </button>
          {none && (
            <button type="button" className="looks__plain" aria-pressed={now(look) === "none"} onClick={() => set(look, "none")}>
              None
            </button>
          )}
          {(Object.keys(TINTS) as Tint[]).map((t) => (
            <button key={t} type="button" className="looks__tint" aria-pressed={now(look) === t} aria-label={`${label}: ${TINT_LABEL[t].toLowerCase()}`} title={TINT_LABEL[t]} onClick={() => set(look, t)}>
              <span style={{ background: TINTS[t].line }} />
            </button>
          ))}
        </fieldset>
      ))}
      <div className="looks__row">
        {fit("strokeWidth").length > 0 && (
          <label>
            Thickness
            <select value={width === undefined ? "?" : (width ?? "")} onChange={(e) => set("strokeWidth", Number(e.target.value) || null)}>
              {width === undefined && (
                <option value="?" disabled>
                  Different
                </option>
              )}
              <option value="">As usual</option>
              {STROKES.filter((w) => w !== 1.5).map((w) => (
                <option key={w} value={w}>
                  {WIDTH_LABEL[w as 1]}
                </option>
              ))}
              {width !== undefined && width !== null && !STROKES.some((w) => w === width && w !== 1.5) && <option value={width}>{width}</option>}
            </select>
          </label>
        )}
        {choose("dash", "Style", DASHES, DASH_LABEL)}
        {choose("route", "Route", ROUTES, ROUTE_LABEL)}
        {choose("heads", "Heads", HEADS, HEADS_LABEL)}
        <label>
          Strength
          <input type="range" min={10} max={100} step={10} value={Math.round((opacity ?? 1) * 100)} aria-valuetext={`${Math.round((opacity ?? 1) * 100)}%`} onChange={(e) => set("opacity", e.target.valueAsNumber >= 100 ? null : e.target.valueAsNumber / 100)} />
        </label>
      </div>
    </div>
  );
}
