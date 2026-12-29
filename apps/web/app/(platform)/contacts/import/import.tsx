"use client";

import type { ImportReport } from "@platform/team/server";
import { useState } from "react";
import Link from "@/components/link";
import { PickFiles } from "@/components/upload";

type Choice = "skip" | "add" | "fill";
const people = (n: number) => `${n.toLocaleString("en-GB")} ${n === 1 ? "person" : "people"}`;

async function send(file: File, choices?: Record<number, Choice>, like?: ReadonlyMap<number, string | null>): Promise<ImportReport> {
  const form = new FormData();
  form.set("file", file);
  if (choices) for (const what of ["add", "fill"]) form.set(what, Object.entries(choices).flatMap(([row, c]) => (c !== what ? [] : what === "add" ? [row] : [`${row}:${like?.get(Number(row)) ?? ""}`])).join());
  else form.set("preview", "1");
  let res: Response;
  try {
    res = await fetch("/api/contacts/import", { method: "POST", body: form });
  } catch {
    throw new Error("Couldn't reach the server. Check your connection and try again.");
  }
  const body = (await res.json().catch(() => ({}))) as ImportReport & { error?: string };
  if (!res.ok) throw new Error(body.error ?? "That file couldn't be read.");
  return body;
}

/** Looks through a file first, asks about whoever is probably here already, then imports it. */
export function ImportContacts() {
  const [file, setFile] = useState<File>();
  const [plan, setPlan] = useState<ImportReport>();
  const [done, setDone] = useState<ImportReport>();
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const report = done ?? plan;
  const chosen = Object.values(choices).filter((c) => c !== "skip").length;
  const all = (c: Choice) => setChoices(Object.fromEntries((plan?.duplicates ?? []).map((d) => [d.row, (c === "add" && !d.canAdd) || (c === "fill" && !d.like.id) ? "skip" : c])));
  return (
    <>
      <PickFiles
        accept=".csv,.tsv,.vcf,text/csv,text/vcard"
        className={report ? undefined : "button--primary"}
        disabled={busy}
        onFile={async (f) => {
          setDone(undefined);
          setPlan(undefined);
          setChoices({});
          setError("");
          setPlan(await send(f));
          setFile(f);
        }}
      >
        {report ? "Choose another file" : "Choose a file"}
      </PickFiles>
      {report && (
        <div aria-live="polite">
          <h2>{done ? "Imported" : `What ${file?.name ?? "it"} would do`}</h2>
          <ul>
            <li>
              {done ? "Added" : "Adds"} {people(report.added)}.
            </li>
            {report.filled > 0 && <li>{done ? "Filled in" : "Fills in"} {people(report.filled)} already here.</li>}
            {report.duplicates.length > 0 && <li>{people(report.duplicates.length)} {report.duplicates.length === 1 ? "is" : "are"} probably here already{done ? ", and nothing was done with them" : ". Choose what to do with each below"}.</li>}
            {report.skipped.length > 0 && <li>{done ? "Skipped" : "Skips"} {report.skipped.length === 1 ? "1 row" : `${report.skipped.length} rows`}.</li>}
            {report.ignored.length > 0 && <li>Leaves out columns that aren&apos;t known here: {report.ignored.join(", ")}.</li>}
          </ul>
          {report.duplicates.length > 0 && (
            <section aria-labelledby="dup-h">
              <h2 id="dup-h">Probably here already</h2>
              {!done && report.duplicates.length > 1 && (
                <p className="inline">
                  For all of them:
                  <button type="button" onClick={() => all("skip")}>
                    Leave out
                  </button>
                  <button type="button" onClick={() => all("fill")}>
                    Fill in
                  </button>
                  <button type="button" onClick={() => all("add")}>
                    Add anyway
                  </button>
                </p>
              )}
              <ul className="rows">
                {report.duplicates.map((d) => (
                  <li key={d.row} className="row">
                    <span className="row__main">
                      <span className="row__line">
                        {d.name} <span className="note">row {d.row}</span>
                      </span>
                      <span className="row__sub">
                        Like {d.like.id ? <Link href={`/contacts/${d.like.id}`}>{d.like.name}</Link> : `${d.like.name} in row ${d.like.row}`}: {d.why.join(", ").toLowerCase()}
                      </span>
                    </span>
                    {!done && (
                      <select aria-label={`What to do with ${d.name}, row ${d.row}`} value={choices[d.row] ?? "skip"} onChange={(e) => setChoices({ ...choices, [d.row]: e.target.value as Choice })}>
                        <option value="skip">Leave out</option>
                        {d.like.id && <option value="fill">Fill in what {d.like.name} doesn&apos;t have</option>}
                        {d.canAdd && <option value="add">Add anyway</option>}
                      </select>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {report.skipped.length > 0 && (
            <section aria-labelledby="skip-h">
              <h2 id="skip-h">Skipped rows</h2>
              <ul>
                {report.skipped.map((x) => (
                  <li key={x.row}>
                    Row {x.row}
                    {x.name && ` (${x.name})`}: {x.why}
                  </li>
                ))}
              </ul>
            </section>
          )}
          {done ? (
            <p>
              <Link href="/contacts">See your contacts</Link>
            </p>
          ) : (
            <p>
              <button
                type="button"
                className="button--primary"
                disabled={busy || !file || report.added + chosen === 0}
                onClick={async () => {
                  setBusy(true);
                  setError("");
                  try {
                    setDone(await send(file!, choices, new Map(plan!.duplicates.map((d) => [d.row, d.like.id]))));
                  } catch (e) {
                    setError(e instanceof Error ? e.message : "That didn't work. Try again.");
                  }
                  setBusy(false);
                }}
              >
                {busy ? "Importing…" : "Import"}
              </button>
            </p>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
