import type { EntityRef } from "@platform/team/model";
import { parse, parseInline, type Block, type Embed, type Inline } from "@platform/team/text";
import { Fragment, type ReactNode } from "react";
import { TaskMark } from "./task-mark";

/** Links go through /go, which finds the page as the person clicking. */
function inline(nodes: Inline[]): ReactNode {
  return nodes.map((n, i) => {
    switch (n.type) {
      case "text":
        return <Fragment key={i}>{n.text}</Fragment>;
      case "strong":
        return <strong key={i}>{inline(n.children)}</strong>;
      case "em":
        return <em key={i}>{inline(n.children)}</em>;
      case "code":
        return <code key={i}>{n.text}</code>;
      case "link":
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {n.text}
          </a>
        );
      case "mention":
        return (
          <a key={i} href={`/go/${n.kind}/${n.id}`} className={`chip chip--${n.kind === "user" ? "user" : "thing"}`}>
            {n.kind === "user" ? "@" : ""}
            {n.label}
          </a>
        );
    }
  });
}

/** Things looked up as whoever is reading, by `kind:id`. */
type Refs = ReadonlyMap<string, EntityRef | null>;

/** A line that is a task shows how the task is going, not what was ticked when it was written. */
function taskOn(children: Inline[], refs: Refs | undefined): EntityRef | undefined {
  const first = children.find((c) => c.type !== "text" || c.text.trim());
  return first?.type === "mention" && first.kind === "task" ? (refs?.get(`task:${first.id}`) ?? undefined) : undefined;
}

function block(b: Block, i: number, base: number, refs?: Refs, show?: (e: Embed) => ReactNode): ReactNode {
  switch (b.type) {
    case "heading": {
      const H = `h${Math.min(6, b.level + base)}` as "h2";
      return (
        <H key={i} data-level={b.level}>
          {inline(b.children)}
        </H>
      );
    }
    case "paragraph":
      return <p key={i}>{inline(b.children)}</p>;
    case "quote":
      return <blockquote key={i}>{inline(b.children)}</blockquote>;
    case "code":
      return (
        <pre key={i} tabIndex={0}>
          <code>{b.text}</code>
        </pre>
      );
    case "embed":
      return show ? <Fragment key={i}>{show(b)}</Fragment> : <p key={i}>{inline([{ type: "mention", kind: "database", id: b.id, label: b.label }])}</p>;
    case "rule":
      return <hr key={i} />;
    case "list": {
      const L = b.ordered ? "ol" : "ul";
      return (
        <L key={i}>
          {b.items.map((item, j) => {
            const task = item.checked === null ? undefined : taskOn(item.children, refs);
            return (
              <li key={j} className={item.checked === null ? undefined : "todo"} style={item.depth ? { marginInlineStart: `${item.depth * 1.25}rem` } : undefined}>
                {task?.status && <TaskMark status={task.status} />}
                {item.checked !== null && !task && (
                  <span className="todo__box" data-checked={item.checked}>
                    <span className="sr-only">{item.checked ? "Done: " : "To do: "}</span>
                  </span>
                )}
                {task?.done ? <span className="is-done">{inline(item.children)}</span> : inline(item.children)}
              </li>
            );
          })}
        </L>
      );
    }
  }
}

const bare = (nodes: Inline[]): Inline[] =>
  nodes.map((n) => (n.type === "link" ? { type: "text", text: n.text === n.href ? n.href : `${n.text} (${n.href})` } : n.type === "strong" || n.type === "em" ? { ...n, children: bare(n.children) } : n));
function unlink(b: Block): Block {
  if (b.type === "list") return { ...b, items: b.items.map((i) => ({ ...i, children: bare(i.children) })) };
  return "children" in b ? { ...b, children: bare(b.children) } : b;
}

/** What someone wrote, formatted. Never HTML: everything is built as elements. `base` is how deep its headings start. */
export function Rich({ text, base = 2, refs, plainLinks = false, embed }: { text: string; base?: number; refs?: Refs; /** Shows links to other sites as text, for words nobody here wrote. */ plainLinks?: boolean; /** Shows a database in place. Without it, there's a link. */ embed?: (e: Embed) => ReactNode }) {
  return (
    <div className="rich">
      {parse(text).map((b, i) => block(plainLinks ? unlink(b) : b, i, base, refs, embed))}
    </div>
  );
}
export const RichLine = ({ text }: { text: string }) => <>{inline(parseInline(text))}</>;
