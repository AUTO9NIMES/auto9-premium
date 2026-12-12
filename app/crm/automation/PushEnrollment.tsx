"use client";

import { useEffect, useState } from "react";

type State = "loading" | "unsupported" | "install" | "denied" | "off" | "on" | "missing_key" | "error";

function base64UrlToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padding = "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob((value + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function isStandalone(): boolean {
  return window.matchMedia?.("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
}

function isIos(): boolean {
  return /iPhone|iPad|iPod/.test(navigator.userAgent);
}

export default function PushEnrollment() {
  const [state, setState] = useState<State>("loading");

  useEffect(() => {
    (async () => {
      if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
        setState(isIos() && !isStandalone() ? "install" : "unsupported");
        return;
      }
      if (Notification.permission === "denied") return setState("denied");
      const registration = await navigator.serviceWorker.getRegistration("/crm/");
      const subscription = await registration?.pushManager.getSubscription();
      setState(subscription ? "on" : "off");
    })().catch(() => setState("error"));
  }, []);

  async function enable() {
    try {
      const keyResponse = await fetch("/api/crm/push", { cache: "no-store" });
      const { publicKey } = (await keyResponse.json()) as { publicKey: string | null };
      if (!publicKey) return setState("missing_key");
      const permission = await Notification.requestPermission();
      if (permission !== "granted") return setState(permission === "denied" ? "denied" : "off");
      const registration = await navigator.serviceWorker.register("/crm-sw.js", { scope: "/crm/" });
      await navigator.serviceWorker.ready;
      const subscription = (await registration.pushManager.getSubscription())
        ?? (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: base64UrlToUint8Array(publicKey) }));
      const response = await fetch("/api/crm/push", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(subscription.toJSON()) });
      setState(response.ok ? "on" : "error");
    } catch {
      setState("error");
    }
  }

  async function disable() {
    try {
      const registration = await navigator.serviceWorker.getRegistration("/crm/");
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) {
        await fetch("/api/crm/push", { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ endpoint: subscription.endpoint }) });
        await subscription.unsubscribe();
      }
      setState("off");
    } catch {
      setState("error");
    }
  }

  const messages: Record<State, string> = {
    loading: "Vérification…",
    unsupported: "Ce navigateur ne gère pas les notifications push.",
    install: "Sur iPhone : ouvre le CRM dans Safari → Partager → « Sur l’écran d’accueil », puis ouvre AUTO 9 depuis l’icône et reviens ici.",
    denied: "Notifications refusées. Réactive-les dans Réglages → Notifications → AUTO 9.",
    off: "Cet appareil ne reçoit pas encore les notifications.",
    on: "Cet appareil reçoit les notifications AUTO 9.",
    missing_key: "Clés VAPID absentes côté serveur (VAPID_PUBLIC_KEY / VAPID_PRIVATE_KEY).",
    error: "Activation impossible pour le moment. Réessaie.",
  };

  return (
    <div className="space-y-3">
      <p className="text-sm text-white/60">{messages[state]}</p>
      {state === "off" && (
        <button type="button" onClick={enable} className="rounded-lg border border-emerald-300/40 bg-[#176b4a] px-4 py-2.5 text-sm font-medium text-white">
          Activer sur cet appareil
        </button>
      )}
      {state === "on" && (
        <button type="button" onClick={disable} className="rounded-lg border border-white/15 px-4 py-2.5 text-sm text-white/70">
          Désactiver sur cet appareil
        </button>
      )}
    </div>
  );
}
