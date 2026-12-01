"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { getMyCompanyId } from "@/lib/supabase/insertScoped";
import { useRole } from "@/lib/hooks/useRole";
import PageHeader from "@/components/layout/PageHeader";
import Section from "@/components/ui/Section";

type Over = { period: string; limit_hours: number; used_hours: number; over_by_hours: number };
type Request = {
  id: string;
  client_id: string;
  requested_by: string | null;
  session_date: string;
  requested_minutes: number;
  over_details: Over[];
  reason: string | null;
  status: "pending" | "approved" | "denied";
  decided_by: string | null;
  decided_at: string | null;
  decision_note: string | null;
  evv_record_id: string | null;
  time_entry_log_id: string | null;
  created_at: string;
};

const PERIOD: Record<string, string> = { week: "weekly", month: "monthly", year: "yearly" };

export default function TimeChangeRequestsPage() {
  const { isClinician, userId } = useRole();
  const canDecide = isClinician; // clinician, supervisor, director, admin
  const [requests, setRequests] = useState<Request[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const companyId = await getMyCompanyId();
    if (!companyId) { setLoading(false); return; }
    let q = supabase.from("time_change_requests").select("*").eq("company_id", companyId).order("created_at", { ascending: false }).limit(200);
    if (filter === "pending") q = q.eq("status", "pending");
    const { data, error: err } = await q;
    if (err) setError(err.message);
    const list = (data ?? []) as Request[];
    setRequests(list);

    const clientIds = [...new Set(list.map(r => r.client_id))];
    const userIds = [...new Set(list.flatMap(r => [r.requested_by, r.decided_by]).filter(Boolean))] as string[];
    const [{ data: cl }, { data: pr }] = await Promise.all([
      clientIds.length ? supabase.from("clients").select("id, full_name").in("id", clientIds) : Promise.resolve({ data: [] as any[] }),
      userIds.length ? supabase.from("profiles").select("id, full_name").in("id", userIds) : Promise.resolve({ data: [] as any[] }),
    ]);
    const map: Record<string, string> = {};
    (cl ?? []).forEach((c: any) => { map[c.id] = c.full_name; });
    (pr ?? []).forEach((p: any) => { map[p.id] = p.full_name; });
    setNames(map);
    setReasons(Object.fromEntries(list.map(r => [r.id, r.reason ?? ""])));
    setLoading(false);
  }

  useEffect(() => { void load(); }, [filter]); // eslint-disable-line react-hooks/exhaustive-deps

  async function decide(r: Request, approve: boolean) {
    setBusy(r.id);
    const { error: err } = await supabase.rpc("decide_time_change_request", {
      p_request: r.id, p_approve: approve, p_note: notes[r.id]?.trim() || null,
    });
    if (err) alert(err.message);
    await load();
    setBusy(null);
  }

  async function saveReason(r: Request) {
    setBusy(r.id);
    const { error: err } = await supabase.from("time_change_requests").update({ reason: reasons[r.id]?.trim() || null }).eq("id", r.id);
    if (err) alert(err.message);
    await load();
    setBusy(null);
  }

  return (
    <div className="space-y-6">
      <PageHeader title="Time Change Requests">
        <p className="text-gray-500 text-sm">Sessions that would go over a client&apos;s authorized hours are held here until a BCBA or supervisor approves them.</p>
      </PageHeader>

      <div className="flex gap-2">
        {(["pending", "all"] as const).map(f => (
          <button key={f} onClick={() => setFilter(f)}
            className={`px-3 py-1.5 rounded-lg text-sm ${filter === f ? "bg-blue-600 text-white" : "bg-white border text-gray-600"}`}>
            {f === "pending" ? "Waiting for decision" : "All requests"}
          </button>
        ))}
      </div>

      <Section title={`${requests.length} request${requests.length === 1 ? "" : "s"}`}>
        {loading && <p className="text-sm text-gray-400">Loading...</p>}
        {error && <p className="text-sm text-red-600">{error}</p>}
        {!loading && requests.length === 0 && <p className="text-sm text-gray-400">No requests.</p>}
        <div className="space-y-3">
          {requests.map(r => {
            const isMine = r.requested_by === userId;
            return (
              <div key={r.id} className="border border-gray-100 rounded-xl p-4 bg-white">
                <div className="flex justify-between items-start flex-wrap gap-2">
                  <div>
                    <p className="font-semibold text-gray-800">{names[r.client_id] ?? "Client"} · {new Date(r.session_date + "T00:00:00").toLocaleDateString()}</p>
                    <p className="text-xs text-gray-500">
                      {Math.floor(r.requested_minutes / 60)}h {r.requested_minutes % 60}m {r.evv_record_id ? "EVV visit" : "time entry"} · submitted by {r.requested_by ? names[r.requested_by] ?? "staff" : "staff"}
                    </p>
                  </div>
                  <span className={`text-xs px-2 py-0.5 rounded-full font-medium ${
                    r.status === "pending" ? "bg-orange-100 text-orange-700" : r.status === "approved" ? "bg-green-100 text-green-700" : "bg-red-100 text-red-700"}`}>
                    {r.status === "pending" ? "Waiting" : r.status === "approved" ? "Approved" : "Denied"}
                  </span>
                </div>

                <div className="mt-2 space-y-0.5">
                  {(r.over_details ?? []).map(o => (
                    <p key={o.period} className="text-xs text-red-600">
                      Over the {PERIOD[o.period] ?? o.period} limit by {o.over_by_hours} h ({o.used_hours} of {o.limit_hours} h already used)
                    </p>
                  ))}
                </div>

                {/* Reason: editable by the person who submitted it while waiting */}
                {r.status === "pending" && isMine ? (
                  <div className="mt-3 flex gap-2">
                    <input value={reasons[r.id] ?? ""} onChange={e => setReasons({ ...reasons, [r.id]: e.target.value })}
                      placeholder="Why was extra time needed? (e.g. make-up session, crisis, parent request)"
                      className="flex-1 border rounded-lg px-3 py-1.5 text-sm" />
                    <button onClick={() => saveReason(r)} disabled={busy === r.id} className="border rounded-lg px-3 py-1.5 text-sm">Save reason</button>
                  </div>
                ) : r.reason ? (
                  <p className="text-sm text-gray-700 mt-2"><span className="font-medium">Reason:</span> {r.reason}</p>
                ) : null}

                {r.status === "pending" && canDecide && (
                  <div className="mt-3 flex flex-wrap gap-2 items-center">
                    <input value={notes[r.id] ?? ""} onChange={e => setNotes({ ...notes, [r.id]: e.target.value })}
                      placeholder="Note to staff (optional)" className="flex-1 min-w-[200px] border rounded-lg px-3 py-1.5 text-sm" />
                    <button onClick={() => decide(r, true)} disabled={busy === r.id}
                      className="bg-green-600 text-white rounded-lg px-3 py-1.5 text-sm font-medium hover:bg-green-700 disabled:opacity-50">✓ Approve time</button>
                    <button onClick={() => decide(r, false)} disabled={busy === r.id}
                      className="bg-white border border-red-200 text-red-600 rounded-lg px-3 py-1.5 text-sm font-medium hover:bg-red-50 disabled:opacity-50">Deny</button>
                  </div>
                )}

                {r.status !== "pending" && (
                  <p className="text-xs text-gray-500 mt-2">
                    {r.status === "approved" ? "Approved" : "Denied"} by {r.decided_by ? names[r.decided_by] ?? "supervisor" : "supervisor"}
                    {r.decided_at ? ` on ${new Date(r.decided_at).toLocaleString()}` : ""}{r.decision_note ? ` · "${r.decision_note}"` : ""}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      </Section>
    </div>
  );
}
