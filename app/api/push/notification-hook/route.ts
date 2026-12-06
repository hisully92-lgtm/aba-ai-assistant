import { NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseAdmin";
import { sendPushToUsers } from "@/lib/push-server";

/**
 * Called by the database (pg_net) right after an approval-related notification
 * is created. Sends it as a push to the person's phone (Expo) and browser (web push).
 *
 * No secret is needed: it only pushes a real, unsent notification created in the
 * last 10 minutes, to its own owner, and marks it sent so it can't be repeated.
 */
const PUSH_KINDS = ["time_change_request", "time_change_decision", "mastery_advancement", "session_review"];

export async function POST(req: Request) {
  try {
    const { notification_id } = await req.json();
    if (!notification_id) return NextResponse.json({ error: "notification_id required" }, { status: 400 });

    const { data: n } = await supabaseAdmin
      .from("notifications")
      .select("id, user_id, message, metadata, created_at, pushed_at")
      .eq("id", notification_id)
      .maybeSingle();
    if (!n || n.pushed_at) return NextResponse.json({ sent: false });
    if (Date.now() - new Date(n.created_at).getTime() > 10 * 60 * 1000) return NextResponse.json({ sent: false });
    const kind = n.metadata?.kind;
    if (!PUSH_KINDS.includes(kind)) return NextResponse.json({ sent: false });

    // Claim it first so a retry can't double-send.
    const { data: claimed } = await supabaseAdmin
      .from("notifications").update({ pushed_at: new Date().toISOString() })
      .eq("id", n.id).is("pushed_at", null).select("id");
    if (!claimed?.length) return NextResponse.json({ sent: false });

    const title =
      kind === "time_change_request" ? "⏳ Time change request" :
      kind === "time_change_decision" ? "Time change decision" :
      kind === "session_review" ? "📋 Session review" : "🎯 Mastery advancement";
    const webUrl =
      kind === "mastery_advancement" ? "/dashboard/notifications" :
      kind === "session_review" ? (n.metadata?.resubmitted ? "/dashboard/session-review" : "/dashboard/time-entries") : "/dashboard/time-change-requests";

    // The push itself never carries client names or notes (lock screens and Apple/Google
    // servers aren't HIPAA-safe). The full message stays in the in-app / website inbox.
    const pushBody =
      kind === "time_change_request" ? "A visit is over the authorized hours and needs your approval." :
      kind === "time_change_decision" ? "Your time change request was decided. Open the app for details." :
      kind === "mastery_advancement" ? "A target is ready for mastery review." :
      kind === "session_review"
        ? (n.metadata?.resubmitted ? "A sent-back session was fixed and is ready for review."
          : n.metadata?.approved ? "Your session was approved for billing."
          : "Your session was sent back. Open the app to see what to fix.")
        : "You have a new notification.";

    // Phone (Expo push)
    const { data: prefs } = await supabaseAdmin
      .from("notification_preferences")
      .select("expo_push_token, push_enabled")
      .eq("user_id", n.user_id);
    const tokens = (prefs ?? []).filter((p: any) => p.push_enabled !== false && p.expo_push_token).map((p: any) => p.expo_push_token);
    if (tokens.length) {
      await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify(tokens.map((to: string) => ({
          to, sound: "default", priority: "high", title, body: pushBody,
          data: { screen: "inbox", notification_id: n.id },
        }))),
      }).catch(err => console.log("Expo push failed:", err));
    }

    // Browser (web push)
    await sendPushToUsers([n.user_id], { title, body: pushBody, url: webUrl });

    return NextResponse.json({ sent: true, phones: tokens.length });
  } catch (err: any) {
    console.error("notification-hook error", err);
    return NextResponse.json({ error: err?.message ?? "error" }, { status: 500 });
  }
}
