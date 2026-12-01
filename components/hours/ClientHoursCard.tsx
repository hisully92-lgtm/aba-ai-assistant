"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { getMyCompanyId } from "@/lib/supabase/insertScoped";
import { useRole } from "@/lib/hooks/useRole";

type Row = { period: string; period_start: string; period_end: string; limit_hours: number | null; used_hours: number; remaining_hours: number | null };

const LABEL: Record<string, string> = { week: "This week", month: "This month", year: "This year" };

/**
 * Authorized hours for a client: limit, used and remaining for the week, month and year.
 * BCBAs, supervisors and admins can set the limits here.
 */
export default function ClientHoursCard({ clientId, compact = false }: { clientId: string; compact?: boolean }) {
  const { isSupervisor, isClinician } = useRole();
  const canEdit = isSupervisor || isClinician;
  const [rows, setRows] = useState<Row[]>([]);
  const [editing, setEditing] = useState(false);
  const [limits, setLimits] = useState({ weekly_hours: "", monthly_hours: "", yearly_hours: "" });
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function load() {
    setError(null);
    const [{ data, error: err }, { data: lim }] = await Promise.all([
      supabase.rpc("client_hours_summary", { p_client: clientId }),
      supabase.from("client_hour_limits").select("weekly_hours, monthly_hours, yearly_hours").eq("client_id", clientId).maybeSingle(),
    ]);
    if (err) setError(err.message);
    setRows((data ?? []) as Row[]);
    setLimits({
      weekly_hours: lim?.weekly_hours?.toString() ?? "",
      monthly_hours: lim?.monthly_hours?.toString() ?? "",
      yearly_hours: lim?.yearly_hours?.toString() ?? "",
    });
  }

  useEffect(() => { if (clientId) void load(); }, [clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  async function saveLimits() {
    setSaving(true);
    const companyId = await getMyCompanyId();
    const toNum = (v: string) => (v.trim() === "" ? null : Number(v));
    const { data: auth } = await supabase.auth.getUser();
    const { error: err } = await supabase.from("client_hour_limits").upsert({
      company_id: companyId, client_id: clientId,
      weekly_hours: toNum(limits.weekly_hours), monthly_hours: toNum(limits.monthly_hours), yearly_hours: toNum(limits.yearly_hours),
      updated_by: auth?.user?.id ?? null, updated_at: new Date().toISOString(),
    }, { onConflict: "client_id" });
    if (err) setError(`Could not save limits: ${err.message}`);
    else { setEditing(false); await load(); }
    setSaving(false);
  }

  const hasLimits = rows.some(r => r.limit_hours != null);

  return (
    <div className="border border-gray-100 rounded-xl p-3 bg-white">
      <div className="flex justify-between items-center mb-2">
        <p className="text-xs font-semibold text-gray-700">Authorized hours</p>
        {canEdit && !editing && (
          <button onClick={() => setEditing(true)} className="text-xs text-blue-600 hover:underline">
            {hasLimits ? "Edit limits" : "Set limits"}
          </button>
        )}
      </div>

      {editing ? (
        <div className="space-y-2">
          <div className="grid grid-cols-3 gap-2">
            {(["weekly_hours", "monthly_hours", "yearly_hours"] as const).map(k => (
              <div key={k}>
                <label className="text-[11px] text-gray-500 block mb-0.5">{k === "weekly_hours" ? "Per week" : k === "monthly_hours" ? "Per month" : "Per year"}</label>
                <input type="number" min={0} step="any" value={limits[k]} placeholder="No limit"
                  onChange={e => setLimits({ ...limits, [k]: e.target.value })}
                  className="w-full border rounded-lg px-2 py-1 text-sm" />
              </div>
            ))}
          </div>
          <p className="text-[11px] text-gray-400">Leave blank for no limit. Sessions that would go over a limit are held until a BCBA or supervisor approves them.</p>
          <div className="flex gap-2">
            <button onClick={saveLimits} disabled={saving} className="bg-blue-600 text-white rounded-lg px-3 py-1 text-xs font-medium disabled:opacity-50">{saving ? "Saving..." : "Save"}</button>
            <button onClick={() => setEditing(false)} className="border rounded-lg px-3 py-1 text-xs">Cancel</button>
          </div>
        </div>
      ) : !hasLimits ? (
        <p className="text-xs text-gray-400">No hour limits set for this client.{!compact && rows[0] ? ` Used this week: ${rows[0].used_hours} h.` : ""}</p>
      ) : (
        <div className={`grid ${compact ? "grid-cols-3" : "grid-cols-1 md:grid-cols-3"} gap-2`}>
          {rows.map(r => {
            const pct = r.limit_hours ? Math.min(100, (r.used_hours / r.limit_hours) * 100) : 0;
            const low = r.remaining_hours != null && r.limit_hours != null && r.remaining_hours <= r.limit_hours * 0.1;
            return (
              <div key={r.period} className="rounded-lg bg-gray-50 p-2">
                <p className="text-[11px] text-gray-500">{LABEL[r.period]}</p>
                {r.limit_hours == null ? (
                  <p className="text-xs text-gray-400">No limit · {r.used_hours} h used</p>
                ) : (
                  <>
                    <p className={`text-sm font-bold ${r.remaining_hours! < 0 ? "text-red-600" : low ? "text-amber-600" : "text-green-700"}`}>
                      {r.remaining_hours} h left
                    </p>
                    <p className="text-[11px] text-gray-500">{r.used_hours} of {r.limit_hours} h used</p>
                    <div className="h-1.5 bg-gray-200 rounded-full mt-1">
                      <div className={`h-1.5 rounded-full ${r.remaining_hours! < 0 ? "bg-red-500" : low ? "bg-amber-500" : "bg-green-500"}`} style={{ width: `${pct}%` }} />
                    </div>
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {error && <p className="text-[11px] text-red-600 mt-1">{error}</p>}
    </div>
  );
}
