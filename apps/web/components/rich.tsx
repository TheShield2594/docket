import type { EntityRef } from "@platform/team/model";
import { CALLOUTS, parse, parseInline, type Block, type Embed, type Inline } from "@platform/team/text";
import { readPull } from "@platform/team/pulls";
import { Fragment, type ReactNode } from "react";
import { Picture } from "./picture";
import { PullLink } from "./pull-link";
import { TaskMark } from "./task-mark";

/** Links go through /go, which finds the page as the person clicking. */
function inline(nodes: Inline[], outside = false): ReactNode {
  return nodes.map((n, i) => {
    switch (n.type) {
      case "text":
        return <Fragment key={i}>{n.text}</Fragment>;
      case "strong":
        return <strong key={i}>{inline(n.children, outside)}</strong>;
      case "em":
        return <em key={i}>{inline(n.children, outside)}</em>;
      case "code":
        return <code key={i}>{n.text}</code>;
      case "link": {
        const pull = outside ? null : readPull(n.href);
        if (pull)
          return (
            <PullLink key={i} id={pull} href={n.href}>
              {n.text === n.href ? undefined : n.text}
            </PullLink>
          );
        return (
          <a key={i} href={n.href} target="_blank" rel="noopener noreferrer nofollow">
            {n.text}
          </a>
        );
      }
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

type Outside = boolean | { files: string };

/** Things looked up as whoever is reading, by `kind:id`. */
type Refs = ReadonlyMap<string, EntityRef | null>;

/** A line that is a task shows how the task is going, not what was ticked when it was written. */
function taskOn(children: Inline[], refs: Refs | undefined): EntityRef | undefined {
  const first = children.find((c) => c.type !== "text" || c.text.trim());
  return first?.type === "mention" && first.kind === "task" ? (refs?.get(`task:${first.id}`) ?? undefined) : undefined;
}

function block(b: Block, i: number, base: number, refs?: Refs, show?: (e: Embed) => ReactNode, out: Outside = false): ReactNode {
  const outside = !!out;
  switch (b.type) {
    case "heading": {
      const H = `h${Math.min(6, b.level + base)}` as "h2";
      return (
        <H key={i} data-level={b.level}>
          {inline(b.children, outside)}
        </H>
      );
    }
    case "paragraph":
      return <p key={i}>{inline(b.children, outside)}</p>;
    case "quote":
      return <blockquote key={i}>{inline(b.children, outside)}</blockquote>;
    case "code":
      return (
        <pre key={i} tabIndex={0}>
          <code>{b.text}</code>
        </pre>
      );
    case "embed":
      return show ? <Fragment key={i}>{show(b)}</Fragment> : <p key={i}>{inline([{ type: "mention", kind: "database", id: b.id, label: b.label }])}</p>;
    case "picture":
      return typeof out === "object" ? (
        <p key={i} className="picture">
          <img src={`${out.files}/${b.id}`} alt={b.label} loading="lazy" />
        </p>
      ) : out ? (
        <p key={i}>{b.label}</p>
      ) : (
        <Picture key={i} id={b.id} label={b.label} />
      );
    case "callout":
      return (
        <div key={i} className={`callout callout--${b.kind}`} role="note">
          <p className="callout__title">{b.title.length ? inline(b.title, outside) : CALLOUTS[b.kind]}</p>
          {b.blocks.map((x, j) => block(x, j, base, refs, show, out))}
        </div>
      );
    case "toggle":
      return (
        <details key={i} className="toggle">
          <summary>{inline(b.title, outside)}</summary>
          {b.blocks.map((x, j) => block(x, j, base, refs, show, out))}
        </details>
      );
    case "table":
      return (
        <div key={i} className="rich__table" role="region" aria-label="Table" tabIndex={0}>
          <table>
            <thead>
              <tr>
                {b.head.map((c, j) => (
                  <th key={j} scope="col" style={{ textAlign: b.align[j] ?? undefined }}>
                    {inline(c, outside)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {b.rows.map((r, k) => (
                <tr key={k}>
                  {r.map((c, j) => (
                    <td key={j} style={{ textAlign: b.align[j] ?? undefined }}>
                      {inline(c, outside)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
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
                {task?.done ? <span className="is-done">{inline(item.children, outside)}</span> : inline(item.children, outside)}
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
  if (b.type === "table") return { ...b, head: b.head.map(bare), rows: b.rows.map((r) => r.map(bare)) };
  if (b.type === "callout" || b.type === "toggle") return { ...b, title: bare(b.title), blocks: b.blocks.map(unlink) };
  return "children" in b ? { ...b, children: bare(b.children) } : b;
}

/** What someone wrote, formatted. Never HTML: everything is built as elements. `base` is how deep its headings start. */
export function Rich({ text, base = 2, refs, plainLinks = false, outside = false, embed }: { text: string; base?: number; refs?: Refs; /** Shows links to other sites as text, for words nobody here wrote. */ plainLinks?: boolean; /** For someone who isn't signed in: looks nothing up. With `files`, images are read from there. */ outside?: Outside; /** Shows a database in place. Without it, there's a link. */ embed?: (e: Embed) => ReactNode }) {
  return (
    <div className="rich">
      {parse(text).map((b, i) => block(plainLinks ? unlink(b) : b, i, base, refs, embed, outside))}
    </div>
  );
}
export const RichLine = ({ text }: { text: string }) => <>{inline(parseInline(text))}</>;
