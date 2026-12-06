import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";

/**
 * Data recorded DURING a live EVV visit. It is kept on the phone (so it survives
 * switching tabs, closing the app, or losing signal) and saved to the database
 * when the visit is ended in the clock-out flow.
 */
export type SessionDraft = {
  clientId: string;
  clientName: string;
  behaviorEntries: { behaviorId: string; behaviorName: string; severityId: string | null; severityLabel: string | null; severityColor: string | null; frequency: number }[];
  abcEntries: { key: string; behaviorId: string | null; behaviorName: string; antecedent: string; consequence: string; notes: string; at: string }[];
  trialEntries: { targetId: string; targetName: string; programName: string; promptId: string | null; promptLabel: string | null; result: "correct" | "prompted" | "incorrect" | "no_response" }[];
  interventions: string[];
  trialProgram: string;
  trials: { result: "correct" | "incorrect" | "prompted" }[];
  notes: string;
  updatedAt: string;
};

const key = (visitId: string) => `live_session_draft_${visitId}`;

export async function loadDraft(visitId: string): Promise<SessionDraft | null> {
  try {
    const raw = await AsyncStorage.getItem(key(visitId));
    return raw ? (JSON.parse(raw) as SessionDraft) : null;
  } catch { return null; }
}

export async function saveDraft(visitId: string, draft: SessionDraft) {
  try { await AsyncStorage.setItem(key(visitId), JSON.stringify(draft)); } catch {}
}

export async function clearDraft(visitId: string) {
  try { await AsyncStorage.removeItem(key(visitId)); } catch {}
}

export function draftSummary(d: SessionDraft | null) {
  if (!d) return { behaviors: 0, abc: 0, trials: 0, interventions: 0, hasNotes: false, any: false };
  const behaviors = d.behaviorEntries.reduce((s, e) => s + e.frequency, 0);
  const trials = d.trialEntries.length + d.trials.length;
  const hasNotes = d.notes.trim().length > 0;
  return {
    behaviors, abc: d.abcEntries.length, trials, interventions: d.interventions.length, hasNotes,
    any: behaviors > 0 || d.abcEntries.length > 0 || trials > 0 || d.interventions.length > 0 || hasNotes,
  };
}

/**
 * Save a session and all its data (behaviors, ABC records, skill trials) and,
 * if an EVV visit is given, link the session back to it.
 */
export async function persistSessionData(
  d: SessionDraft,
  ctx: { companyId: string; userId: string; evvId: string | null; date: string; start: string | null; end: string | null }
): Promise<{ ok: boolean; error?: string }> {
  const dttCorrect = d.trials.filter(t => t.result === "correct").length;
  const dttNote = d.trials.length > 0
    ? `${d.trialProgram || "DTT"}: ${dttCorrect}/${d.trials.length} (${Math.round((dttCorrect / d.trials.length) * 100)}%)`
    : "";
  const behaviorsStr = [
    ...d.behaviorEntries.map(e => `${e.behaviorName}${e.severityLabel ? ` (${e.severityLabel})` : ""} x${e.frequency}`),
    ...d.abcEntries.map(a => `${a.behaviorName} (ABC)`),
  ].join(", ");

  const { data: session, error } = await supabase.from("sessions").insert({
    client_id: d.clientId,
    company_id: ctx.companyId,
    created_by: ctx.userId,
    date: ctx.date,
    status: "completed",
    start_time: ctx.start,
    end_time: ctx.end,
    behaviors_observed: behaviorsStr || "No behaviors observed",
    interventions_used: d.interventions.join(", "),
    programs_targeted: [...new Set(d.trialEntries.map(t => `${t.programName}: ${t.targetName}`)), dttNote].filter(Boolean).join(", "),
    notes: d.notes.trim() || null,
    has_behavior_data: d.behaviorEntries.length > 0 || d.abcEntries.length > 0,
    has_trial_data: d.trialEntries.length > 0 || d.trials.length > 0,
  }).select("id").single();
  if (error || !session) return { ok: false, error: error?.message ?? "Session could not be saved." };

  const errors: string[] = [];
  if (d.behaviorEntries.length > 0) {
    const { error: e } = await supabase.from("behavior_data").insert(d.behaviorEntries.map(b => ({
      session_id: session.id, client_id: d.clientId, company_id: ctx.companyId,
      behavior_id: b.behaviorId, behavior_name: b.behaviorName, severity_level_id: b.severityId,
      severity_label: b.severityLabel, frequency: b.frequency, created_by: ctx.userId,
    })));
    if (e) errors.push(`behaviors: ${e.message}`);
  }
  if (d.abcEntries.length > 0) {
    const { error: e } = await supabase.from("behavior_data").insert(d.abcEntries.map(a => ({
      session_id: session.id, client_id: d.clientId, company_id: ctx.companyId,
      behavior_id: a.behaviorId, behavior_name: a.behaviorName, antecedent: a.antecedent,
      consequence: a.consequence, notes: a.notes || null, frequency: 1, recording_method: "abc",
      recorded_at: a.at, created_by: ctx.userId,
    })));
    if (e) errors.push(`ABC: ${e.message}`);
  }
  if (d.trialEntries.length > 0) {
    const { error: e } = await supabase.from("skill_trial_data").insert(d.trialEntries.map(t => ({
      session_id: session.id, client_id: d.clientId, company_id: ctx.companyId,
      target_id: t.targetId, prompt_level_id: t.promptId, prompt_label: t.promptLabel,
      result: t.result, created_by: ctx.userId,
    })));
    if (e) errors.push(`trials: ${e.message}`);
  }
  if (ctx.evvId) {
    await supabase.from("evv_records").update({
      behaviors_recorded: d.behaviorEntries.reduce((s, e) => s + e.frequency, 0) + d.abcEntries.length,
      trials_recorded: d.trialEntries.length + d.trials.length,
      session_notes: d.notes.trim() || null,
      session_id: session.id,
    }).eq("id", ctx.evvId);
  }
  return errors.length ? { ok: false, error: `Session saved, but some data failed (${errors.join("; ")})` } : { ok: true };
}
