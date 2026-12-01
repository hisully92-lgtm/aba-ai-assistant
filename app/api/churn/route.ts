import { NextResponse } from "next/server";
import { detectChurnRisks } from "@/lib/analytics/churnRisk";
import { toErrorResponse } from "@/lib/errors";
import { supabaseAdmin } from "@/lib/supabase/server";

const PLATFORM_COMPANY_ID = "fcb8cbb2-4136-4d02-ba09-5355cc888189";

// Allowed: internal worker calls (secret stays server-side), or a signed-in
// admin of the platform company. The browser no longer needs the worker secret.
async function isAuthorized(req: Request): Promise<boolean> {
  const secret = req.headers.get("x-worker-secret");
  if (secret && secret === process.env.WORKER_SECRET) return true;

  const token = req.headers.get("authorization")?.replace("Bearer ", "");
  if (!token) return false;
  const { data } = await supabaseAdmin.auth.getUser(token);
  const user = data?.user;
  if (!user) return false;
  const { data: cu } = await supabaseAdmin
    .from("company_users")
    .select("role")
    .eq("user_id", user.id)
    .eq("company_id", PLATFORM_COMPANY_ID)
    .eq("status", "active")
    .maybeSingle();
  return cu?.role === "admin";
}

export async function GET(req: Request) {
  try {
    if (!(await isAuthorized(req))) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const risks = await detectChurnRisks();
    return NextResponse.json({ success: true, risks, total: risks.length });

  } catch (err: unknown) {
    const { error, status } = toErrorResponse(err);
    return NextResponse.json({ error }, { status });
  }
}