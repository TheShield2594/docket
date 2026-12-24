/**
 * Shows notifications while the app is closed. Only installed once someone turns them on.
 * It doesn't touch the pages themselves, and keeps nothing.
 */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let said = {};
  try {
    said = e.data.json();
  } catch {
    // Browsers want something shown for every push, so say the least there is to say.
  }
  e.waitUntil(self.registration.showNotification("Platform", { body: said.body || "Something is waiting for you.", tag: said.tag || "waiting", data: { url: said.url || "/inbox" } }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/inbox", self.location.origin);
  if (url.origin !== self.location.origin) return;
  e.waitUntil(
    (async () => {
      // A tab that's there already may have something half written in it, so only one on that page is used.
      const open = await self.clients.matchAll({ type: "window" });
      const there = open.find((c) => new URL(c.url).pathname === url.pathname);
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
      await fetch("/api/notifications/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: next, replaces: e.oldSubscription?.endpoint, tz: Intl.DateTimeFormat().resolvedOptions().timeZone }),
      });
    })(),
  );
});
