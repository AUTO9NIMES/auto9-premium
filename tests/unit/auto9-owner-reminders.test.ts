import { beforeEach, describe, expect, it, vi } from "vitest";
import { planOwnerReminders, type OwnerPlanningEntry } from "../../app/lib/owner-reminders-plan";

vi.mock("server-only", () => ({}));

const entry = (patch: Partial<OwnerPlanningEntry>): OwnerPlanningEntry => ({ id: "calendar:e1", title: "Formule Duo", date: "2026-12-14", time: "14:00", ...patch });
const keys = (now: string, today: OwnerPlanningEntry[] = [], tomorrow: OwnerPlanningEntry[] = [], missing: string[] | null = null) =>
  planOwnerReminders({ now: new Date(now), today, tomorrow, missingDateNames: missing }).map((r) => r.key);

describe("owner reminder planning (Europe/Paris)", () => {
  const day = [entry({ date: "2026-12-14", time: "09:30" }), entry({ id: "appointment:a1", date: "2026-12-14", time: "14:00", title: "Intérieur" })];

  it("sends the day programme from 8h to noon, never on an empty day", () => {
    expect(keys("2026-12-14T06:59:00Z", day)).toEqual([]); // 07:59
    expect(keys("2026-12-14T07:05:00Z", day)).toEqual(["daily_digest:2026-12-14"]);
    expect(keys("2026-12-14T11:00:00Z", day)).toEqual([]); // 12:00, digest window closed
    expect(keys("2026-12-14T07:05:00Z", [])).toEqual([]);
  });

  it("lists the programme sorted by time", () => {
    const [digest] = planOwnerReminders({ now: new Date("2026-12-14T07:05:00Z"), today: [...day].reverse(), tomorrow: [], missingDateNames: null });
    expect(digest.title).toBe("Aujourd’hui : 2 rendez-vous");
    expect(digest.body).toBe("09:30 · Formule Duo\n14:00 · Intérieur");
  });

  it("follows daylight saving time", () => {
    const summer = [entry({ date: "2026-07-01", time: "10:00" })];
    expect(keys("2026-07-01T05:59:00Z", summer)).toEqual([]);
    expect(keys("2026-07-01T06:01:00Z", summer)).toEqual(["daily_digest:2026-07-01"]);
  });

  it("alerts about undated files at 8h", () => {
    expect(keys("2026-12-14T07:10:00Z", [], [], ["Paul", "Marie"])).toEqual(["missing_date:2026-12-14"]);
    expect(keys("2026-12-14T07:10:00Z", [], [], [])).toEqual([]);
  });

  it("sends tomorrow's programme at 18h", () => {
    const next = [entry({ date: "2026-12-15", time: "09:00" })];
    expect(keys("2026-12-14T16:59:00Z", [], next)).toEqual([]);
    expect(keys("2026-12-14T17:00:00Z", [], next)).toEqual(["previous_evening:2026-12-15"]);
    expect(keys("2026-12-14T22:00:00Z", [], next)).toEqual([]); // 23:00
  });

  it("notifies one hour before; a moved appointment gets a new key", () => {
    const at14 = [entry({ id: "appointment:a1", time: "14:00" })];
    expect(keys("2026-12-14T11:59:00Z", at14)).toEqual([]); // 12:59
    expect(keys("2026-12-14T12:00:00Z", at14)).toEqual(["one_hour:appointment:a1:2026-12-14T14:00"]);
    expect(keys("2026-12-14T13:00:00Z", at14)).toEqual([]); // started
    const moved = [entry({ id: "appointment:a1", time: "15:00" })];
    expect(keys("2026-12-14T12:00:00Z", moved)).toEqual([]);
    expect(keys("2026-12-14T13:10:00Z", moved)).toEqual(["one_hour:appointment:a1:2026-12-14T15:00"]);
  });

  it("ignores appointments without a time", () => {
    expect(keys("2026-12-14T12:30:00Z", [entry({ time: null })])).toEqual([]);
  });

  it("is deterministic across ticks (stable keys)", () => {
    expect(keys("2026-12-14T07:01:00Z", day)).toEqual(keys("2026-12-14T07:11:00Z", day));
  });
});

// ---------- runner ----------
const blobs = new Map<string, string>();
class BlobNotFoundError extends Error {}
const sendNotification = vi.fn();
const supabaseRest = vi.fn();
const loadSharedPlanning = vi.fn();

