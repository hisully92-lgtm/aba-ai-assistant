"use client";

import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import PageHeader from "@/components/layout/PageHeader";
import Button from "@/components/ui/Button";
import Link from "next/link";
import { useRole } from "@/lib/hooks/useRole";

type TimeEntry = {
  id: string; user_id: string; client_id: string; date: string;
  start_time: string; end_time: string; duration_minutes: number;
  session_type: string; cpt_code: string | null;
  notes: string | null; status: string;
  submitted_at: string | null; reviewer_notes: string | null; reviewed_at: string | null;
  location_name: string | null; geofence_verified: boolean;
  evv_record_id: string | null;
  // Older website clinical-note fields (filled when the note was written on the website)
  session_location?: string | null; client_readiness?: string | null; antecedents?: string | null;
  client_response_to_interventions?: string | null; reinforcements_used?: string | null;
  treatment_progress?: string | null; goal_mastery_status?: string | null;
  skill_generalization?: string | null; additional_information?: string | null;
  behaviors_worked_on?: string[] | null; maladaptive_behaviors?: string[] | null;
  intervention_techniques?: string[] | null;
  clients?: { full_name: string };
};

type VisitDetails = {
  evv: any | null;
  session: any | null;
  behaviors: { name: string; severity: string | null; count: number }[];
  abc: { behavior: string; antecedent: string | null; consequence: string | null; notes: string | null; at: string | null }[];
  corrections: { field: string; old_value: string | null; new_value: string | null; reason: string | null; changed_at: string }[];
  trials: { target: string; program: string; total: number; correct: number; prompted: number; incorrect: number; noResponse: number; prompts: string[] }[];
};

const STATUS_COLORS: Record<string, string> = {
  pending: "bg-yellow-100 text-yellow-700",
  pending_approval: "bg-orange-100 text-orange-700",
  needs_correction: "bg-red-100 text-red-700",
  approved: "bg-green-100 text-green-700",
  billed: "bg-blue-100 text-blue-700",
};
const STATUS_LABELS: Record<string, string> = {
  pending: "Ready for Review", pending_approval: "Waiting on Time Approval",
  needs_correction: "Sent Back", approved: "Approved", billed: "Billed",
};

const fmt = (m: number) => { const h = Math.floor(m / 60); const min = m % 60; return h > 0 ? `${h}h ${min}m` : `${min}m`; };
const fmtTime = (iso: string | null) => iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "—";
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" });

function Signature({ label, value, missingText }: { label: string; value: string | null; missingText: string }) {
  return (
    <div className="bg-white rounded-lg p-3">
      <p className="text-xs font-bold text-gray-400 uppercase mb-1">{label}</p>
      {value?.startsWith("data:image")
        ? <img src={value} alt={label} className="h-16 bg-gray-50 rounded border border-gray-100" />
        : value ? <p className="text-sm text-green-700">✓ Signed</p>
        : <p className="text-sm text-red-600">{missingText}</p>}
    </div>
  );
}

