/**
 * Shows notifications while the app is closed. Only installed once someone turns them on.
 * It doesn't touch the pages themselves, and keeps nothing.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

const DEVICES = "/api/notifications/devices";
const GENERIC = "Something is waiting for you.";

/** True or false when the server says so, and null when it can't be asked. Signing out turns them off. */
async function stillOn() {
  try {
    const { status } = await fetch(DEVICES, { cache: "no-store", signal: AbortSignal.timeout(5000) });
    return status === 204 ? true : status === 410 ? false : null;
  } catch {
    return null;
  }
}
const stop = async () => (await self.registration.pushManager.getSubscription())?.unsubscribe();

self.addEventListener("push", (e) => {
  let said = {};
  try {
    said = e.data.json();
  } catch {
    // Browsers want something shown for every push, so say the least there is to say.
  }
  e.waitUntil(
    (async () => {
      const on = await stillOn();
      if (on === false) return stop();
      // Without an answer someone else may be here by now, so it doesn't say what it's about.
      const body = (on && said.body) || GENERIC;
      await self.registration.showNotification("Docket", { body, icon: "/icons/192.png", badge: "/icons/badge-96.png", tag: said.tag || "waiting", data: { url: said.url || "/inbox", join: said.join }, ...(on && said.join ? { actions: [{ action: "join", title: "Join" }] } : {}) });
    })(),
  );
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL((e.action === "join" && e.notification.data?.join) || e.notification.data?.url || "/inbox", self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(
    (async () => {
      // A tab that's there already may have something half written in it, so only one on that page is used.
      const open = await self.clients.matchAll({ type: "window" });
      const there = open.find((c) => c.url.split("#")[0] === url.href.split("#")[0]);
      await (there ? there.focus() : self.clients.openWindow(url.href));
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (e) => {
  e.waitUntil(
    (async () => {
      const options = e.oldSubscription?.options;
      const next = e.newSubscription ?? (options && (await self.registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: options.applicationServerKey })));
      if (!next) return;
      const { status } = await fetch(DEVICES, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ subscription: next }) });
      // Turned off from somewhere else, or by signing out.
      if (status === 410) await next.unsubscribe();
    })(),
  );
});
