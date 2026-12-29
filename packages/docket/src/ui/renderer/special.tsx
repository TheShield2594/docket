import { useRef, useState, type PointerEvent } from "react";
import { optionText } from "../../engine/text";
import { ratingScale, type AddressField, type RankingField, type RatingField, type SignatureField } from "../../schema/fields";
import { MAX_ADDRESS_PART, MAX_DRAWING, readRanking, SIGNATURE_SIZE, type Address, type AddressPart, type Signature } from "../../schema/response";
import type { Common } from "./fields";

/** Controls made of several parts. Each is drawn inside a fieldset that carries the question. */
interface PartsProps<F> {
  field: F;
  common: Common;
  value: unknown;
  onChange(value: unknown): void;
}

/** A row of scores. Radio buttons underneath, so arrow keys and screen readers work as they always do. */
export function RatingInput({ field, common, value, onChange }: PartsProps<RatingField>) {
  const { min, max } = ratingScale(field);
  const stars = field.look === "stars";
  const scores = Array.from({ length: max - min + 1 }, (_, i) => min + i);
  const meaning = (n: number) => (n === min ? field.lowLabel : n === max ? field.highLabel : undefined);
  return (
    <div className={stars ? "dk-rating dk-rating--stars" : "dk-rating"}>
      <div className="dk-rating__scores">
        {scores.map((n, i) => (
          <label key={n} className={typeof value === "number" && (stars ? n <= value : n === value) ? "dk-score dk-score--on" : "dk-score"}>
            <input
              id={i === 0 ? common.id : undefined}
              name={common.name}
              type="radio"
              className="dk-score__input"
              value={n}
              checked={value === n}
              aria-invalid={common["aria-invalid"]}
              onChange={() => onChange(n)}
            />
            <span aria-hidden="true">{stars ? "★" : n}</span>
            <span className="dk-visually-hidden">
              {stars ? `${n} of ${max} stars` : n}
              {meaning(n) ? `, ${meaning(n)}` : ""}
            </span>
          </label>
        ))}
      </div>
      {(field.lowLabel || field.highLabel) && (
        <p className="dk-rating__ends dk-hint" aria-hidden="true">
          <span>{field.lowLabel && `${min}: ${field.lowLabel}`}</span>
          <span>{field.highLabel && `${max}: ${field.highLabel}`}</span>
        </p>
      )}
    </div>
  );
}

/**
 * Options are picked in order, then moved up or down. Starting with nothing picked means the
 * order the form lists them in is never mistaken for someone's answer.
 */
export function RankingInput({ field, common, value, onChange }: PartsProps<RankingField>) {
  const box = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState("");
  const ranked = readRanking(value, field.options);
  const left = field.options.filter((o) => !ranked.includes(o.value));
  const name = (v: string) => optionText(field, v, {});

  /** Buttons come and go as things move, so focus is put where the person is likely to go next. */
  function change(next: string[], about: string, focus: string) {
    onChange(next.length ? next : undefined);
    const at = next.indexOf(about);
    setSaid(at < 0 ? `${name(about)} taken out of the order.` : `${name(about)} is number ${at + 1}.`);
    requestAnimationFrame(() => {
      const find = (how: string) => box.current?.querySelector<HTMLButtonElement>(`button[data-do="${how}"]:not(:disabled)`);
      (find(focus) ?? find(`up ${about}`) ?? find(`down ${about}`) ?? find("pick") ?? box.current?.querySelector("button"))?.focus();
    });
  }
  const swap = (i: number, to: number) => {
    const next = [...ranked];
    [next[i], next[to]] = [next[to]!, next[i]!];
    change(next, ranked[i]!, `${to < i ? "up" : "down"} ${ranked[i]}`);
  };

  return (
    <div className="dk-ranking" ref={box}>
      {/* The error summary links here. */}
      <span id={common.id} tabIndex={-1} />
      {ranked.length > 0 && (
        <ol className="dk-ranking__list" aria-label="Your order">
          {ranked.map((v, i) => (
            <li key={v} className="dk-ranking__item">
              <span className="dk-ranking__name">
                <span aria-hidden="true">{i + 1}. </span>
                {name(v)}
              </span>
              <span className="dk-ranking__tools">
                <button type="button" className="dk-tool" data-do={`up ${v}`} disabled={i === 0} aria-label={`Move ${name(v)} up`} onClick={() => swap(i, i - 1)}>
                  <span aria-hidden="true">↑</span>
                </button>
                <button type="button" className="dk-tool" data-do={`down ${v}`} disabled={i === ranked.length - 1} aria-label={`Move ${name(v)} down`} onClick={() => swap(i, i + 1)}>
                  <span aria-hidden="true">↓</span>
                </button>
                <button type="button" className="dk-tool" aria-label={`Take ${name(v)} out of the order`} onClick={() => change(ranked.filter((x) => x !== v), v, "pick")}>
                  <span aria-hidden="true">×</span>
                </button>
              </span>
            </li>
          ))}
        </ol>
      )}
      {left.length > 0 && (
        <>
          <p className="dk-hint">{ranked.length ? "Choose what comes next." : "Choose what comes first."}</p>
          <div className="dk-ranking__left">
            {left.map((o) => (
              <button key={o.value} type="button" className="dk-button dk-button--secondary" data-do="pick" onClick={() => change([...ranked, o.value], o.value, "pick")}>
                {o.label}
              </button>
            ))}
          </div>
        </>
      )}
      <p className="dk-visually-hidden" role="status">
        {said}
      </p>
    </div>
  );
}

