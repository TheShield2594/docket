"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { removeDevice } from "../actions";

type State = "checking" | "off" | "on" | "blocked" | "cannot";
const WORKER = "/push-worker.js";

const current = async () => (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();

/** Turns notifications on and off in this browser. It only asks for permission once someone presses the button. */
export function ThisBrowser({ publicKey, device }: { publicKey: string; /** What the server knows this browser as, if it's on here. */ device: string | null }) {
  const router = useRouter();
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (!("serviceWorker" in navigator && "PushManager" in window && "Notification" in window)) return setState("cannot");
    if (Notification.permission === "denied") return setState("blocked");
    void current()
      .catch(() => null)
      .then((s) => setState(s && device ? "on" : "off"));
  }, [device]);

  async function turnOn() {
    if ((await Notification.requestPermission()) !== "granted") return setState(Notification.permission === "denied" ? "blocked" : "off");
    await navigator.serviceWorker.register(WORKER);
    const { pushManager } = await navigator.serviceWorker.ready;
    // One from before may be for other keys, or someone else.
    await (await pushManager.getSubscription())?.unsubscribe();
    const subscription = await pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
    const res = await fetch("/api/notifications/devices", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }) });
    if (!res.ok) {
      await subscription.unsubscribe();
      throw new Error(res.status === 400 ? await res.text() : "The server couldn't turn them on. Try again.");
    }
    router.refresh();
  }
  async function turnOff() {
    const result = await removeDevice(device!);
    if (result.error) throw new Error(result.error);
    await (await current())?.unsubscribe();
  }
  const run = (what: () => Promise<void>) => async () => {
    setBusy(true);
    setError(undefined);
    try {
      await what();
    } catch (e) {
      setError(e instanceof DOMException ? "This browser couldn't turn them on. It may be private browsing, or its push service may be out of reach." : (e as Error).message);
    }
    setBusy(false);
  };

  return (
    <>
      <p className="inline">
        <span role="status">
          {
            {
              checking: "Checking this browser…",
              on: "On in this browser.",
              off: "Off in this browser.",
              blocked: "Blocked in this browser. Allow notifications for this site in its settings, then open this page again.",
              cannot: "This browser can't show notifications from here.",
            }[state]
          }
        </span>
        {state === "off" && (
          <button type="button" className="button--primary" disabled={busy} onClick={run(turnOn)}>
            Turn on in this browser
          </button>
        )}
        {state === "on" && (
          <button type="button" disabled={busy} onClick={run(turnOff)}>
            Turn off
          </button>
        )}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
