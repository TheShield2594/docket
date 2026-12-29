"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { isApplePhone, needsInstall } from "@/lib/install";
import { thisDeviceIs } from "@/lib/this-device";
import { removeDevice, tryDevice } from "../actions";

type State = "checking" | "off" | "on" | "blocked" | "cannot" | "install";
const WORKER = "/push-worker.js";

const current = async () => (await navigator.serviceWorker.getRegistration("/"))?.pushManager.getSubscription();

/** Turns notifications on and off in this browser. It only asks for permission once someone presses the button. */
export function ThisBrowser({ publicKey, device }: { publicKey: string; /** What the server knows this browser as, if it's on here. */ device: string | null }) {
  const router = useRouter();
  const [state, setState] = useState<State>("checking");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [tried, setTried] = useState(false);
  const [apple, setApple] = useState(false);

  useEffect(() => {
    // An iPhone only offers them to apps on its Home Screen.
    if (needsInstall(thisDeviceIs())) return setState("install");
    setApple(isApplePhone(thisDeviceIs()));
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
  async function tryIt() {
    const result = await tryDevice(device!);
    if (result.error) {
      router.refresh();
      throw new Error(result.error);
    }
    setTried(true);
  }
  const run = (what: () => Promise<void>) => async () => {
    setBusy(true);
    setError(undefined);
    setTried(false);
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
              cannot: apple ? "This device can't show them yet. They need iOS 16.4 or later." : "This browser can't show notifications from here.",
              install: "On an iPhone or iPad, Docket has to be on your Home Screen first:",
            }[state]
          }
        </span>
        {state === "off" && (
          <button type="button" className="button--primary" disabled={busy} onClick={run(turnOn)}>
            Turn on in this browser
          </button>
        )}
        {state === "on" && (
          <>
            <button type="button" disabled={busy} onClick={run(tryIt)}>
              Send a test
            </button>
            <button type="button" disabled={busy} onClick={run(turnOff)}>
              Turn off
            </button>
          </>
        )}
      </p>
      {tried && <p role="status">Sent. It should show within a few seconds. If it doesn&apos;t, check that notifications are allowed for {apple ? "Docket in this device's settings, and that no Focus is on" : "this browser in this device's settings"}.</p>}
      {state === "install" && (
        <ol className="steps">
          <li>Open this page in Safari, if it isn&apos;t already.</li>
          <li>Tap Share, the square with an arrow pointing up. It may be behind the ⋯ button.</li>
          <li>Choose Add to Home Screen, then Add.</li>
          <li>Open Docket from your Home Screen. You may have to sign in again there.</li>
          <li>Come back to this page, under your name, then Notifications, and turn them on.</li>
        </ol>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}