const PARTS: { part: AddressPart; label: string; autoComplete: string; optional?: boolean }[] = [
  { part: "line1", label: "Address line 1", autoComplete: "address-line1" },
  { part: "line2", label: "Address line 2", autoComplete: "address-line2", optional: true },
  { part: "city", label: "Town or city", autoComplete: "address-level2" },
  { part: "region", label: "State, county or region", autoComplete: "address-level1", optional: true },
  { part: "postcode", label: "Postcode or ZIP code", autoComplete: "postal-code", optional: true },
  { part: "country", label: "Country", autoComplete: "country-name" },
];

export function AddressInput({ field, common, value, onChange }: PartsProps<AddressField>) {
  const address = (value ?? {}) as Address;
  return (
    <div className="dk-parts">
      {PARTS.filter((p) => p.part !== "country" || field.askCountry).map(({ part, label, autoComplete, optional }, i) => {
        const id = i === 0 ? common.id : `${common.id}-${part}`;
        return (
          <div key={part} className={`dk-part dk-part--${part}`}>
            <label htmlFor={id} className="dk-label dk-label--small">
              {label}
              {optional && <span className="dk-optional"> (optional)</span>}
            </label>
            <input
              id={id}
              name={`${common.name}.${part}`}
              className="dk-input"
              autoComplete={field.autofill ? autoComplete : "off"}
              maxLength={MAX_ADDRESS_PART}
              aria-invalid={common["aria-invalid"]}
              value={address[part] ?? ""}
              onChange={(e) => {
                const next = { ...address, [part]: e.target.value };
                if (!e.target.value) delete next[part];
                onChange(Object.keys(next).length ? next : undefined);
              }}
            />
          </div>
        );
      })}
    </div>
  );
}

export function SignatureInput({ field, common, value, onChange }: PartsProps<SignatureField>) {
  const signature = (value ?? {}) as Partial<Signature>;
  const pad = useRef<SVGSVGElement>(null);
  /** The line being drawn. It only becomes part of the answer when the pen is lifted. */
  const [line, setLine] = useState("");
  const live = useRef({ path: "", x: 0, y: 0, pointer: null as number | null });
  const drawing = signature.drawing ?? "";
  const set = (next: { name?: string; drawing?: string | undefined }) => {
    const { name = "", drawing: drawn } = { ...signature, ...next };
    onChange(name || drawn ? { name, ...(drawn ? { drawing: drawn } : {}) } : undefined);
  };

  const point = (e: PointerEvent) => {
    const r = pad.current!.getBoundingClientRect();
    const within = (at: number, size: number, max: number) => Math.round(Math.min(1, Math.max(0, size ? at / size : 0)) * max);
    return { x: within(e.clientX - r.left, r.width, SIGNATURE_SIZE.width), y: within(e.clientY - r.top, r.height, SIGNATURE_SIZE.height) };
  };
  const add = (command: "M" | "L", p: { x: number; y: number }) => {
    const step = `${command}${p.x} ${p.y}`;
    if (drawing.length + live.current.path.length + step.length > MAX_DRAWING) return;
    live.current = { ...live.current, ...p, path: live.current.path + step };
    setLine(live.current.path);
  };
  const start = (e: PointerEvent) => {
    if (e.button !== 0 || live.current.pointer !== null) return;
    e.preventDefault();
    pad.current!.setPointerCapture?.(e.pointerId);
    const p = point(e);
    live.current = { path: "", ...p, pointer: e.pointerId };
    add("M", p);
    // A dot, if it goes no further.
    add("L", p);
  };
  const move = (e: PointerEvent) => {
    if (live.current.pointer !== e.pointerId) return;
    const p = point(e);
    if (Math.hypot(p.x - live.current.x, p.y - live.current.y) >= 3) add("L", p);
  };
  const end = (e: PointerEvent) => {
    if (live.current.pointer !== e.pointerId) return;
    const { path } = live.current;
    live.current = { path: "", x: 0, y: 0, pointer: null };
    setLine("");
    if (path) set({ drawing: drawing + path });
  };

  return (
    <div className="dk-signature">
      <label htmlFor={common.id} className="dk-label dk-label--small">
        Type your full name to sign
      </label>
      <input
        id={common.id}
        name={common.name}
        className="dk-input"
        autoComplete="off"
        maxLength={MAX_ADDRESS_PART}
        aria-describedby={common["aria-describedby"]}
        aria-invalid={common["aria-invalid"]}
        aria-required={common["aria-required"]}
        value={signature.name ?? ""}
        onChange={(e) => set({ name: e.target.value })}
      />
      {!field.typedOnly && (
        <>
          <p className="dk-hint dk-signature__or">You can also draw it here with a finger, pen or mouse (optional).</p>
          <svg
            ref={pad}
            className="dk-pad"
            viewBox={`0 0 ${SIGNATURE_SIZE.width} ${SIGNATURE_SIZE.height}`}
            role="img"
            aria-label={drawing ? "Space to draw your signature: drawn" : "Space to draw your signature: empty"}
            onPointerDown={start}
            onPointerMove={move}
            onPointerUp={end}
            onPointerCancel={end}
          >
            <path d={drawing + line} />
          </svg>
          {drawing && (
            <button
              type="button"
              className="dk-button dk-button--link"
              onClick={() => {
                set({ drawing: undefined });
                document.getElementById(common.id)?.focus();
              }}
            >
              Clear the drawing
            </button>
          )}
        </>
      )}
    </div>
  );
}
