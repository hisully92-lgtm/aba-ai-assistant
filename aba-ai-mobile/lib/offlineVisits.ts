import AsyncStorage from "@react-native-async-storage/async-storage";
import { supabase } from "./supabase";
import { isOnline } from "./offline";
import { persistSessionData, clearDraft, type SessionDraft } from "./sessionDraft";

/**
 * OFFLINE EVV OUTBOX
 * Clock-ins and completed visits made without signal are saved here on the phone,
 * then uploaded in order when the connection returns. Every record gets its ID on
 * the phone, so a visit, its session data and its billing entry stay linked, and
 * a retry never creates duplicates.
 */

const CLOCKINS_KEY = "evv_outbox_clockins";
const VISITS_KEY = "evv_outbox_visits";
const ACTIVE_KEY = "evv_active_session";

export function newId(): string {
  // RFC4122 v4 format; IDs only need to be unique, not secret.
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
  });
}

type ClockIn = { id: string; payload: Record<string, any> };

export type PendingVisit = {
  timeEntryId: string;
  clientName: string;
  timeEntryUpdate: Record<string, any>;
  evv: Record<string, any>;                  // includes its own id
  draft: SessionDraft | null;
  sessionCtx: { companyId: string; userId: string; date: string; start: string | null; end: string | null };
  billing: Record<string, any> | null;       // includes its own id
  done: { timeEntry?: boolean; evv?: boolean; session?: boolean; billing?: boolean };
  createdAt: string;
  lastError?: string;
};

async function read<T>(key: string): Promise<T[]> {
  try { const raw = await AsyncStorage.getItem(key); return raw ? JSON.parse(raw) : []; } catch { return []; }
}
async function write(key: string, list: any[]) {
  try { await AsyncStorage.setItem(key, JSON.stringify(list)); } catch {}
}

// ── active visit kept on the phone (so it survives restarts with no signal) ──
export async function storeActiveSession(s: any | null) {
  try { s ? await AsyncStorage.setItem(ACTIVE_KEY, JSON.stringify(s)) : await AsyncStorage.removeItem(ACTIVE_KEY); } catch {}
}
export async function getStoredActiveSession(): Promise<any | null> {
  try { const raw = await AsyncStorage.getItem(ACTIVE_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
}

export async function queueClockIn(id: string, payload: Record<string, any>) {
  const list = await read<ClockIn>(CLOCKINS_KEY);
  list.push({ id, payload: { ...payload, id } });
  await write(CLOCKINS_KEY, list);
}
export async function isClockInPending(id: string) {
  return (await read<ClockIn>(CLOCKINS_KEY)).some(c => c.id === id);
}
/** Cancel a clock-in that never reached the server. */
export async function dropPendingClockIn(id: string) {
  await write(CLOCKINS_KEY, (await read<ClockIn>(CLOCKINS_KEY)).filter(c => c.id !== id));
}

export async function queueVisit(v: Omit<PendingVisit, "done" | "createdAt">) {
  const list = await read<PendingVisit>(VISITS_KEY);
  list.push({ ...v, done: {}, createdAt: new Date().toISOString() });
  await write(VISITS_KEY, list);
}

export async function getPendingCount(): Promise<number> {
  const [c, v] = await Promise.all([read<ClockIn>(CLOCKINS_KEY), read<PendingVisit>(VISITS_KEY)]);
  const clockInsWithoutVisit = c.filter(ci => !v.some(x => x.timeEntryId === ci.id)).length;
  return v.length + clockInsWithoutVisit;
}

const isDuplicate = (e: any) => e?.code === "23505";   // already uploaded on an earlier try

let syncing = false;

/** Upload everything waiting in the outbox. Safe to call any time; it does nothing offline. */
export async function syncPendingVisits(): Promise<{ uploaded: number; failed: number }> {
  if (syncing || !(await isOnline())) return { uploaded: 0, failed: 0 };
  syncing = true;
  let uploaded = 0, failed = 0;
  try {
    // 1. Clock-ins first, so visits have their time entry to update.
    const clockIns = await read<ClockIn>(CLOCKINS_KEY);
    const remainingClockIns: ClockIn[] = [];
    for (const c of clockIns) {
      const { error } = await supabase.from("time_entries").insert(c.payload);
      if (error && !isDuplicate(error)) { remainingClockIns.push(c); failed++; }
    }
    await write(CLOCKINS_KEY, remainingClockIns);

    // 2. Completed visits, one step at a time; finished steps are remembered.
    const visits = await read<PendingVisit>(VISITS_KEY);
    const remaining: PendingVisit[] = [];
    for (const v of visits) {
      try {
        if (remainingClockIns.some(c => c.id === v.timeEntryId)) throw new Error("clock-in not uploaded yet");
        if (!v.done.timeEntry) {
          const { error } = await supabase.from("time_entries").update(v.timeEntryUpdate).eq("id", v.timeEntryId);
          if (error) throw new Error(error.message);
          v.done.timeEntry = true;
        }
        if (!v.done.evv) {
          const { error } = await supabase.from("evv_records").insert(v.evv);
          if (error && !isDuplicate(error)) throw new Error(error.message);
          v.done.evv = true;
        }
        if (!v.done.session) {
          if (v.draft) {
            const r = await persistSessionData(v.draft, { ...v.sessionCtx, evvId: v.evv.id });
            // If the session itself saved, don't retry (that would duplicate it); just note the problem.
            if (!r.ok && !(r.error ?? "").startsWith("Session saved")) throw new Error(r.error ?? "session data");
            if (!r.ok) v.lastError = r.error;
          }
          v.done.session = true;
          await clearDraft(v.timeEntryId);
        }
        if (!v.done.billing) {
          if (v.billing) {
            const { error } = await supabase.from("time_entry_logs").insert(v.billing);
            if (error && !isDuplicate(error)) throw new Error(error.message);
            await supabase.from("evv_records").update({ time_entry_id: v.billing.id }).eq("id", v.evv.id);
          }
          v.done.billing = true;
        }
        uploaded++;
      } catch (e: any) {
        v.lastError = e?.message ?? String(e);
        remaining.push(v);
        failed++;
      }
    }
    await write(VISITS_KEY, remaining);
  } finally {
    syncing = false;
  }
  return { uploaded, failed };
}
