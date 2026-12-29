"use client";

import { TINTS, type CanvasItem } from "@platform/team/canvas";
import { kindLabel, TASK_STATUS_LABEL, type EntityRef } from "@platform/team/model";
import { memo } from "react";
import { arrowPath, boundsOf, CARD, LINE, linesOf, PAD, wrap, type Measure, type Point, type Rect } from "@/lib/canvas-geometry";

/** Written on each shape rather than in the stylesheet, so an exported file looks the same without it. */
export const C = { bg: "#0e0f0f", surface: "#1a1b1b", line: "#8b8e8a", hair: "#3a3d3b", text: "#ecece8", muted: "#a9aca8" };
const FAMILY = 'system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
const SIZE = 15;

const widths = new Map<string, number>();
let context: CanvasRenderingContext2D | null | undefined;
export const measure: Measure = (text) => {
  let w = widths.get(text);
  if (w === undefined) {
    context ??= document.createElement("canvas").getContext("2d");
    if (context) context.font = `${SIZE}px ${FAMILY}`;
    w = context?.measureText(text).width ?? text.length * 8;
    if (widths.size > 20_000) widths.clear();
    widths.set(text, w);
  }
  return w;
};

/** What a card says to the person looking. */
export function cardText(item: CanvasItem, ref: EntityRef | null | undefined): { title: string; detail: string; hidden: boolean } {
  if (ref) return { title: ref.title, detail: (ref.status && TASK_STATUS_LABEL[ref.status]) || ref.detail || "", hidden: false };
  const what = kindLabel(item.kind);
  return ref === null ? { title: `${/^[aeiou]/.test(what) ? "An" : "A"} ${what} you can't see`, detail: "It's private, or it's gone", hidden: true } : { title: "Loading…", detail: "", hidden: true };
}

function Lines({ lines, x, y, anchor, fill = C.text }: { lines: string[]; x: number; y: number; anchor: "start" | "middle"; fill?: string }) {
  return (
    <text fontFamily={FAMILY} fontSize={SIZE} fill={fill} textAnchor={anchor}>
      {lines.map((l, i) => (
        <tspan key={i} x={x} y={y + i * LINE + 15}>
          {l || "\u00a0"}
        </tspan>
      ))}
    </text>
  );
}

/** The head of an arrow at `to`, coming from `from`. A thicker line has a bigger one. */
function head(from: Point, to: Point, long: number): string {
  const a = Math.atan2(to.y - from.y, to.x - from.x);
  const wing = (by: number) => `${to.x - long * Math.cos(a + by)},${to.y - long * Math.sin(a + by)}`;
  return `${to.x},${to.y} ${wing(0.42)} ${wing(-0.42)}`;
}

/** Its colours and lines, as it says or as things like it usually look. */
function lookOf(i: CanvasItem) {
  const usual = i.type === "draw" ? { line: C.text, width: 2 } : i.type === "frame" ? { line: C.hair, width: 1.5 } : { line: C.line, width: 1.5 };
  const width = i.strokeWidth ?? usual.width;
  const sticky = i.type === "sticky";
  return {
    fill: i.fill === "none" ? "none" : i.fill ? TINTS[i.fill][sticky ? "note" : "soft"] : sticky ? TINTS.yellow.note : i.type === "frame" ? "none" : C.surface,
    ink: i.ink ? TINTS[i.ink][sticky && i.fill !== "none" ? "deep" : "line"] : sticky && i.fill !== "none" ? "#1a1b1b" : C.text,
    line: i.stroke === "none" ? "none" : i.stroke ? TINTS[i.stroke].line : usual.line,
    width,
    dash: i.dash === "dashed" ? `${width * 4} ${width * 3}` : i.dash === "dotted" ? `0 ${width * 2.5}` : undefined,
    cap: i.dash === "dotted" ? ("round" as const) : undefined,
  };
}

