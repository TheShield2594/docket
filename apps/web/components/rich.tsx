import { parse, parseInline, type Block, type Inline } from "@platform/team/text";
import { Fragment, type ReactNode } from "react";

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

function block(b: Block, i: number, base: number): ReactNode {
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
    case "rule":
      return <hr key={i} />;
    case "list": {
      const L = b.ordered ? "ol" : "ul";
      return (
        <L key={i}>
          {b.items.map((item, j) => (
            <li key={j} className={item.checked === null ? undefined : "todo"} style={item.depth ? { marginInlineStart: `${item.depth * 1.25}rem` } : undefined}>
              {item.checked !== null && (
                <span className="todo__box" data-checked={item.checked}>
                  <span className="sr-only">{item.checked ? "Done: " : "To do: "}</span>
                </span>
              )}
              {inline(item.children)}
            </li>
          ))}
        </L>
      );
    }
  }
}

/** What someone wrote, formatted. Never HTML: everything is built as elements. `base` is how deep its headings start. */
export function Rich({ text, base = 2 }: { text: string; base?: number }) {
  return <div className="rich">{parse(text).map((b, i) => block(b, i, base))}</div>;
}
export const RichLine = ({ text }: { text: string }) => <>{inline(parseInline(text))}</>;