export default function SessionReviewPage() {
  const { role, isDeveloper } = useRole();
  // Same roles the database accepts in review_visit (is_approver).
  const canApprove = isDeveloper || ["admin", "director", "clinical_director", "supervisor", "clinician", "bcba"].includes(role ?? "");
  const [entries, setEntries] = useState<TimeEntry[]>([]);
  const [staff, setStaff] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [companyId, setCompanyId] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, VisitDetails | "loading">>({});
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState<string | null>(null);
  const [filterStatus, setFilterStatus] = useState("pending");

  useEffect(() => { init(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function init() {
    const { data: auth } = await supabase.auth.getUser();
    const user = auth?.user;
    if (!user) return;
    const { data: companyUser } = await supabase
      .from("company_users").select("company_id")
      .eq("user_id", user.id).eq("status", "active").limit(1).maybeSingle();
    setCompanyId(companyUser?.company_id ?? "");
    await loadEntries(companyUser?.company_id);
  }

  async function loadEntries(cId?: string) {
    const { data } = await supabase
      .from("time_entry_logs")
      .select("*, clients(full_name)")
      .eq("company_id", cId ?? companyId)
      .in("status", ["pending", "pending_approval", "needs_correction", "approved", "billed"])
      .neq("session_type", "Drive Time")
      .order("date", { ascending: false })
      .order("start_time", { ascending: false })
      .limit(150);
    const list = (data ?? []) as TimeEntry[];
    setEntries(list);
    const ids = [...new Set(list.map(e => e.user_id).filter(Boolean))];
    if (ids.length) {
      const { data: profs } = await supabase.from("profiles").select("id, full_name").in("id", ids);
      setStaff(Object.fromEntries((profs ?? []).map((p: any) => [p.id, p.full_name])));
    }
    setLoading(false);
  }

  async function loadDetails(entry: TimeEntry) {
    setDetails(prev => ({ ...prev, [entry.id]: "loading" }));
    // The EVV visit this billing entry came from (linked either way round).
    let evv: any = null;
    if (entry.evv_record_id) {
      evv = (await supabase.from("evv_records").select("*").eq("id", entry.evv_record_id).maybeSingle()).data;
    }
    if (!evv) {
      evv = (await supabase.from("evv_records").select("*").eq("time_entry_id", entry.id).limit(1).maybeSingle()).data;
    }
    const session = evv?.session_id
      ? (await supabase.from("sessions").select("*").eq("id", evv.session_id).maybeSingle()).data
      : null;

    let behaviors: VisitDetails["behaviors"] = [];
    const abc: VisitDetails["abc"] = [];
    let trials: VisitDetails["trials"] = [];
    if (session?.id) {
      const [{ data: bd }, { data: td }] = await Promise.all([
        supabase.from("behavior_data").select("*").eq("session_id", session.id),
        supabase.from("skill_trial_data").select("*").eq("session_id", session.id),
      ]);
      const counts: Record<string, { name: string; severity: string | null; count: number }> = {};
      for (const b of bd ?? []) {
        if (b.recording_method === "abc" || b.antecedent) {
          abc.push({ behavior: b.behavior_name ?? "Behavior", antecedent: b.antecedent, consequence: b.consequence, notes: b.notes, at: b.recorded_at ?? b.created_at });
        } else {
          const k = `${b.behavior_name}|${b.severity_label ?? ""}`;
          counts[k] = counts[k] ?? { name: b.behavior_name ?? "Behavior", severity: b.severity_label ?? null, count: 0 };
          counts[k].count += b.frequency ?? 1;
        }
      }
      behaviors = Object.values(counts);
      abc.sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));

      const targetIds = [...new Set((td ?? []).map((t: any) => t.target_id).filter(Boolean))];
      const { data: targets } = targetIds.length
        ? await supabase.from("skill_targets").select("id, target_name, program_name").in("id", targetIds)
        : { data: [] as any[] };
      const tMap = Object.fromEntries((targets ?? []).map((t: any) => [t.id, t]));
      const agg: Record<string, VisitDetails["trials"][number]> = {};
      for (const t of td ?? []) {
        const info = tMap[t.target_id];
        const k = t.target_id ?? "unknown";
        agg[k] = agg[k] ?? { target: info?.target_name ?? "Target", program: info?.program_name ?? "", total: 0, correct: 0, prompted: 0, incorrect: 0, noResponse: 0, prompts: [] };
        const a = agg[k];
        a.total++;
        if (t.result === "correct") a.correct++;
        else if (t.result === "prompted") a.prompted++;
        else if (t.result === "incorrect") a.incorrect++;
        else a.noResponse++;
        if (t.prompt_label && !a.prompts.includes(t.prompt_label)) a.prompts.push(t.prompt_label);
      }
      trials = Object.values(agg);
    }
    const { data: corrections } = await supabase.from("visit_corrections")
      .select("field, old_value, new_value, reason, changed_at").eq("time_entry_log_id", entry.id).order("changed_at");
    setDetails(prev => ({ ...prev, [entry.id]: { evv, session, behaviors, abc, trials, corrections: corrections ?? [] } }));
  }

  function toggle(entry: TimeEntry) {
    if (expandedId === entry.id) { setExpandedId(null); return; }
    setExpandedId(entry.id);
    if (!details[entry.id]) loadDetails(entry);
  }

  async function review(entry: TimeEntry, approve: boolean) {
    const note = reviewNotes[entry.id]?.trim() ?? "";
    if (!approve && !note) { alert("Add a note telling them what to fix before sending it back."); return; }
    setSaving(entry.id);
    const { error } = await supabase.rpc("review_visit", { p_log: entry.id, p_approve: approve, p_note: note || null });
    if (error) alert(error.message);
    await loadEntries();
    setSaving(null);
  }

  async function markBilled(id: string) {
    setSaving(id);
    await supabase.from("time_entry_logs").update({ status: "billed", billed_at: new Date().toISOString() }).eq("id", id);
    await loadEntries();
    setSaving(null);
  }

  const filtered = filterStatus === "all" ? entries : entries.filter(e => e.status === filterStatus);
  const count = (s: string) => entries.filter(e => e.status === s).length;

  return (
    <div className="space-y-6">
      <PageHeader title="Session Review">
        <Link href="/dashboard/time-entries">
          <Button variant="outline">‹ Time Entries</Button>
        </Link>
      </PageHeader>

      <p className="text-sm text-gray-500 -mt-3">
        Every visit from the app lands here with its data. Open one to check the note, behaviors, ABC, trials, EVV and signatures, then approve it for billing or send it back.
      </p>

      {/* STATS */}
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {["pending", "pending_approval", "needs_correction", "approved", "billed"].map(key => (
          <button key={key} onClick={() => setFilterStatus(key)}
            className={`border rounded-xl p-4 text-left transition-all ${STATUS_COLORS[key]} border-transparent ${filterStatus === key ? "ring-2 ring-offset-1 ring-blue-400" : ""}`}>
            <p className="text-xs font-semibold uppercase">{STATUS_LABELS[key]}</p>
            <p className="text-3xl font-bold mt-1">{count(key)}</p>
          </button>
        ))}
      </div>
      <button onClick={() => setFilterStatus("all")} className={`text-xs px-3 py-1.5 rounded-full border ${filterStatus === "all" ? "bg-blue-600 text-white border-blue-600" : "bg-white text-gray-600 border-gray-300"}`}>
        Show all
      </button>

      {loading && <p className="text-gray-400 text-sm">Loading...</p>}
      {!loading && filtered.length === 0 && (
        <div className="text-center py-16 border border-dashed border-gray-200 rounded-2xl">
          <p className="text-4xl mb-3">✅</p>
          <p className="font-semibold text-gray-700">Nothing here</p>
          <p className="text-sm text-gray-400 mt-1">All caught up!</p>
        </div>
      )}

      <div className="space-y-4">
        {filtered.map(entry => {
          const d = details[entry.id];
          const v = d && d !== "loading" ? d : null;
          const evv = v?.evv;
          const sessionNote = v?.session?.notes || evv?.session_notes || entry.notes;
          const missing: string[] = [];
          if (v) {
            if (!evv) missing.push("No EVV visit linked");
            else {
              if (!evv.rbt_signature) missing.push("Staff signature missing");
              if (!evv.guardian_signature && !evv.guardian_unavailable) missing.push("Guardian signature missing");
              if (evv.start_geofence_verified === false || evv.end_geofence_verified === false) missing.push("GPS outside the client location");
              if (evv.start_time_adjusted || evv.end_time_adjusted) missing.push("Time was adjusted");
              if (evv.guardian_signature && evv.guardian_signed_at && evv.actual_end &&
                  new Date(evv.guardian_signed_at).getTime() - new Date(evv.actual_end).getTime() > 30 * 60 * 1000) missing.push("Guardian signed after the visit");
            }
            if (!sessionNote?.trim()) missing.push("No session note");
            if (!v.behaviors.length && !v.abc.length && !v.trials.length) missing.push("No data collected");
          }

          return (
            <div key={entry.id} className="border rounded-2xl bg-white overflow-hidden border-gray-200">
              <button type="button" className="w-full text-left p-5" onClick={() => toggle(entry)}>
                <div className="flex items-start justify-between gap-4">
                  <div className="flex-1">
                    <div className="flex items-center gap-2 flex-wrap mb-1">
                      <p className="font-bold text-gray-900">{entry.clients?.full_name ?? "Unknown Client"}</p>
                      <span className={`text-xs px-2 py-0.5 rounded-full font-semibold ${STATUS_COLORS[entry.status]}`}>{STATUS_LABELS[entry.status]}</span>
                      {entry.evv_record_id && <span className="text-xs bg-purple-50 text-purple-600 px-1.5 py-0.5 rounded font-medium">EVV</span>}
                    </div>
                    <p className="text-sm text-gray-500">Staff: {staff[entry.user_id] ?? "—"}</p>
                    <div className="flex flex-wrap gap-3 mt-1 text-xs text-gray-500">
                      <span>📅 {entry.date}</span>
                      <span>🕐 {fmtTime(entry.start_time)} – {fmtTime(entry.end_time)}</span>
                      <span>⏱️ {fmt(entry.duration_minutes ?? 0)}</span>
                      {entry.cpt_code && <span className="font-mono font-bold text-blue-700 bg-blue-50 px-1.5 py-0.5 rounded">{entry.cpt_code}</span>}
                      {entry.location_name && <span>📍 {entry.location_name}</span>}
                      {entry.submitted_at && <span className="text-gray-400">Submitted {fmtDate(entry.submitted_at)}</span>}
                    </div>
                  </div>
                  <span className="text-gray-400 text-sm">{expandedId === entry.id ? "▼" : "▶"}</span>
                </div>
              </button>

              {expandedId === entry.id && (
                <div className="border-t border-gray-100 p-5 space-y-4">
                  {d === "loading" && <p className="text-sm text-gray-400">Loading visit…</p>}

                  {v && (
                    <>
                      {/* Checks */}
                      {missing.length > 0
                        ? <div className="bg-amber-50 border border-amber-200 rounded-xl p-3 text-sm text-amber-800">
                            <span className="font-semibold">Check before approving: </span>{missing.join(" · ")}
                          </div>
                        : <div className="bg-green-50 border border-green-200 rounded-xl p-3 text-sm text-green-800">✓ EVV, signatures, note and data are all present.</div>}

                      {/* Changes the staff member made when fixing it */}
                      {v.corrections.length > 0 && (
                        <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
                          <p className="text-xs font-bold text-blue-700 uppercase mb-2">Changes made by staff</p>
                          {v.corrections.map((c, i) => {
                            const show = (val: string | null) => {
                              if (!val) return "—";
                              if (/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(val)) return fmtTime(val);
                              return val.length > 80 ? val.slice(0, 80) + "…" : val;
                            };
                            return (
                              <div key={i} className="text-sm py-1 border-b border-blue-100 last:border-0">
                                <span className="font-semibold text-gray-800">{c.field}:</span>{" "}
                                <span className="text-gray-500 line-through">{show(c.old_value)}</span> → <span className="text-gray-900">{show(c.new_value)}</span>
                                {c.reason && <span className="text-xs text-gray-500"> · Reason: {c.reason}</span>}
                                <span className="text-xs text-gray-400"> · {fmtDate(c.changed_at)} {fmtTime(c.changed_at)}</span>
                              </div>
                            );
                          })}
                        </div>
                      )}

                      {/* EVV */}
                      {evv && (
                        <div className="bg-gray-50 rounded-xl p-4 space-y-3">
                          <p className="text-xs font-bold text-gray-400 uppercase tracking-wide">EVV Visit</p>
                          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-sm">
                            <div className="bg-white rounded-lg p-3"><p className="text-xs text-gray-400">Clock in</p><p className="font-semibold">{fmtTime(evv.actual_start)}</p>
                              {evv.start_time_adjusted && <p className="text-xs text-amber-700">Adjusted: {evv.start_adjustment_reason}</p>}</div>
                            <div className="bg-white rounded-lg p-3"><p className="text-xs text-gray-400">Clock out</p><p className="font-semibold">{fmtTime(evv.actual_end)}</p>
                              {evv.end_time_adjusted && <p className="text-xs text-amber-700">Adjusted: {evv.end_adjustment_reason}</p>}</div>
                            <div className="bg-white rounded-lg p-3"><p className="text-xs text-gray-400">Start GPS</p>
                              <p className={evv.start_geofence_verified ? "text-green-700 font-semibold" : "text-red-600 font-semibold"}>{evv.start_geofence_verified ? "✓ At location" : "✗ Not verified"}</p></div>
                            <div className="bg-white rounded-lg p-3"><p className="text-xs text-gray-400">End GPS</p>
                              <p className={evv.end_geofence_verified ? "text-green-700 font-semibold" : "text-red-600 font-semibold"}>{evv.end_geofence_verified ? "✓ At location" : "✗ Not verified"}</p>
                              {evv.end_geofence_distance != null && <p className="text-xs text-gray-400">{evv.end_geofence_distance} m away</p>}</div>
                          </div>
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                            <Signature label="Staff signature" value={evv.rbt_signature} missingText="Missing" />
                            {evv.guardian_unavailable
                              ? <div className="bg-white rounded-lg p-3"><p className="text-xs font-bold text-gray-400 uppercase mb-1">Guardian signature</p>
                                  <p className="text-sm text-amber-700">Unavailable — {evv.guardian_unavailable_reason}</p></div>
                              : <Signature label="Guardian signature" value={evv.guardian_signature} missingText="Missing" />}
                          </div>
                        </div>
                      )}

                      {/* Session note */}
                      <div className="bg-gray-50 rounded-xl p-4">
                        <p className="text-xs font-bold text-gray-400 uppercase tracking-wide mb-2">Session Note</p>
                        {sessionNote?.trim()
                          ? <p className="text-sm text-gray-700 whitespace-pre-wrap">{sessionNote}</p>
                          : <p className="text-sm text-gray-400">No note written.</p>}
                        {v.session?.interventions_used && <p className="text-xs text-gray-500 mt-2"><span className="font-semibold">Interventions:</span> {v.session.interventions_used}</p>}
                      </div>

                      {/* Behaviors */}
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                        <div className="bg-red-50 rounded-xl p-4">
                          <p className="text-xs font-bold text-red-700 uppercase mb-2">Behaviors</p>
                          {v.behaviors.length === 0 ? <p className="text-sm text-gray-400">None recorded.</p> :
                            v.behaviors.map(b => (
                              <div key={b.name + b.severity} className="flex justify-between text-sm py-1 border-b border-red-100 last:border-0">
                                <span className="text-gray-800">{b.name}{b.severity ? <span className="text-xs text-gray-500"> · {b.severity}</span> : null}</span>
                                <span className="font-bold text-red-700">×{b.count}</span>
                              </div>
                            ))}
                        </div>

                        {/* Trials */}
                        <div className="bg-green-50 rounded-xl p-4">
                          <p className="text-xs font-bold text-green-700 uppercase mb-2">Skill Trials</p>
                          {v.trials.length === 0 ? <p className="text-sm text-gray-400">None recorded.</p> :
                            v.trials.map(t => (
                              <div key={t.target + t.program} className="text-sm py-1 border-b border-green-100 last:border-0">
                                <div className="flex justify-between">
                                  <span className="text-gray-800">{t.program ? <span className="text-gray-500">{t.program}: </span> : null}{t.target}</span>
                                  <span className="font-bold text-green-700">{Math.round((t.correct / t.total) * 100)}% ({t.correct}/{t.total})</span>
                                </div>
                                <p className="text-xs text-gray-500">
                                  {[t.prompted && `${t.prompted} prompted`, t.incorrect && `${t.incorrect} incorrect`, t.noResponse && `${t.noResponse} no response`].filter(Boolean).join(" · ")}
                                  {t.prompts.length ? ` · Prompts: ${t.prompts.join(", ")}` : ""}
                                </p>
                              </div>
                            ))}
                        </div>
                      </div>

                      {/* ABC */}
                      {v.abc.length > 0 && (
                        <div className="bg-orange-50 rounded-xl p-4">
                          <p className="text-xs font-bold text-orange-700 uppercase mb-2">ABC Records</p>
                          <div className="overflow-x-auto">
                            <table className="w-full text-sm">
                              <thead><tr className="text-left text-xs text-gray-500"><th className="py-1 pr-3">Time</th><th className="pr-3">Antecedent</th><th className="pr-3">Behavior</th><th className="pr-3">Consequence</th><th>Notes</th></tr></thead>
                              <tbody>
                                {v.abc.map((a, i) => (
                                  <tr key={i} className="border-t border-orange-100 align-top">
                                    <td className="py-1 pr-3 whitespace-nowrap">{fmtTime(a.at)}</td>
                                    <td className="pr-3">{a.antecedent || "—"}</td>
                                    <td className="pr-3 font-medium">{a.behavior}</td>
                                    <td className="pr-3">{a.consequence || "—"}</td>
                                    <td>{a.notes || ""}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}

                      {/* Older website clinical-note fields, when present */}
                      {[entry.session_location, entry.client_readiness, entry.antecedents, entry.client_response_to_interventions, entry.treatment_progress, entry.additional_information].some(Boolean) && (
                        <div className="bg-gray-50 rounded-xl p-4 grid grid-cols-1 md:grid-cols-2 gap-3">
                          {[
                            ["Session Location", entry.session_location], ["Client Readiness", entry.client_readiness],
                            ["Antecedents / Barriers", entry.antecedents], ["Client Response", entry.client_response_to_interventions],
                            ["Reinforcements Used", entry.reinforcements_used], ["Treatment Progress", entry.treatment_progress],
                            ["Goal Mastery Status", entry.goal_mastery_status], ["Skill Generalization", entry.skill_generalization],
                            ["Additional Information", entry.additional_information],
                          ].filter(([, val]) => val).map(([label, val]) => (
                            <div key={label as string} className="bg-white rounded-lg p-3">
                              <p className="text-xs font-bold text-gray-400 uppercase mb-1">{label}</p>
                              <p className="text-sm text-gray-700">{val}</p>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
                  )}

                  {entry.reviewer_notes && (
                    <div className={`rounded-xl p-4 border ${entry.status === "needs_correction" ? "bg-red-50 border-red-200" : entry.status === "pending" ? "bg-blue-50 border-blue-200" : "bg-green-50 border-green-200"}`}>
                      <p className="text-xs font-bold uppercase mb-1 text-gray-600">Review notes</p>
                      <p className="text-sm text-gray-800 whitespace-pre-wrap">{entry.reviewer_notes}</p>
                    </div>
                  )}

                  {/* ACTIONS */}
                  {entry.status === "pending_approval" && (
                    <div className="bg-orange-50 border border-orange-200 rounded-xl p-4 text-sm text-orange-800">
                      This visit went over the client&apos;s authorized hours. Approve the time first, then it comes back here for review.{" "}
                      <Link href="/dashboard/time-change-requests" className="underline font-semibold">Open Time Change Requests →</Link>
                    </div>
                  )}

                  {(entry.status === "pending" || entry.status === "needs_correction") && canApprove && (
                    <div className="space-y-3 border-t border-gray-100 pt-4">
                      <textarea
                        value={reviewNotes[entry.id] ?? ""}
                        onChange={e => setReviewNotes(prev => ({ ...prev, [entry.id]: e.target.value }))}
                        placeholder="Note to staff (required to send back, optional to approve)…"
                        rows={2}
                        className="w-full border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-300" />
                      <div className="flex gap-3 flex-wrap">
                        <Button onClick={() => review(entry, true)} loading={saving === entry.id}>✓ Approve for billing</Button>
                        {entry.status === "pending" && (
                          <Button variant="danger" onClick={() => review(entry, false)} loading={saving === entry.id}>↩ Send back</Button>
                        )}
                      </div>
                    </div>
                  )}
                  {(entry.status === "pending" || entry.status === "needs_correction") && !canApprove && (
                    <p className="text-sm text-gray-500 border-t border-gray-100 pt-4">Waiting for a BCBA or supervisor to review.</p>
                  )}

                  {entry.status === "approved" && canApprove && (
                    <div className="flex gap-3 border-t border-gray-100 pt-4">
                      <Button onClick={() => markBilled(entry.id)} loading={saving === entry.id}>💰 Mark as Billed</Button>
                      <Link href="/dashboard/billing/approved"><Button variant="outline">View in Billing →</Button></Link>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
