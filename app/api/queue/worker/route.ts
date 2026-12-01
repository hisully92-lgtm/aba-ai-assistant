import { NextResponse } from "next/server";
import { runPendingJobs } from "@/lib/worker/jobRunner";
import { logEvent } from "@/lib/observability/logEvent";
import { logAudit } from "@/lib/observability/logAudit";
import { toErrorResponse } from "@/lib/errors";

async function safe(fn: any, ...args: any[]) {
  try { await fn(...args); } catch {}
}

function isAuthorized(req: Request): boolean {
  // Vercel cron sends GET with "Authorization: Bearer <CRON_SECRET>" (same as the other cron routes).
  const isVercelCron =
    !!process.env.CRON_SECRET &&
    req.headers.get("authorization") === `Bearer ${process.env.CRON_SECRET}`;
  const workerSecret = req.headers.get("x-worker-secret");
  const isWorkerSecret = workerSecret === process.env.WORKER_SECRET;
  return isVercelCron || isWorkerSecret;
}

export async function POST(req: Request) {
  try {
    if (!isAuthorized(req)) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const { processed, succeeded, failed, skipped } = await runPendingJobs(10);

    await safe(logEvent, {
      userId: "worker",
      type: "queue",
      event: "worker_run_complete",
      metadata: { processed, succeeded, failed, skipped },
    });

    await safe(logAudit, {
      userId: "worker",
      action: "queue.worker_run",
      resource: "jobs",
      metadata: { processed, succeeded, failed, skipped },
    });

    return NextResponse.json({ success: true, processed, succeeded, failed, skipped });

  } catch (err: unknown) {
    await safe(logEvent, {
      userId: "worker",
      type: "error",
      event: "worker_run_failed",
      metadata: { error: err instanceof Error ? err.message : "unknown" },
    });

    const { error, status } = toErrorResponse(err);
    return NextResponse.json({ error }, { status });
  }
}

// Vercel cron jobs call routes with GET. Without this, every scheduled run got a 405
// and queued AI notes were never processed.
export async function GET(req: Request) {
  return POST(req);
}
