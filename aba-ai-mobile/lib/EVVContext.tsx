import { createContext, useContext, useEffect, useState, useCallback } from "react";
import { supabase } from "./supabase";
import { clearDraft } from "./sessionDraft";
import { getCurrentUser, isOnline } from "./offline";
import { storeActiveSession, getStoredActiveSession, isClockInPending, dropPendingClockIn } from "./offlineVisits";

export type ActiveSession = {
  id: string;
  client_id: string;
  client_name: string;
  location_name: string | null;
  location_id: string | null;
  clock_in: string;
  start_lat: number | null;
  start_lon: number | null;
  geofence_verified: boolean;
  start_time_adjusted: boolean;
  start_adjustment_reason: string | null;
};

type EVVContextType = {
  activeSession: ActiveSession | null;
  setActiveSession: (s: ActiveSession | null) => void;
  refreshSession: () => Promise<void>;
  elapsed: number;
  /** Abandon the active visit (started by mistake, client cancelled, etc.). No EVV record is created. */
  cancelActiveSession: (reason: string) => Promise<{ ok: boolean; error?: string }>;
};

const EVVContext = createContext<EVVContextType | null>(null);

export function useEVV() {
  const ctx = useContext(EVVContext);
  if (!ctx) throw new Error("useEVV must be used within EVVProvider");
  return ctx;
}

export function EVVProvider({ children }: { children: React.ReactNode }) {
  const [activeSession, setActiveSessionState] = useState<ActiveSession | null>(null);
  // Every change is also kept on the phone, so an active visit survives restarts with no signal.
  const setActiveSession = useCallback((s: ActiveSession | null) => {
    setActiveSessionState(s);
    storeActiveSession(s);
  }, []);
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    refreshSession();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!activeSession) { setElapsed(0); return; }
    const interval = setInterval(() => {
      setElapsed(Math.floor((Date.now() - new Date(activeSession.clock_in).getTime()) / 1000));
    }, 1000);
    return () => clearInterval(interval);
  }, [activeSession]);

  const refreshSession = useCallback(async () => {
    const user = await getCurrentUser();
    if (!user) return;
    const stored: ActiveSession | null = await getStoredActiveSession();

    // Offline, or the visit was clocked in offline and hasn't uploaded yet: trust the phone's copy.
    if (!(await isOnline()) || (stored && await isClockInPending(stored.id))) {
      setActiveSessionState(stored);
      return;
    }

    const { data, error } = await supabase
      .from("time_entries")
      .select("*, clients(full_name)")
      .eq("created_by", user.id)
      .is("clock_out", null)
      .limit(1)
      .maybeSingle();
    if (error) { setActiveSessionState(stored); return; }

    if (data) {
      setActiveSession({
        id: data.id,
        client_id: data.client_id,
        client_name: (data.clients as any)?.full_name ?? "Unknown",
        location_name: data.location_name,
        location_id: data.location_id,
        clock_in: data.clock_in,
        start_lat: data.latitude,
        start_lon: data.longitude,
        geofence_verified: data.geofence_verified,
        start_time_adjusted: data.start_time_adjusted,
        start_adjustment_reason: data.start_adjustment_reason,
      });
    } else {
      setActiveSession(null);
    }
  }, [setActiveSession]);

  const cancelActiveSession = useCallback(async (reason: string) => {
    if (!activeSession) return { ok: true };
    // Clocked in offline and never uploaded: just drop it from the phone.
    if (await isClockInPending(activeSession.id)) {
      await dropPendingClockIn(activeSession.id);
      await clearDraft(activeSession.id);
      setActiveSession(null);
      return { ok: true };
    }
    if (!(await isOnline())) return { ok: false, error: "Cancelling needs a connection. Try again when you have signal, or end the visit instead." };
    // Close the clock-in record with 0 minutes and the reason, so there's an audit trail
    // but nothing counts as a visit, toward hours, or toward billing.
    const { error } = await supabase.from("time_entries").update({
      clock_out: activeSession.clock_in,
      duration_minutes: 0,
      end_notes: `Visit cancelled: ${reason}`,
      evv_complete: false,
    }).eq("id", activeSession.id);
    if (error) return { ok: false, error: error.message };
    await clearDraft(activeSession.id);
    setActiveSession(null);
    return { ok: true };
  }, [activeSession, setActiveSession]);

  return (
    <EVVContext.Provider value={{ activeSession, setActiveSession, refreshSession, elapsed, cancelActiveSession }}>
      {children}
    </EVVContext.Provider>
  );
}