export const Drawn = memo(function Drawn({ item: i, card, editing, canvasId }: { item: CanvasItem; card?: EntityRef | null | undefined; editing: boolean; canvasId: string }) {
  const b = boundsOf(i, measure);
  const look = lookOf(i);
  const stroke = { stroke: look.line, strokeWidth: look.width, strokeDasharray: look.dash, strokeLinecap: look.cap };
  const opacity = i.opacity ?? undefined;
  switch (i.type) {
    case "box":
    case "ellipse": {
      const lines = linesOf(i, measure);
      return (
        <g data-id={i.id} opacity={opacity}>
          {i.type === "box" ? <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={2} fill={look.fill} {...stroke} /> : <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} fill={look.fill} {...stroke} />}
          {!editing && <Lines lines={lines} x={b.x + b.w / 2} y={b.y + (b.h - lines.length * LINE) / 2} anchor="middle" fill={look.ink} />}
        </g>
      );
    }
    case "sticky": {
      const lines = linesOf(i, measure);
      return (
        <g data-id={i.id} opacity={opacity}>
          <rect data-hit="" x={b.x} y={b.y} width={b.w} height={b.h} fill="transparent" />
          {/* A turned-up corner, so it's told from a box without its colour. */}
          {look.fill !== "none" && <path d={`M${b.x},${b.y}h${b.w}v${b.h - 16}l-16,16h${16 - b.w}z`} fill={look.fill} />}
          {look.fill !== "none" && <path d={`M${b.x + b.w},${b.y + b.h - 16}h-16v16z`} fill="#000" fillOpacity={0.25} />}
          {!editing && <Lines lines={lines} x={b.x + b.w / 2} y={b.y + (b.h - lines.length * LINE) / 2} anchor="middle" fill={look.ink} />}
        </g>
      );
    }
    case "frame": {
      const [name = "", more] = wrap(i.text.replace(/\s+/g, " "), Math.max(40, b.w - 20), measure);
      return (
        <g data-id={i.id} opacity={opacity}>
          {/* Only its edge and name can be taken hold of, so that what's in it can be. */}
          <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={2} fill={look.fill} {...stroke} pointerEvents="none" />
          <rect data-hit="" x={b.x} y={b.y} width={b.w} height={b.h} fill="none" stroke="transparent" strokeWidth={16} pointerEvents="stroke" />
          <rect data-hit="" x={b.x} y={b.y - 26} width={Math.min(b.w, measure(name) + 24)} height={24} fill="transparent" />
          {!editing && <Lines lines={[more === undefined ? name || "Frame" : `${name}…`]} x={b.x} y={b.y - 24} anchor="start" fill={i.ink ? look.ink : C.muted} />}
        </g>
      );
    }
    case "image":
      return (
        <g data-id={i.id} opacity={opacity}>
          {i.text && <title>{i.text}</title>}
          {/* Shows where it is until it has loaded, or if it can't. */}
          <rect x={b.x} y={b.y} width={b.w} height={b.h} fill={C.surface} stroke={C.hair} />
          <image href={`/api/canvas/${canvasId}/images/${i.ref}`} x={b.x} y={b.y} width={b.w} height={b.h} preserveAspectRatio="none" />
        </g>
      );
    case "text":
      return (
        <g data-id={i.id} opacity={opacity}>
          <rect data-hit="" x={b.x} y={b.y} width={b.w} height={b.h} fill="transparent" />
          {!editing && <Lines lines={linesOf(i, measure)} x={b.x} y={b.y} anchor="start" fill={look.ink} />}
        </g>
      );
    case "arrow": {
      const label = editing ? [] : i.text ? wrap(i.text, 160, measure) : [];
      const w = Math.max(0, ...label.map(measure)) + 8;
      const { d, middle, intoEnd, intoStart } = arrowPath(i);
      const [cx, cy] = [middle.x, middle.y];
      const long = 10 + 2 * look.width;
      return (
        <g data-id={i.id} opacity={opacity}>
          <path data-hit="" d={d} fill="none" stroke="transparent" strokeWidth={16} />
          <path d={d} fill="none" {...stroke} />
          {i.heads !== "none" && <polygon points={head(intoEnd, { x: i.x + i.w, y: i.y + i.h }, long)} fill={look.line} />}
          {i.heads === "both" && <polygon points={head(intoStart, i, long)} fill={look.line} />}
          {label.length > 0 && <rect x={cx - w / 2} y={cy - (label.length * LINE) / 2} width={w} height={label.length * LINE} fill={C.bg} />}
          {label.length > 0 && <Lines lines={label} x={cx} y={cy - (label.length * LINE) / 2} anchor="middle" fill={look.ink} />}
        </g>
      );
    }
    case "draw": {
      const pairs = Array.from({ length: Math.floor(i.points.length / 2) }, (_, n) => `${i.x + i.points[2 * n]!},${i.y + i.points[2 * n + 1]!}`).join(" ");
      const line = { points: pairs, fill: "none", strokeLinecap: "round", strokeLinejoin: "round" } as const;
      return (
        <g data-id={i.id} opacity={opacity}>
          {i.text && <title>{i.text}</title>}
          <polyline data-hit="" {...line} stroke="transparent" strokeWidth={16} />
          <polyline {...line} stroke={look.line} strokeWidth={look.width} strokeDasharray={look.dash} />
        </g>
      );
    }
    case "card": {
      const { title, detail, hidden } = cardText(i, card);
      const room = CARD.w - 2 * PAD;
      const cut = (t: string) => {
        const [first = "", more] = wrap(t.replace(/\s+/g, " "), room - 12, measure);
        return more === undefined ? first : `${first}…`;
      };
      return (
        <g data-id={i.id} opacity={opacity}>
          <rect x={b.x} y={b.y} width={b.w} height={b.h} rx={2} fill={C.bg} stroke={hidden ? C.hair : C.line} strokeWidth={1.5} strokeDasharray={hidden ? "4 4" : undefined} />
          <text fontFamily={FAMILY} fontSize={12} fill={C.muted}>
            <tspan x={b.x + PAD} y={b.y + 19}>
              {kindLabel(i.kind)}
            </tspan>
            <tspan x={b.x + PAD} y={b.y + 64}>
              {cut(detail)}
            </tspan>
          </text>
          <text x={b.x + PAD} y={b.y + 42} fontFamily={FAMILY} fontSize={SIZE} fill={hidden ? C.muted : C.text} textDecoration={card?.done ? "line-through" : undefined}>
            {cut(title)}
          </text>
        </g>
      );
    }
  }
});

