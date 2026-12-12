/* AUTO 9 CRM — service worker dédié aux notifications push du gérant.
   Aucune mise en cache : il ne fait que recevoir et afficher les notifications. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data ? event.data.text() : "" }; }
  const title = data.title || "AUTO 9";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    tag: data.tag || undefined,
    icon: "/crm-icon-192.png",
    badge: "/crm-icon-192.png",
    data: { url: data.url || "/crm" },
  }));
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  let target = "/crm";
  try {
    const url = new URL(event.notification.data && event.notification.data.url || "/crm", self.location.origin);
    if (url.origin === self.location.origin) target = url.pathname + url.search;
  } catch { /* keep default */ }
  event.waitUntil((async () => {
    const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const client of windows) {
      if ("focus" in client) { await client.focus(); if ("navigate" in client) await client.navigate(target); return; }
    }
    await self.clients.openWindow(target);
  })());
});
