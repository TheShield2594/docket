"use client";

import { useRouter } from "next/navigation";
import { createContext, Fragment, useContext, useRef, useState, type ReactNode } from "react";
import { ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { forwardMessage } from "../actions";
import { openForward } from "./open";

/** Told where the message went. Without it, that's where the page goes. */
const Sent = createContext<((href: string) => void) | null>(null);

export function SendOn({ id, children }: { id: string; children: ReactNode }) {
  const router = useRouter();
  const sent = useContext(Sent);
  return (
    <ActionForm
      className="fields"
      action={async (data) => {
        const result = await forwardMessage(id, data);
        if ("error" in result) return result;
        if (sent) sent(result.href);
        else router.push(result.href);
      }}
    >
      {children}
    </ActionForm>
  );
}

/** Forwards a message without leaving the conversation. */
export function Forward({ id }: { id: string }) {
  const box = useRef<HTMLDialogElement>(null);
  const [form, setForm] = useState<ReactNode>(null);
  const [href, setHref] = useState<string>();
  /** Counts the times it was opened. What was sent before it was opened again leaves it open. */
  const opened = useRef(0);
  const [turn, setTurn] = useState(0);
  const page = `/chat/forward?m=${id}`;
  const open = () => {
    setHref(undefined);
    setTurn(++opened.current);
    setForm(<p className="note">Loading…</p>);
    box.current!.showModal();
    const now = opened.current;
    const show = (x: ReactNode) => now === opened.current && box.current?.open && setForm(<Fragment key={now}>{x}</Fragment>);
    openForward(id).then(show, () => show(<p className="form-error">Couldn&apos;t load this. Check your connection and try again.</p>));
  };
  return (
    <>
      <Link
        href={page}
        prefetch={false}
        onClick={(e) => {
          // In a new tab or window, as asked.
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          open();
        }}
      >
        Forward
      </Link>
      <span className="note" role="status">
        {href && (
          <>
            Forwarded. <Link href={href}>Open it there</Link>
          </>
        )}
      </span>
      <dialog ref={box} className="help forwarding" aria-labelledby={`forward-${id}`} onClose={() => setForm(null)} onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        <header>
          <h2 id={`forward-${id}`}>Forward a message</h2>
          <button type="button" className="quiet" onClick={() => box.current!.close()}>
            Close
          </button>
        </header>
        <Sent
          value={(to) => {
            setHref(to);
            if (turn === opened.current) box.current?.close();
          }}
        >
          {form}
        </Sent>
      </dialog>
    </>
  );
}
