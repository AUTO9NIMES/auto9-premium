import { NextResponse } from "next/server";
import { processAutomationOutbox } from "@/app/lib/automation-outbox-worker";
import { runAutomationScheduler, type SchedulerResult } from "@/app/lib/automation-scheduler";
import { resolveCurrentBusinessContext } from "@/app/lib/business";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function isAuthorized(request: Request): boolean {
  const secret = process.env.CRON_SECRET?.trim();

  if (!secret) {
    return false;
  }

  return request.headers.get("authorization") === `Bearer ${secret}`;
}

export async function GET(request: Request) {
  if (!isAuthorized(request)) {
    return NextResponse.json(
      { error: "Unauthorized" },
      { status: 401 },
    );
  }

  // 1. Plan reminders/follow-ups that are due now (idempotent by dedup key).
  //    A planning failure never blocks delivery of already queued events.
  let scheduler: SchedulerResult | { error: string };
  try {
    const { businessId } = await resolveCurrentBusinessContext();
    scheduler = await runAutomationScheduler(businessId);
  } catch {
    scheduler = { error: "automation_scheduler_failed" };
  }

  // 2. Deliver through the existing outbox engine.
  try {
    const result = await processAutomationOutbox();

    const ok = result.settlementFailures === 0 && !("error" in scheduler);

    return NextResponse.json(
      {
        ok,
        ...result,
        scheduler,
      },
      {
        status: ok ? 200 : 500,
      },
    );
  } catch {
    return NextResponse.json(
      {
        ok: false,
        error: "Automation outbox processing failed.",
      },
      { status: 500 },
    );
  }
}
