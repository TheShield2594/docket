"use client";

import type { CallView } from "@platform/team/server";
import type { Participant } from "livekit-client";
import type { CallAct } from "./actions";

/** Who's in the call, who's at the door and who could come. For hosts, also what they can do about it. */
export function PeoplePanel({ view, everyone, me, hands, busy, act }: { view: CallView | null; everyone: Participant[]; me: Participant; hands: string[]; busy: boolean; act: (a: CallAct) => void }) {
  const button = (label: string, name: string, a: CallAct, confirm?: string) => (
    <button type="button" className="linky" disabled={busy} aria-label={`${label}: ${name}`} onClick={() => (!confirm || window.confirm(confirm)) && act(a)}>
      {label}
    </button>
  );
  return (
    <section className="panel" aria-labelledby="people-h">
      <h2 id="people-h">People</h2>
      {view?.isHost && (
        <fieldset className="panel__rules" disabled={busy}>
          <legend className="sr-only">Who can join</legend>
          <label className="check">
            <input type="checkbox" checked={view.lobby} onChange={(e) => act({ do: "rules", lobby: e.target.checked })} /> New people wait until they&apos;re let in
          </label>
          <label className="check">
            <input type="checkbox" checked={view.locked} onChange={(e) => act({ do: "rules", locked: e.target.checked })} /> Locked: nobody new can join
          </label>
        </fieldset>
      )}
      {view && !view.isHost && (view.locked || view.lobby) && <p className="note">{view.locked ? "The call is locked." : "New people wait until a host lets them in."}</p>}
      {view && view.waiting.length > 0 && (
        <>
          <h3>Waiting</h3>
          <ul>
            {view.waiting.map((p) => (
              <li key={p.id}>
                {p.name}
                <span className="panel__acts">
                  {button("Let in", p.name, { do: "admit", who: p.id })}
                  {button("Turn away", p.name, { do: "refuse", who: p.id })}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}
      <h3>In the call</h3>
      <ul>
        {everyone.map((p) => {
          const host = view?.hosts.includes(p.identity);
          const name = p.name || "Someone";
          return (
            <li key={p.identity}>
              <span>
                {name}
                {p === me && " (you)"}
                <span className="note">{[host && "host", hands.includes(p.identity) && "hand raised", !p.isMicrophoneEnabled && "muted"].filter(Boolean).map((x) => `, ${x}`)}</span>
              </span>
              {view?.isHost && !host && p !== me && (
                <span className="panel__acts">
                  {p.isMicrophoneEnabled && button("Mute", name, { do: "mute", who: p.identity })}
                  {button("Make host", name, { do: "hand", who: p.identity })}
                  {button("Remove", name, { do: "remove", who: p.identity }, `Take ${name} out of the call? They can't come back until a host lets them in.`)}
                </span>
              )}
            </li>
          );
        })}
      </ul>
      {view && view.out.length > 0 && (
        <>
          <h3>Kept out</h3>
          <ul>
            {view.out.map((p) => (
              <li key={p.id}>
                {p.name}
                <span className="panel__acts">{button("Let back in", p.name, { do: "admit", who: p.id })}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {view && view.others.some((p) => !view.out.some((o) => o.id === p.id) && !view.waiting.some((w) => w.id === p.id)) && (
        <>
          <h3>Not here</h3>
          <ul>
            {view.others
              .filter((p) => !view.out.some((o) => o.id === p.id) && !view.waiting.some((w) => w.id === p.id))
              .map((p) => (
                <li key={p.id}>
                  {p.name}
                  <span className="panel__acts">{button("Ask to join", p.name, { do: "invite", who: p.id })}</span>
                </li>
              ))}
          </ul>
        </>
      )}
    </section>
  );
}
