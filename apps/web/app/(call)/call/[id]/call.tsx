"use client";

import { DisconnectReason, Room, RoomEvent, supportsAudioOutputSelection, Track, type Participant, type RemoteTrack, type TrackPublication } from "livekit-client";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CallView } from "@platform/team/server";
import { actInCall, joinCall, viewCall, type CallAct } from "./actions";
import { PeoplePanel } from "./people";
import { ChatPanel, Reactions, useTalk } from "./talk";

type Kind = "audioinput" | "videoinput" | "audiooutput";
const KIND: Record<Kind, { label: string; none: string }> = {
  audioinput: { label: "Microphone", none: "No microphone found" },
  videoinput: { label: "Camera", none: "No camera found" },
  audiooutput: { label: "Speaker", none: "The usual one" },
};
interface Choice {
  mic: boolean;
  camera: boolean;
  device: Partial<Record<Kind, string>>;
  /** For whoever starts it: the others wait to be let in. */
  lobby: boolean;
}
/** How often someone waiting asks whether they've been let in, and how often a call's rules are read again. */
const ASK_MS = 4_000;

/** The devices there are. They have names only once the browser has been allowed to use one. */
function useDevices(ready: unknown) {
  const [all, setAll] = useState<MediaDeviceInfo[]>([]);
  // Not every browser lets a page choose the speaker. Only known in the browser, so not while the server draws the page.
  const [speakers, setSpeakers] = useState(false);
  useEffect(() => {
    setSpeakers(supportsAudioOutputSelection());
    const look = () => void navigator.mediaDevices?.enumerateDevices().then((d) => setAll(d.filter((x) => x.deviceId)), () => {});
    look();
    navigator.mediaDevices?.addEventListener("devicechange", look);
    return () => navigator.mediaDevices?.removeEventListener("devicechange", look);
  }, [ready]);
  return { all, speakers };
}

function DeviceSelect({ kind, all, value, onPick }: { kind: Kind; all: MediaDeviceInfo[]; value: string | undefined; onPick: (id: string) => void }) {
  const some = all.filter((d) => d.kind === kind);
  return (
    <label>
      {KIND[kind].label}
      <select value={value ?? some[0]?.deviceId ?? ""} disabled={!some.length} onChange={(e) => onPick(e.target.value)}>
        {!some.length && <option value="">{KIND[kind].none}</option>}
        {some.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || `${KIND[kind].label} ${i + 1}`}
          </option>
        ))}
      </select>
    </label>
  );
}

const whyNot = (e: unknown, what: string) => {
  const name = (e as Error | undefined)?.name;
  if (name === "NotAllowedError") return `The browser isn't allowed to use your ${what}. Allow it from the address bar, then turn it on again.`;
  if (name === "NotFoundError" || name === "OverconstrainedError") return `No ${what} was found.`;
  if (name === "NotReadableError") return `Your ${what} is being used by something else.`;
  return `Couldn't use your ${what}.`;
};

