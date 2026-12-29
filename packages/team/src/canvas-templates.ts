/** Boards to start from. Pure: each is a list of ordinary items, which are like any others once they're there. */
import type { NewItem } from "./canvas";

export type TemplateItem = NewItem & { id: string; x: number; y: number; w: number; h: number };
export interface CanvasTemplate {
  name: string;
  about: string;
}
export const CANVAS_TEMPLATES = {
  flowchart: { name: "Flowchart", about: "Steps, a question and two ways on" },
  retro: { name: "Retrospective", about: "What went well, what didn't, and what to do" },
  brainstorm: { name: "Brainstorm", about: "A question with room for ideas around it" },
  kanban: { name: "Kanban", about: "To do, doing and done" },
} as const satisfies Record<string, CanvasTemplate>;
export type TemplateName = keyof typeof CANVAS_TEMPLATES;

const NOTE = 160;
const GAP = 20;

/** Frames side by side, with sticky notes under each other in them. */
function columns(id: () => string, all: { name: string; tint: NonNullable<NewItem["fill"]>; notes: string[] }[], tall: number): TemplateItem[] {
  const w = 2 * NOTE + 3 * GAP;
  return all.flatMap(({ name, tint, notes }, n): TemplateItem[] => {
    const x = n * (w + 2 * GAP);
    return [
      { id: id(), type: "frame", x, y: 0, w, h: tall, text: name, stroke: tint === "none" ? "grey" : tint },
      ...notes.map((text, i): TemplateItem => ({ id: id(), type: "sticky", x: x + GAP + (i % 2) * (NOTE + GAP), y: 2 * GAP + Math.floor(i / 2) * (NOTE + GAP), w: NOTE, h: NOTE, text, fill: tint })),
    ];
  });
}

/** What's in a template, from the top left at 0, 0. `id` makes a new ID each time. */
export function templateItems(name: TemplateName, id: () => string): TemplateItem[] {
  switch (name) {
    case "flowchart": {
      const [start, step, ask, yes, no, end] = Array.from({ length: 6 }, id) as [string, string, string, string, string, string];
      const arrow = (from: string, to: string, text = ""): TemplateItem => ({ id: id(), type: "arrow", x: 0, y: 0, w: 0, h: 0, from, to, text });
      return [
        { id: start, type: "ellipse", x: 200, y: 0, w: 160, h: 80, text: "Start", fill: "green" },
        { id: step, type: "box", x: 200, y: 140, w: 160, h: 80, text: "First step" },
        { id: ask, type: "ellipse", x: 180, y: 280, w: 200, h: 110, text: "Is it ready?", fill: "yellow" },
        { id: yes, type: "box", x: 200, y: 470, w: 160, h: 80, text: "Send it" },
        { id: no, type: "box", x: 480, y: 295, w: 160, h: 80, text: "Fix it" },
        { id: end, type: "ellipse", x: 200, y: 610, w: 160, h: 80, text: "Done", fill: "red" },
        arrow(start, step),
        arrow(step, ask),
        arrow(ask, yes, "Yes"),
        arrow(ask, no, "No"),
        { ...arrow(no, step), route: "elbow", dash: "dashed" },
        arrow(yes, end),
      ];
    }
    case "retro":
      return columns(id, [{ name: "Went well", tint: "green", notes: ["", ""] }, { name: "Could be better", tint: "red", notes: ["", ""] }, { name: "Try next", tint: "blue", notes: ["", ""] }], 600);
    case "kanban":
      return columns(id, [{ name: "To do", tint: "grey", notes: ["First thing", "Second thing"] }, { name: "Doing", tint: "yellow", notes: [""] }, { name: "Done", tint: "green", notes: [] }], 600);
    case "brainstorm": {
      const [w, h] = [260, 120];
      const spots: [number, number, NonNullable<NewItem["fill"]>][] = [[-380, -200, "yellow"], [50, -260, "blue"], [480, -200, "green"], [-380, 160, "purple"], [50, 220, "orange"], [480, 160, "red"]];
      const [dx, dy] = [380, 260];
      return [{ id: id(), type: "box", x: dx, y: dy, w, h, text: "What are we trying to find out?", strokeWidth: 3 }, ...spots.map(([x, y, fill]): TemplateItem => ({ id: id(), type: "sticky", x: x + dx, y: y + dy, w: NOTE, h: NOTE, text: "", fill }))];
    }
  }
}