vi.mock("@vercel/blob", () => ({
  BlobNotFoundError,
  head: async (path: string) => { if (!blobs.has(path)) throw new BlobNotFoundError(); return { url: `https://blob.test/${path}` }; },
  put: async (path: string, body: string, options: { allowOverwrite?: boolean }) => {
    if (blobs.has(path) && !options.allowOverwrite) throw new Error("exists");
    blobs.set(path, body); return { url: `https://blob.test/${path}` };
  },
  del: async (path: string) => { blobs.delete(path); },
}));
vi.mock("web-push", () => ({ default: { sendNotification: (...args: unknown[]) => sendNotification(...args) } }));
vi.mock("../../app/lib/supabase", () => ({ supabaseRest: (...args: unknown[]) => supabaseRest(...args) }));
vi.mock("../../app/lib/shared-planning", () => ({ loadSharedPlanning: (...args: unknown[]) => loadSharedPlanning(...args) }));

describe("owner reminders runner", () => {
  beforeEach(() => {
    blobs.clear();
    sendNotification.mockReset().mockResolvedValue({});
    supabaseRest.mockReset().mockResolvedValue([]);
    loadSharedPlanning.mockReset().mockImplementation(async (_b: string, from: string) => (from === "2026-12-14" ? [entry({ id: "appointment:a1", time: "14:00" })] : []));
    process.env.AUTO9_REMINDERS_SECRET = "test-secret";
    process.env.VAPID_PUBLIC_KEY = "pub";
    process.env.VAPID_PRIVATE_KEY = "priv";
    delete process.env.AUTO9_OWNER_REMINDERS;
    vi.stubGlobal("fetch", async (url: string) => {
      const path = String(url).replace("https://blob.test/", "").split("?")[0];
      return { ok: blobs.has(path), json: async () => JSON.parse(blobs.get(path) ?? "[]") };
    });
  });

  async function setup() {
    const mod = await import("../../app/lib/owner-reminders");
    await mod.addSubscription({ endpoint: "https://push.apple.com/abc", keys: { p256dh: "p".repeat(40), auth: "a".repeat(16) } });
    return mod;
  }

  it("sends each due reminder once, even across several ticks", async () => {
    const { runOwnerReminders } = await setup();
    const first = await runOwnerReminders("biz", new Date("2026-12-14T07:05:00Z"));
    const second = await runOwnerReminders("biz", new Date("2026-12-14T07:15:00Z"));
    expect(first).toMatchObject({ devices: 1, due: 1, sent: 1, skipped: 0 });
    expect(second).toMatchObject({ due: 1, sent: 0, skipped: 1 });
    expect(sendNotification).toHaveBeenCalledTimes(1);
  });

  it("retries on the next tick when no device received it", async () => {
    const { runOwnerReminders } = await setup();
    sendNotification.mockRejectedValueOnce(Object.assign(new Error("down"), { statusCode: 500 }));
    expect(await runOwnerReminders("biz", new Date("2026-12-14T12:01:00Z"))).toMatchObject({ failed: 1, sent: 0 });
    expect(await runOwnerReminders("biz", new Date("2026-12-14T12:11:00Z"))).toMatchObject({ sent: 1 });
  });

  it("drops expired devices and never writes to the database", async () => {
    const mod = await setup();
    sendNotification.mockRejectedValue(Object.assign(new Error("gone"), { statusCode: 410 }));
    await mod.runOwnerReminders("biz", new Date("2026-12-14T07:05:00Z"));
    expect(await mod.loadSubscriptions()).toEqual([]);
    const writes = supabaseRest.mock.calls.filter((call) => call[1] !== "GET");
    expect(writes).toEqual([]);
  });

  it("does nothing when switched off or without devices", async () => {
    const mod = await import("../../app/lib/owner-reminders");
    expect(await mod.runOwnerReminders("biz", new Date("2026-12-14T07:05:00Z"))).toMatchObject({ devices: 0, due: 0 });
    process.env.AUTO9_OWNER_REMINDERS = "off";
    expect(await mod.runOwnerReminders("biz", new Date("2026-12-14T07:05:00Z"))).toMatchObject({ enabled: false });
    expect(sendNotification).not.toHaveBeenCalled();
  });

  it("stores data under a secret-derived path", async () => {
    await setup();
    const [path] = [...blobs.keys()];
    expect(path).toMatch(/^owner-reminders\/[0-9a-f]{32}\/subscriptions\.json$/);
  });
});