export function Call({ id, title, back, people, starting, audio }: { id: string; title: string; back: string; people: string[]; /** Whether joining would start it. */ starting: boolean; /** Sound first, in a small window. */ audio: boolean }) {
  const [choice, setChoice] = useState<Choice>({ mic: true, camera: !audio, device: {}, lobby: false });
  const [small, setSmall] = useState(audio);
  const [waiting, setWaiting] = useState(false);
  /** Changes when someone stops waiting or joins again, so an answer to an earlier try is dropped. */
  const turn = useRef(0);
  const [room, setRoom] = useState<Room | null>(null);
  const [joining, setJoining] = useState(false);
  const [error, setError] = useState<string>();
  const [over, setOver] = useState<string>();
  const current = useRef<Room | null>(null);
  useEffect(
    () => () => {
      turn.current++;
      void current.current?.disconnect();
    },
    [],
  );

  async function join() {
    const mine = ++turn.current;
    setJoining(true);
    setError(undefined);
    const { mic, camera, device, lobby } = choice;
    const ask = () => joinCall(id, lobby).catch(() => ({ error: "Couldn't reach the server. Check your connection and try again." }));
    let key = await ask();
    while ("waiting" in key) {
      if (turn.current !== mine) return;
      setWaiting(true);
      await new Promise((done) => setTimeout(done, ASK_MS));
      if (turn.current !== mine) return;
      const next = await ask();
      // One lost request isn't an answer.
      if (!("error" in next && next.error.startsWith("Couldn't reach"))) key = next;
    }
    if (turn.current !== mine) return;
    setWaiting(false);
    if ("error" in key) return setJoining(false), setError(key.error);
    const r = new Room({
      // Sends and fetches only the picture sizes people have on screen.
      adaptiveStream: true,
      dynacast: true,
      audioCaptureDefaults: { ...(device.audioinput ? { deviceId: device.audioinput } : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      videoCaptureDefaults: device.videoinput ? { deviceId: device.videoinput } : {},
      ...(device.audiooutput ? { audioOutput: { deviceId: device.audiooutput } } : {}),
    });
    r.on(RoomEvent.Disconnected, (reason) => {
      setRoom(null);
      setJoining(false);
      setOver(reason === DisconnectReason.PARTICIPANT_REMOVED ? "You were taken out of the call." : reason === DisconnectReason.DUPLICATE_IDENTITY ? "You joined this call somewhere else, so it ended here." : reason === DisconnectReason.CLIENT_INITIATED ? "You left the call." : "The connection to the call was lost.");
    });
    try {
      await r.connect(key.url, key.token);
    } catch (e) {
      console.error(e);
      setJoining(false);
      return setError("Couldn't connect to the call server. Your network may be blocking it.");
    }
    current.current = r;
    setOver(undefined);
    setRoom(r);
    setJoining(false);
    // Being in without a microphone or camera is fine: the controls say what went wrong and try again.
    const [m, c] = await Promise.allSettled([mic && r.localParticipant.setMicrophoneEnabled(true), camera && r.localParticipant.setCameraEnabled(true)]);
    const problems = [m.status === "rejected" ? whyNot(m.reason, "microphone") : "", c.status === "rejected" ? whyNot(c.reason, "camera") : ""].filter(Boolean);
    if (problems.length) setError(problems.join(" "));
  }

  if (room)
    return (
      <InCall
        room={room}
        id={id}
        title={title}
        small={small}
        onGrow={() => {
          setSmall(false);
          // Only works in the window a page opened itself. Elsewhere there's room already.
          window.resizeTo(Math.min(1100, screen.availWidth), Math.min(760, screen.availHeight));
        }}
        error={error}
        onError={setError}
      />
    );
  if (waiting)
    return (
      <div className="page page--narrow" role="status">
        <h1 tabIndex={-1} ref={(e) => e?.focus()}>
          Waiting to be let in
        </h1>
        <p>A host of the call in {title} can see you&apos;re here. You&apos;ll join as soon as they let you in. Nobody can hear or see you yet.</p>
        <p>
          <button
            type="button"
            onClick={() => {
              turn.current++;
              setWaiting(false);
              setJoining(false);
            }}
          >
            Stop waiting
          </button>
        </p>
      </div>
    );
  if (over)
    return (
      <div className="page page--narrow">
        <h1 tabIndex={-1} ref={(e) => e?.focus()}>
          {over}
        </h1>
        <p className="fields">
          <button type="button" onClick={() => setOver(undefined)}>
            Join again
          </button>{" "}
          <a href={back}>Back to {title}</a>
        </p>
      </div>
    );
  return <GetReady title={title} back={back} people={people} starting={starting} audio={audio} choice={choice} onChoice={setChoice} joining={joining} error={error} onJoin={() => void join()} />;
}

/** Choosing a microphone and camera, and checking they work, before anyone can hear or see you. */
function GetReady({ title, back, people, starting, audio, choice, onChoice, joining, error, onJoin }: { title: string; back: string; people: string[]; starting: boolean; audio: boolean; choice: Choice; onChoice: (c: Choice) => void; joining: boolean; error: string | undefined; onJoin: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [allowed, setAllowed] = useState(0);
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState<{ mic?: string; camera?: string }>({});
  const { all, speakers } = useDevices(allowed);
  const { mic, camera, device } = choice;

  useEffect(() => {
    if (!mic) return setLevel(0);
    let stopped = false;
    let clean = () => {};
    navigator.mediaDevices.getUserMedia({ audio: device.audioinput ? { deviceId: { exact: device.audioinput } } : true }).then(
      (stream) => {
        const stop = () => stream.getTracks().forEach((t) => t.stop());
        if (stopped) return stop();
        setProblem((p) => ({ camera: p.camera! }));
        setAllowed((n) => n + 1);
        const audio = new AudioContext();
        const heard = audio.createAnalyser();
        audio.createMediaStreamSource(stream).connect(heard);
        const data = new Uint8Array(heard.fftSize);
        const t = setInterval(() => {
          heard.getByteTimeDomainData(data);
          setLevel(Math.min(1, Math.max(...data.map((v) => Math.abs(v - 128))) / 64));
        }, 100);
        clean = () => (clearInterval(t), void audio.close(), stop());
      },
      (e: unknown) => !stopped && setProblem((p) => ({ ...p, mic: whyNot(e, "microphone") })),
    );
    return () => {
      stopped = true;
      clean();
    };
  }, [mic, device.audioinput]);

  useEffect(() => {
    if (!camera) return;
    let stopped = false;
    let stream: MediaStream | undefined;
    navigator.mediaDevices.getUserMedia({ video: device.videoinput ? { deviceId: { exact: device.videoinput } } : true }).then(
      (s) => {
        stream = s;
        if (stopped) return s.getTracks().forEach((t) => t.stop());
        setProblem((p) => ({ mic: p.mic! }));
        setAllowed((n) => n + 1);
        if (video.current) video.current.srcObject = s;
      },
      (e: unknown) => !stopped && setProblem((p) => ({ ...p, camera: whyNot(e, "camera") })),
    );
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [camera, device.videoinput]);

  const pick = (kind: Kind) => (deviceId: string) => onChoice({ ...choice, device: { ...device, [kind]: deviceId } });
  return (
    <div className={audio ? "ready ready--small" : "ready"}>
      <h1>{audio ? "Huddle" : "Call"} in {title}</h1>
      {!audio && (
        <div className="tile tile--self">
          {camera && !problem.camera ? <video ref={video} autoPlay muted playsInline aria-label="Your camera" /> : <span className="note">{problem.camera ?? "Your camera is off"}</span>}
        </div>
      )}
      <div className="fields">
        <p className="note">{people.length ? `In it now: ${people.join(", ")}` : "Nobody's in it yet."}</p>
        <label className="check">
          <input type="checkbox" checked={mic} onChange={(e) => onChoice({ ...choice, mic: e.target.checked })} /> Microphone on
        </label>
        <DeviceSelect kind="audioinput" all={all} value={device.audioinput} onPick={pick("audioinput")} />
        {mic && !problem.mic && (
          <div>
            <div className="meter" role="img" aria-label={level > 0.05 ? "Your microphone is picking up sound" : "Your microphone isn't picking up sound"}>
              <span style={{ transform: `scaleX(${level})` }} />
            </div>
          </div>
        )}
        {problem.mic && (
          <p className="form-error" role="alert">
            {problem.mic}
          </p>
        )}
        {!audio && (
          <>
            <label className="check">
              <input type="checkbox" checked={camera} onChange={(e) => onChoice({ ...choice, camera: e.target.checked })} /> Camera on
            </label>
            <DeviceSelect kind="videoinput" all={all} value={device.videoinput} onPick={pick("videoinput")} />
          </>
        )}
        {speakers && <DeviceSelect kind="audiooutput" all={all} value={device.audiooutput} onPick={pick("audiooutput")} />}
        {starting && (
          <label className="check">
            <input type="checkbox" checked={choice.lobby} onChange={(e) => onChoice({ ...choice, lobby: e.target.checked })} /> Have others wait until I let them in
          </label>
        )}
        <button type="button" className="button--primary" onClick={onJoin} disabled={joining}>
          {joining ? "Joining…" : starting ? "Start" : "Join"}
        </button>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <p className="note">
          Calls aren&apos;t recorded. <a href={back}>Back to {title}</a>
        </p>
      </div>
    </div>
  );
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

function Media({ track, muted }: { track: Track; muted: boolean }) {
  const el = useCallback(
    (e: HTMLVideoElement | null) => {
      if (!e) return;
      track.attach(e);
      return () => void track.detach(e);
    },
    [track],
  );
  return <video ref={el} autoPlay playsInline muted={muted} aria-hidden="true" />;
}

function InCall({ room, id, title, small, onGrow, error, onError }: { room: Room; id: string; title: string; small: boolean; onGrow: () => void; error: string | undefined; onError: (e: string | undefined) => void }) {
  const [, redraw] = useState(0);
  const [said, setSaid] = useState("");
  const [quiet, setQuiet] = useState(!room.canPlaybackAudio);
  const [away, setAway] = useState(false);
  const [busy, setBusy] = useState(false);
  const sounds = useRef<HTMLDivElement>(null);
  const me = room.localParticipant;
  const { all, speakers } = useDevices(me.isMicrophoneEnabled || me.isCameraEnabled);
  const talk = useTalk(room, setSaid);
  const [panel, setPanel] = useState<"chat" | "people" | null>(null);
  const [seen, setSeen] = useState(0);
  const [note, setNote] = useState<string>();
  const [acting, setActing] = useState(false);
  const [view, setView] = useState<CallView | null>(null);
  const own = useRef(false);

  const look = useCallback(async () => {
    const v = await viewCall(id).catch(() => undefined);
    if (v !== undefined) setView(v);
  }, [id]);
  useEffect(() => {
    void look();
    const t = setInterval(() => void look(), ASK_MS);
    return () => clearInterval(t);
  }, [look]);
  // Said once for each person at the door, not every time it's looked up.
  const atDoor = view?.waiting.map((w) => w.name).join(", ") ?? "";
  useEffect(() => {
    if (atDoor) setSaid(`Waiting to be let in: ${atDoor}`);
  }, [atDoor]);
  const act = (a: CallAct) => {
    setActing(true);
    onError(undefined);
    // Shown at once. If it wasn't allowed, looking again puts it back.
    if (a.do === "rules") setView((v) => v && { ...v, lobby: a.lobby ?? v.lobby, locked: a.locked ?? v.locked });
    actInCall(id, a)
      .catch(() => ({ error: "Couldn't reach the server. Check your connection and try again." }))
      .then(async ({ error }: { error?: string }) => {
        if (error) onError(error);
        else if (a.do === "invite") setNote("Asked. It's in their inbox, and on the page they have open.");
        await look();
        setActing(false);
      });
  };
  const fails = () => onError("Couldn't send that. Check your connection and try again.");
  const mostSaid = talk.said.at(-1)?.id ?? 0;
  const unread = panel === "chat" ? 0 : talk.said.filter((m) => !m.mine && m.id > seen).length;
  const show = (which: "chat" | "people") => {
    setSeen(mostSaid);
    setPanel((p) => (p === which ? null : which));
  };

  useEffect(() => {
    const draw = () => redraw((n) => n + 1);
    const hear = (t: RemoteTrack) => {
      if (t.kind === Track.Kind.Audio && !t.attachedElements.length) sounds.current?.append(t.attach());
      draw();
    };
    const unhear = (t: RemoteTrack) => {
      if (t.kind === Track.Kind.Audio) t.detach().forEach((e) => e.remove());
      draw();
    };
    const came = (p: Participant) => (setSaid(`${p.name} joined`), draw());
    const went = (p: Participant) => (setSaid(`${p.name} left`), draw());
    const shares = (t: TrackPublication, p: Participant) => {
      if (t.source === Track.Source.ScreenShare) setSaid(`${p.name} is sharing their screen`);
      draw();
    };
    const muted = (t: TrackPublication, p: Participant) => {
      if (p === room.localParticipant && t.source === Track.Source.Microphone && !own.current) setNote("A host turned your microphone off. You can turn it on again.");
    };
    const lost = () => setAway(true);
    const found = () => (setAway(false), draw());
    const sound = () => setQuiet(!room.canPlaybackAudio);
    const DRAW = [RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.LocalTrackPublished, RoomEvent.LocalTrackUnpublished, RoomEvent.ActiveSpeakersChanged, RoomEvent.TrackUnpublished] as const;
    for (const e of DRAW) room.on(e, draw);
    room.on(RoomEvent.TrackSubscribed, hear).on(RoomEvent.TrackUnsubscribed, unhear).on(RoomEvent.ParticipantConnected, came).on(RoomEvent.ParticipantDisconnected, went).on(RoomEvent.TrackPublished, shares).on(RoomEvent.TrackMuted, muted).on(RoomEvent.Reconnecting, lost).on(RoomEvent.Reconnected, found).on(RoomEvent.AudioPlaybackStatusChanged, sound);
    // Anyone already heard before this was on screen.
    for (const p of room.remoteParticipants.values()) for (const t of p.audioTrackPublications.values()) if (t.track) hear(t.track as RemoteTrack);
    draw();
    return () => {
      for (const p of room.remoteParticipants.values()) for (const t of p.audioTrackPublications.values()) t.track?.detach().forEach((e) => e.remove());
      for (const e of DRAW) room.off(e, draw);
      room.off(RoomEvent.TrackSubscribed, hear).off(RoomEvent.TrackUnsubscribed, unhear).off(RoomEvent.ParticipantConnected, came).off(RoomEvent.ParticipantDisconnected, went).off(RoomEvent.TrackPublished, shares).off(RoomEvent.TrackMuted, muted).off(RoomEvent.Reconnecting, lost).off(RoomEvent.Reconnected, found).off(RoomEvent.AudioPlaybackStatusChanged, sound);
    };
  }, [room]);

  async function toggle(what: string, run: () => Promise<unknown>) {
    setBusy(true);
    onError(undefined);
    setNote(undefined);
    own.current = true;
    try {
      await run();
    } catch (e) {
      // Closing the browser's own "choose a screen" box isn't a problem.
      if (!(what === "screen" && (e as Error).name === "NotAllowedError")) onError(whyNot(e, what));
    }
    own.current = false;
    setBusy(false);
    redraw((n) => n + 1);
  }
  const switchTo = (kind: Kind) => (deviceId: string) => void toggle(KIND[kind].label.toLowerCase(), () => room.switchActiveDevice(kind, deviceId));

  const everyone: Participant[] = [me, ...room.remoteParticipants.values()];
  const live = (p: Participant, source: Track.Source) => {
    const t = p.getTrackPublication(source);
    return t?.track && !t.isMuted ? t.track : null;
  };
  return (
    <div className={small ? "room room--small" : "room"}>
      <div className="room__top">
        <h1 tabIndex={-1} ref={useCallback((e: HTMLHeadingElement | null) => e?.focus(), [])}>
          {small ? title : `Call in ${title}`}
        </h1>
        <span className="note">
          {everyone.length === 1 ? "Just you so far" : `${everyone.length} people`}
          {view?.locked && ", locked"}
        </span>
        {small && (
          <button type="button" className="quiet push" onClick={onGrow}>
            Larger
          </button>
        )}
      </div>
      <p className="sr-only" role="status">
        {said}
      </p>
      {away && (
        <p className="is-late" role="alert">
          The connection dropped. Reconnecting…
        </p>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {note && (
        <p className="note" role="status">
          {note}
        </p>
      )}
      {view?.waiting.map((w) => (
        <p key={w.id} className="room__door">
          <span>{w.name} is waiting to be let in.</span>
          <button type="button" disabled={acting} onClick={() => act({ do: "admit", who: w.id })} aria-label={`Let in ${w.name}`}>
            Let in
          </button>
          <button type="button" className="quiet" disabled={acting} onClick={() => act({ do: "refuse", who: w.id })} aria-label={`Turn away ${w.name}`}>
            Turn away
          </button>
        </p>
      ))}
      <div className="room__main">
        <ul className="room__tiles" aria-label="In the call">
          {everyone.flatMap((p) => {
            const screen = live(p, Track.Source.ScreenShare);
            return screen
              ? [
                  <li key={`${p.identity} screen`} className="is-screen">
                    <div className="tile tile--screen">
                      <Media track={screen} muted />
                      <span className="tile__name">{p === me ? "Your screen" : `${p.name}'s screen`}</span>
                    </div>
                  </li>,
                ]
              : [];
          })}
          {everyone.map((p) => {
            const picture = live(p, Track.Source.Camera);
            return (
              <li key={p.identity}>
                <div className={`tile${p === me ? " tile--self" : ""}${p.isSpeaking ? " tile--speaking" : ""}`}>
                  {picture ? (
                    <Media track={picture} muted />
                  ) : (
                    <span className="tile__face" aria-hidden="true">
                      {initials(p.name ?? "")}
                    </span>
                  )}
                  {talk.hands.includes(p.identity) && <span className="tile__hand">Hand raised</span>}
                  <span className="tile__name">
                    {p.name}
                    {p === me && " (you)"}
                    {!p.isMicrophoneEnabled && ", muted"}
                  </span>
                </div>
              </li>
            );
          })}
        </ul>
        {panel === "chat" && <ChatPanel talk={talk} onError={onError} />}
        {panel === "people" && <PeoplePanel view={view} everyone={everyone} me={me} hands={talk.hands} busy={acting} act={act} />}
      </div>
      <div className="room__reactions" aria-hidden="true">
        {talk.reactions.map((x) => (
          <span key={x.id}>
            {x.emoji} <small>{x.by}</small>
          </span>
        ))}
      </div>
      <div ref={sounds} hidden />
      <div className="room__bar" role="group" aria-label="Call controls">
        {quiet && (
          <button type="button" className="button--primary" onClick={() => void room.startAudio()}>
            Turn on sound
          </button>
        )}
        <button type="button" disabled={busy} aria-pressed={me.isMicrophoneEnabled} onClick={() => void toggle("microphone", () => me.setMicrophoneEnabled(!me.isMicrophoneEnabled))}>
          Microphone {me.isMicrophoneEnabled ? "on" : "off"}
        </button>
        <button type="button" disabled={busy} aria-pressed={me.isCameraEnabled} onClick={() => void toggle("camera", () => me.setCameraEnabled(!me.isCameraEnabled))}>
          Camera {me.isCameraEnabled ? "on" : "off"}
        </button>
        {typeof navigator.mediaDevices?.getDisplayMedia === "function" && (
          <button type="button" disabled={busy} aria-pressed={me.isScreenShareEnabled} onClick={() => void toggle("screen", () => me.setScreenShareEnabled(!me.isScreenShareEnabled, { audio: true }))}>
            {me.isScreenShareEnabled ? "Stop sharing" : "Share screen"}
          </button>
        )}
        <button type="button" aria-pressed={talk.hands.includes(me.identity)} onClick={() => void talk.raise(!talk.hands.includes(me.identity)).catch(fails)}>
          {talk.hands.includes(me.identity) ? "Lower hand" : "Raise hand"}
        </button>
        <Reactions onReact={(e) => void talk.react(e).catch(fails)} />
        <button type="button" aria-expanded={panel === "chat"} onClick={() => show("chat")}>
          Chat{unread > 0 && <span className="room__n"> {unread}<span className="sr-only"> new</span></span>}
        </button>
        <button type="button" aria-expanded={panel === "people"} onClick={() => show("people")}>
          People{view && view.waiting.length > 0 && <span className="room__n"> {view.waiting.length}<span className="sr-only"> waiting</span></span>}
        </button>
        <details className="room__devices">
          <summary>Devices</summary>
          <div>
            {(["audioinput", "videoinput", ...(speakers ? (["audiooutput"] as const) : [])] as const).map((k) => (
              <DeviceSelect key={k} kind={k} all={all} value={room.getActiveDevice(k)} onPick={switchTo(k)} />
            ))}
          </div>
        </details>
        <button type="button" className="leave" onClick={() => void room.disconnect()}>
          Leave
        </button>
      </div>
    </div>
  );
}