/** The drawing as a file of its own: what's on screen, for the person exporting it, without the controls. `missing` is how many pictures couldn't be loaded, and aren't in it. */
export async function toSvg(layer: SVGGElement, area: Rect, title: string): Promise<{ svg: string; missing: number }> {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("xmlns", ns);
  svg.setAttribute("viewBox", `${area.x} ${area.y} ${area.w} ${area.h}`);
  svg.setAttribute("width", String(Math.ceil(area.w)));
  svg.setAttribute("height", String(Math.ceil(area.h)));
  const name = document.createElementNS(ns, "title");
  name.textContent = title;
  const back = document.createElementNS(ns, "rect");
  for (const [k, v] of Object.entries({ x: area.x, y: area.y, width: area.w, height: area.h, fill: C.bg })) back.setAttribute(k, String(v));
  const copy = layer.cloneNode(true) as SVGGElement;
  copy.removeAttribute("transform");
  copy.querySelectorAll("[data-hit]").forEach((e) => e.remove());
  copy.querySelectorAll("[data-id]").forEach((e) => e.removeAttribute("data-id"));
  // A file of its own can't look anything up here, so pictures go in it whole.
  let missing = 0;
  await Promise.all(
    [...copy.querySelectorAll("image")].map(async (e) => {
      const res = await fetch(e.getAttribute("href")!);
      if (!res.ok) {
        missing++;
        return e.remove();
      }
      const blob = await res.blob();
      const data = await new Promise<string>((ok, no) => {
        const r = new FileReader();
        r.onload = () => ok(String(r.result));
        r.onerror = () => no(r.error);
        r.readAsDataURL(blob);
      });
      e.setAttribute("href", data);
    }),
  );
  svg.append(name, back, copy);
  // Some characters can be typed but not put in an XML file.
  // eslint-disable-next-line no-control-regex
  return { svg: new XMLSerializer().serializeToString(svg).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, ""), missing };
}

export async function toPng(svg: string, area: Rect): Promise<Blob> {
  const url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml" }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    // Twice the size, for sharp screens, unless that's more than browsers will draw.
    const scale = Math.min(2, 8000 / area.w, 8000 / area.h);
    const canvas = document.createElement("canvas");
    canvas.width = Math.ceil(area.w * scale);
    canvas.height = Math.ceil(area.h * scale);
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    return await new Promise((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("The picture came out empty."))), "image/png"));
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function download(data: Blob | string, name: string) {
  const url = URL.createObjectURL(typeof data === "string" ? new Blob([data], { type: "image/svg+xml" }) : data);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
