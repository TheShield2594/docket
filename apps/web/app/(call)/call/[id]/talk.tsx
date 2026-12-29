"use client";

import { useClock } from "@/components/clock";
import { timeOnly } from "@/lib/dates";
import { CALL_REACTIONS, CALL_TEXT, CALL_TOPIC, decodeTalk, encodeTalk, type CallTalk } from "@platform/team/call-talk";
import { RoomEvent, type Participant, type RemoteParticipant, type Room } from "livekit-client";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

interface Said {
  id: number;
  by: string;
  mine: boolean;
  text: string;
  at: Date;
}
export interface Talk {
  said: Said[];
  reactions: { id: number; emoji: string; by: string }[];
  /** Whose hands are up, in the order they went up. */
  hands: string[];
  say: (text: string) => Promise<void>;
  react: (emoji: string) => Promise<void>;
  raise: (up: boolean) => Promise<void>;
}
/** How long a reaction is on screen. */
const SHOWN_MS = 5_000;
const KEPT = 300;

/** Messages, reactions and raised hands. They come from other people's browsers, so only what `decodeTalk` knows is taken, and who from is the call server's word. */
export function useTalk(room: Room, tell: (text: string) => void): Talk {
  const [said, setSaid] = useState<Said[]>([]);
  const [reactions, setReactions] = useState<Talk["reactions"]>([]);
  const [hands, setHands] = useState<string[]>([]);
  const n = useRef(0);
  const up = useRef(false);
  const me = room.localParticipant;

  const take = useCallback(
    (t: CallTalk, from: Participant) => {
      const by = from.name || "Someone";
      const mine = from === me;
      const id = ++n.current;
      if (t.type === "say") {
        setSaid((all) => [...all, { id, by, mine, text: t.text, at: new Date() }].slice(-KEPT));
        if (!mine) tell(`${by}: ${t.text}`);
      } else if (t.type === "react") {
        setReactions((all) => [...all, { id, emoji: t.emoji, by }].slice(-20));
        setTimeout(() => setReactions((all) => all.filter((r) => r.id !== id)), SHOWN_MS);
        if (!mine) tell(`${by} reacted with ${t.emoji}`);
      } else {
        if (mine) up.current = t.up;
        setHands((all) => (t.up === all.includes(from.identity) ? all : t.up ? [...all, from.identity] : all.filter((x) => x !== from.identity)));
        if (!mine && t.up) tell(`${by} raised their hand`);
      }
    },
    [me, tell],
  );
  useEffect(() => {
    const got = (bytes: Uint8Array, from?: RemoteParticipant, _kind?: unknown, topic?: string) => {
      const t = from && topic === CALL_TOPIC ? decodeTalk(bytes) : null;
      if (t) take(t, from!);
    };
    // Someone who has just come doesn't know whose hands are up. A moment later, once they can hear it.
    const came = (p: RemoteParticipant) => {
      setTimeout(() => up.current && void me.publishData(encodeTalk({ type: "hand", up: true }), { reliable: true, topic: CALL_TOPIC, destinationIdentities: [p.identity] }).catch(() => {}), 2000);
    };
    const went = (p: RemoteParticipant) => setHands((all) => all.filter((x) => x !== p.identity));
    room.on(RoomEvent.DataReceived, got).on(RoomEvent.ParticipantConnected, came).on(RoomEvent.ParticipantDisconnected, went);
    return () => void room.off(RoomEvent.DataReceived, got).off(RoomEvent.ParticipantConnected, came).off(RoomEvent.ParticipantDisconnected, went);
  }, [room, me, take]);

  const send = async (t: CallTalk) => {
    await me.publishData(encodeTalk(t), { reliable: true, topic: CALL_TOPIC });
    take(t, me);
  };
  return { said, reactions, hands, say: (text) => send({ type: "say", text }), react: (emoji) => send({ type: "react", emoji }), raise: (on) => send({ type: "hand", up: on }) };
}

const URLS = /(https?:\/\/[^\s<>"']+)/g;
/** Only web addresses become links; the rest is shown as it was typed. */
const linked = (text: string) =>
  text.split(URLS).map((x, i) =>
    i % 2 && URL.canParse(x) ? (
      <a key={i} href={x} target="_blank" rel="noopener noreferrer nofollow">
        {x}
      </a>
    ) : (
      x
    ),
  );

export function ChatPanel({ talk, onError }: { talk: Talk; onError: (e: string) => void }) {
  const clock = useClock();
  const list = useRef<HTMLUListElement>(null);
  const [text, setText] = useState("");
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [talk.said.length]);
  const submit = (e?: FormEvent) => {
    e?.preventDefault();
    const what = text.trim();
    if (!what) return;
    talk.say(what).then(
      () => setText(""),
      () => onError("Couldn't send that. Check your connection and try again."),
    );
  };
  return (
    <section className="panel" aria-labelledby="chat-h">
      <h2 id="chat-h">Chat</h2>
      <p className="note">Only for people in the call now. It isn&apos;t kept.</p>
      <ul ref={list} className="panel__said" tabIndex={0} aria-label="Messages in the call">
        {talk.said.map((m) => (
          <li key={m.id}>
            <strong>{m.mine ? "You" : m.by}</strong> <time>{timeOnly(m.at, Intl.DateTimeFormat().resolvedOptions().timeZone, clock)}</time>
            <p>{linked(m.text)}</p>
          </li>
        ))}
      </ul>
      <form onSubmit={submit} className="panel__send">
        <textarea
          aria-label="Message everyone in the call"
          placeholder="Message everyone in the call"
          rows={2}
          maxLength={CALL_TEXT}
          value={text}
          autoFocus
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            submit();
          }}
        />
        <button>Send</button>
      </form>
    </section>
  );
}

export function Reactions({ onReact }: { onReact: (emoji: string) => void }) {
  return (
    <details className="room__devices">
      <summary>React</summary>
      <div className="room__reacts">
        {CALL_REACTIONS.map((e) => (
          <button key={e} type="button" aria-label={`React with ${e}`} onClick={() => onReact(e)}>
            {e}
          </button>
        ))}
      </div>
    </details>
  );
}
