import { useState, useRef, useEffect } from "react";
import {
  View, Text, StyleSheet, Modal, ScrollView,
  TouchableOpacity, TextInput, ActivityIndicator, Alert, Switch
} from "react-native";
import * as Location from "expo-location";
import SignatureCanvas from "react-native-signature-canvas";
import { supabase } from "../lib/supabase";
import { useEVV } from "../lib/EVVContext";
import ClientHours from "./ClientHours";
import { useRole } from "../lib/RoleContext";
import { router } from "expo-router";
import { cachedQuery, getCurrentUser, isOnline } from "../lib/offline";
import { newId, queueVisit, isClockInPending, syncPendingVisits } from "../lib/offlineVisits";

const BILLING_CODES = [
  { code: "97153", label: "97153 · Direct therapy (RBT)" },
  { code: "97155", label: "97155 · Protocol modification (BCBA)" },
  { code: "97156", label: "97156 · Family guidance" },
  { code: "97151", label: "97151 · Assessment" },
];
import { loadDraft, clearDraft, draftSummary, persistSessionData, type SessionDraft } from "../lib/sessionDraft";

const GUARDIAN_UNAVAILABLE_REASONS = [
  "Parent/Guardian not present",
  "Parent/Guardian refused to sign",
  "App technical failure",
  "Language barrier",
  "Child only — no guardian required",
  "Telehealth session",
  "Other",
];

const END_TIME_REASONS = [
  "App failed to open",
  "Forgot to end session",
  "Session ran over",
  "Technical issues",
  "Other",
];

function getDistanceMeters(lat1: number, lon1: number, lat2: number, lon2: number) {
  const R = 6371000;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLon = (lon2 - lon1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function fmt(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

type Props = {
  visible: boolean;
  onClose: () => void;
  onComplete: () => void;
  behaviorsCount: number;
  trialsCount: number;
};

type Step = "location" | "time" | "summary" | "rbt_signature" | "guardian_signature" | "confirm";

export default function EVVClockOut({ visible, onClose, onComplete, behaviorsCount, trialsCount }: Props) {
  const { activeSession, setActiveSession, elapsed } = useEVV();
  const [step, setStep] = useState<Step>("location");
  const [saving, setSaving] = useState(false);
  // Data recorded on the Session tab during this visit (kept on the phone until the visit is submitted)
  const [draft, setDraft] = useState<SessionDraft | null>(null);
  // Billing entry is created with the visit, so there's no second submission on the Time Entry screen.
  const { companyRole } = useRole();
  const [submitBilling, setSubmitBilling] = useState(true);
  const [cptCode, setCptCode] = useState<string | null>(null);
  const effectiveCpt = cptCode ?? (companyRole === "rbt" || companyRole === "bt" ? "97153" : "97155");

  // Location
  const [endLat, setEndLat] = useState<number | null>(null);
  const [endLon, setEndLon] = useState<number | null>(null);
  const [endGeofenceVerified, setEndGeofenceVerified] = useState(false);
  const [endDistance, setEndDistance] = useState<number | null>(null);
  const [locationChecking, setLocationChecking] = useState(false);
  const [locationChecked, setLocationChecked] = useState(false);

  // Time
  const [endTime, setEndTime] = useState(new Date().toTimeString().slice(0, 5));
  const [endAdjusted, setEndAdjusted] = useState(false);
  const [endReason, setEndReason] = useState("");
  const [endNotes, setEndNotes] = useState("");

  // Signatures
  const [rbtSignature, setRbtSignature] = useState<string | null>(null);
  const [guardianSignature, setGuardianSignature] = useState<string | null>(null);
  const [guardianUnavailable, setGuardianUnavailable] = useState(false);
  const [guardianUnavailableReason, setGuardianUnavailableReason] = useState("");
  const rbtSigRef = useRef<any>(null);
  const guardianSigRef = useRef<any>(null);

  async function checkEndLocation() {
    setLocationChecking(true);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== "granted") {
        Alert.alert("Location required", "Please allow location access.");
        setLocationChecking(false);
        return;
      }
      const pos = await Location.getCurrentPositionAsync({});
      setEndLat(pos.coords.latitude);
      setEndLon(pos.coords.longitude);

      if (activeSession?.start_lat && activeSession?.start_lon) {
        const dist = getDistanceMeters(
          pos.coords.latitude, pos.coords.longitude,
          activeSession.start_lat, activeSession.start_lon
        );
        setEndDistance(Math.round(dist));
        setEndGeofenceVerified(dist <= 300);
      }
      setLocationChecked(true);
    } catch (e) {
      Alert.alert("Error", "Could not get location.");
    }
    setLocationChecking(false);
  }

  // The client's full program, so the summary can show what was and wasn't tracked.
  const [program, setProgram] = useState<{ behaviors: { id: string; name: string }[]; targets: { id: string; program_name: string; target_name: string }[] }>({ behaviors: [], targets: [] });

  useEffect(() => {
    if (visible && activeSession) loadDraft(activeSession.id).then(d => setDraft(d && d.clientId === activeSession.client_id ? d : null));
  }, [visible, step, activeSession?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!visible || !activeSession) return;
    const cid = activeSession.client_id;
    Promise.all([
      cachedQuery<any[]>(`summary_beh_${cid}`, supabase.from("custom_behaviors").select("id, name").eq("client_id", cid).eq("is_active", true).order("display_order")),
      cachedQuery<any[]>(`summary_tgt_${cid}`, supabase.from("skill_targets").select("id, program_name, target_name").eq("client_id", cid).eq("is_active", true).order("display_order")),
    ]).then(([b, t]) => setProgram({ behaviors: b.data ?? [], targets: t.data ?? [] }));
  }, [visible, activeSession?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  async function completeEVV() {
    if (!activeSession) return;
    if (!guardianUnavailable && !guardianSignature) {
      Alert.alert("Signature Required", "Please get the parent/guardian signature or mark them as unavailable.");
      return;
    }
    if (guardianUnavailable && !guardianUnavailableReason) {
      Alert.alert("Reason Required", "Please select a reason why the guardian could not sign.");
      return;
    }

    setSaving(true);
    const user = await getCurrentUser();   // works offline (uses the saved login)
    if (!user) { setSaving(false); Alert.alert("Signed out", "Please sign in again."); return; }

    const today = new Date().toISOString().split("T")[0];
    const endDateTime = new Date();
if (endAdjusted) {
  // supports "YYYY-MM-DD HH:MM" or "YYYY-MM-DDTHH:MM" or just "HH:MM"
  const dtMatch = endTime.match(/^(\d{4})-(\d{2})-(\d{2})[\sT](\d{2}):(\d{2})$/);
  const timeMatch = endTime.match(/^(\d{2}):(\d{2})$/);
  if (dtMatch) {
    endDateTime.setFullYear(Number(dtMatch[1]), Number(dtMatch[2]) - 1, Number(dtMatch[3]));
    endDateTime.setHours(Number(dtMatch[4]), Number(dtMatch[5]), 0, 0);
  } else if (timeMatch) {
    endDateTime.setHours(Number(timeMatch[1]), Number(timeMatch[2]), 0, 0);
  }
}

    const duration = Math.floor((endDateTime.getTime() - new Date(activeSession.clock_in).getTime()) / 60000);

    try {
      const companyId = (await cachedQuery<any>(`company_${user.id}`, supabase.from("company_users").select("company_id, role").eq("user_id", user.id).eq("status", "active").limit(1).maybeSingle())).data?.company_id ?? null;
      const timeEntryUpdate = {
        clock_out: endDateTime.toISOString(),
        duration_minutes: duration,
        evv_end_lat: endLat,
        evv_end_lon: endLon,
        evv_end_geofence_verified: endGeofenceVerified,
        evv_end_distance: endDistance,
        end_time_adjusted: endAdjusted,
        end_adjustment_reason: endAdjusted ? endReason : null,
        end_notes: endNotes || null,
        rbt_signature: rbtSignature,
        rbt_signed_at: rbtSignature ? new Date().toISOString() : null,
        guardian_signature: guardianSignature,
        guardian_signed_at: guardianSignature ? new Date().toISOString() : null,
        guardian_unavailable: guardianUnavailable,
        guardian_unavailable_reason: guardianUnavailable ? guardianUnavailableReason : null,
        evv_complete: true,
        evv_completed_at: new Date().toISOString(),
      };
      // IDs are made on the phone so the visit, its data and its billing entry stay linked even offline.
      const evvId = newId();
      const evvPayload = {
        id: evvId,
        company_id: companyId,
        // time_entry_id links to the billing entry made later on the website's Time Entries
        // page, so it stays empty here. (Setting it to the clock-in record broke every save.)
        client_id: activeSession.client_id,
        rbt_id: user.id,
        date: today,
        actual_start: activeSession.clock_in,
        actual_end: endDateTime.toISOString(),
        start_lat: activeSession.start_lat,
        start_lon: activeSession.start_lon,
        start_geofence_verified: activeSession.geofence_verified,
        end_lat: endLat,
        end_lon: endLon,
        end_geofence_verified: endGeofenceVerified,
        end_geofence_distance: endDistance,
        start_time_adjusted: activeSession.start_time_adjusted,
        start_adjustment_reason: activeSession.start_adjustment_reason,
        end_time_adjusted: endAdjusted,
        end_adjustment_reason: endAdjusted ? endReason : null,
        rbt_signature: rbtSignature,
        rbt_signed_at: rbtSignature ? new Date().toISOString() : null,
        guardian_signature: guardianSignature,
        guardian_signed_at: guardianSignature ? new Date().toISOString() : null,
        guardian_unavailable: guardianUnavailable,
        guardian_unavailable_reason: guardianUnavailable ? guardianUnavailableReason : null,
        session_duration_minutes: duration,
        behaviors_recorded: behaviorsCount,
        trials_recorded: trialsCount,
        location_name: activeSession.location_name,
        evv_status: "complete",
      };
      const visitDraftAll = await loadDraft(activeSession.id);
      const visitDraftForVisit = visitDraftAll && visitDraftAll.clientId === activeSession.client_id && draftSummary(visitDraftAll).any ? visitDraftAll : null;
      const billingPayload = submitBilling ? {
        id: newId(), company_id: companyId, user_id: user.id, client_id: activeSession.client_id,
        date: today, start_time: activeSession.clock_in, end_time: endDateTime.toISOString(),
        duration_minutes: duration, session_type: "Direct Therapy", cpt_code: effectiveCpt,
        status: "pending", submitted_at: new Date().toISOString(),
        location_name: activeSession.location_name, geofence_verified: activeSession.geofence_verified,
        evv_record_id: evvId, notes: visitDraftForVisit?.notes?.trim() || null,
      } : null;

      // ── NO SIGNAL (or the visit itself started offline): save the whole visit to the phone's outbox.
      if (!(await isOnline()) || (await isClockInPending(activeSession.id))) {
        await queueVisit({
          timeEntryId: activeSession.id, clientName: activeSession.client_name,
          timeEntryUpdate, evv: evvPayload, draft: visitDraftForVisit,
          sessionCtx: { companyId: companyId ?? "", userId: user.id, date: today, start: activeSession.clock_in, end: endDateTime.toISOString() },
          billing: billingPayload,
        });
        setActiveSession(null);
        setSaving(false);
        onComplete();
        syncPendingVisits();   // uploads right away if the connection just came back
        Alert.alert(
          "📶 Visit saved offline",
          `${Math.floor(duration / 60)}h ${duration % 60}m visit for ${activeSession.client_name} is saved on your phone${visitDraftForVisit ? " with its session data" : ""}${billingPayload ? " and billing entry" : ""}.\n\nIt uploads automatically when you're back online. If it's over the authorized hours, it'll go to your BCBA/supervisor for approval then.`,
          [{ text: "OK" }]
        );
        return;
      }

      // ── ONLINE
      await supabase.from("time_entries").update(timeEntryUpdate).eq("id", activeSession.id);

      // Create EVV record. If it goes over the client's authorized hours, the database
      // holds it as "pending_approval" and sends a time change request to the BCBA/supervisor.
      const { data: savedEvv, error: evvError } = await supabase.from("evv_records").insert(evvPayload).select("id, evv_status").maybeSingle();

      if (evvError) throw new Error(`EVV record could not be saved: ${evvError.message}`);

      // Save the data recorded during this visit and link it to the EVV record.
      let dataMessage = "";
      if (visitDraftForVisit && savedEvv?.id) {
        const result = await persistSessionData(visitDraftForVisit, {
          companyId: companyId ?? "", userId: user.id, evvId: savedEvv.id, date: today,
          start: activeSession.clock_in, end: endDateTime.toISOString(),
        });
        if (result.ok) { await clearDraft(activeSession.id); dataMessage = "\nSession data saved."; }
        else dataMessage = `\n⚠️ ${result.error} Your data is still on this phone. Open the Session tab to save it to this visit.`;
      }

      // Create the billing entry for this visit (status "pending" = submitted for BCBA review).
      let billingMessage = "";
      if (billingPayload && savedEvv?.id) {
        const { data: entry, error: billErr } = await supabase.from("time_entry_logs").insert(billingPayload).select("id, status").single();
        if (billErr) billingMessage = `\n⚠️ Billing entry not created (${billErr.message}). Submit it from the Time Entry screen.`;
        else if (entry) {
          await supabase.from("evv_records").update({ time_entry_id: entry.id }).eq("id", savedEvv.id);
          billingMessage = entry.status === "pending_approval"
            ? "\nBilling entry will be released for review once the time change is approved."
            : `\nBilling entry (${effectiveCpt}) submitted for BCBA review.`;
        }
      }

      setActiveSession(null);
      setSaving(false);
      onComplete();

      if (savedEvv?.evv_status === "pending_approval") {
        Alert.alert(
          "⏳ Sent for Approval",
          `This visit (${Math.floor(duration / 60)}h ${duration % 60}m) goes over the client's authorized hours.\n\nIt was sent to your BCBA/supervisor for approval. You can add a reason in the Inbox. You'll be notified when they decide.${dataMessage}${billingMessage}`,
          [{ text: "OK" }]
        );
        return;
      }

      Alert.alert(
        "✅ Visit Complete",
        `EVV record saved.\nDuration: ${Math.floor(duration / 60)}h ${duration % 60}m${dataMessage}${billingMessage || "\n\nYou can now submit a time entry for billing."}`,
        [{ text: "OK" }]
      );
    } catch (e: any) {
      Alert.alert("Error", e.message);
      setSaving(false);
    }
  }

  function resetModal() {
    setStep("location");
    setLocationChecked(false);
    setEndLat(null); setEndLon(null);
    setEndGeofenceVerified(false); setEndDistance(null);
    setEndTime(new Date().toTimeString().slice(0, 5));
    setEndAdjusted(false); setEndReason(""); setEndNotes("");
    setRbtSignature(null); setGuardianSignature(null);
    setGuardianUnavailable(false); setGuardianUnavailableReason("");
  }

  if (!activeSession) return null;

  const startDt = new Date(activeSession.clock_in);

  return (
    <Modal visible={visible} animationType="slide" onRequestClose={onClose}>
      <View style={styles.container}>
        {/* HEADER */}
        <View style={styles.header}>
          <TouchableOpacity onPress={() => { resetModal(); onClose(); }} style={styles.closeBtn}>
            <Text style={styles.closeBtnText}>✕</Text>
          </TouchableOpacity>
          <Text style={styles.headerTitle}>End Visit — EVV</Text>
          <View style={styles.headerRight} />
        </View>

        {/* PROGRESS STEPS */}
        <View style={styles.steps}>
          {(["location", "time", "summary", "rbt_signature", "guardian_signature", "confirm"] as Step[]).map((s, i) => (
            <View key={s} style={[styles.stepDot, step === s && styles.stepDotActive,
              (["location", "time", "summary", "rbt_signature", "guardian_signature", "confirm"] as Step[]).indexOf(step) > i && styles.stepDotDone]} />
          ))}
        </View>

        <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: 24, paddingBottom: 40 }}>

          {/* STEP 1 — END LOCATION */}
          {step === "location" && (
            <View>
              <Text style={styles.stepTitle}>📍 Verify End Location</Text>
              <Text style={styles.stepSubtitle}>Confirm you are at the session location</Text>

              <View style={styles.sessionInfo}>
                <Text style={styles.sessionInfoLabel}>Client</Text>
                <Text style={styles.sessionInfoValue}>{activeSession.client_name}</Text>
                <Text style={styles.sessionInfoLabel}>Location</Text>
                <Text style={styles.sessionInfoValue}>{activeSession.location_name ?? "Unknown"}</Text>
                <Text style={styles.sessionInfoLabel}>Duration</Text>
                <Text style={styles.sessionInfoValue}>{fmt(elapsed)}</Text>
              </View>

              {!locationChecked ? (
                <TouchableOpacity style={styles.primaryBtn} onPress={checkEndLocation} disabled={locationChecking}>
                  {locationChecking ? <ActivityIndicator color="#fff" /> : <Text style={styles.primaryBtnText}>📍 Check My Location</Text>}
                </TouchableOpacity>
              ) : (
                <View style={[styles.geofenceResult, endGeofenceVerified ? styles.geofenceOk : styles.geofenceWarn]}>
                  <Text style={styles.geofenceEmoji}>{endGeofenceVerified ? "✅" : "⚠️"}</Text>
                  <Text style={styles.geofenceText}>
                    {endGeofenceVerified
                      ? `Location verified — ${endDistance}m from session address`
                      : `You are ${endDistance}m from session address`}
                  </Text>
                </View>
              )}

              {locationChecked && (
                <TouchableOpacity style={[styles.primaryBtn, { marginTop: 16 }]} onPress={() => setStep("time")}>
                  <Text style={styles.primaryBtnText}>Continue →</Text>
                </TouchableOpacity>
              )}

              <TouchableOpacity style={styles.skipBtn} onPress={() => setStep("time")}>
                <Text style={styles.skipBtnText}>Skip location check</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* STEP 2 — END TIME */}
{step === "time" && (
  <View>
    <Text style={styles.stepTitle}>⏱️ Confirm End Time</Text>
    <Text style={styles.stepSubtitle}>Verify or adjust the session end time</Text>

    <View style={styles.timeRow}>
      <View style={styles.timeBox}>
        <Text style={styles.timeBoxLabel}>Start</Text>
        <Text style={styles.timeBoxValue}>
          {startDt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </Text>
      </View>
      <Text style={styles.timeArrow}>→</Text>
      <View style={styles.timeBox}>
        <Text style={styles.timeBoxLabel}>End</Text>
        <Text style={styles.timeBoxValue}>{endTime}</Text>
      </View>
    </View>

    <View style={styles.durationBox}>
      <Text style={styles.durationLabel}>Total Duration</Text>
      <Text style={styles.durationValue}>{fmt(elapsed)}</Text>
    </View>

    <TouchableOpacity
      style={styles.adjustBtn}
      onPress={() => setEndAdjusted(true)}>
      <Text style={styles.adjustBtnText}>✏️ Adjust Date & Time</Text>
    </TouchableOpacity>

    {endAdjusted && (
      <View style={styles.adjustBox}>
        <Text style={styles.fieldLabel}>Date & Time (YYYY-MM-DD HH:MM)</Text>
        <TextInput
          style={styles.dtInput}
          value={endTime}
          onChangeText={setEndTime}
          placeholder="2026-06-14 17:30"
          keyboardType="numbers-and-punctuation"
          autoCapitalize="none"
        />
        <Text style={styles.dtHint}>Format: YYYY-MM-DD HH:MM (24hr)</Text>

        <Text style={[styles.fieldLabel, { marginTop: 16 }]}>Reason for time adjustment *</Text>
        {END_TIME_REASONS.map(r => (
          <TouchableOpacity key={r}
            style={[styles.reasonOption, endReason === r && styles.reasonOptionActive]}
            onPress={() => setEndReason(r)}>
            <Text style={[styles.reasonOptionText, endReason === r && styles.reasonOptionTextActive]}>{r}</Text>
            {endReason === r && <Text style={{ color: "#2563eb" }}>✓</Text>}
          </TouchableOpacity>
        ))}
      </View>
    )}

    <Text style={[styles.fieldLabel, { marginTop: 16 }]}>Session Notes (optional)</Text>
    <TextInput style={styles.notesInput} value={endNotes}
      onChangeText={setEndNotes}
      placeholder="Any notes about the session ending..."
      multiline numberOfLines={3} textAlignVertical="top" />

    <TouchableOpacity
      style={[styles.primaryBtn, { marginTop: 8 }]}
      onPress={() => {
        if (endAdjusted && !endReason) {
          Alert.alert("Required", "Please select a reason for the time adjustment.");
          return;
        }
        setStep("summary");
      }}>
      <Text style={styles.primaryBtnText}>Continue →</Text>
    </TouchableOpacity>
    <TouchableOpacity style={styles.backBtn} onPress={() => setStep("location")}>
      <Text style={styles.backBtnText}>‹ Back</Text>
    </TouchableOpacity>
  </View>
)}

          {/* STEP 3 — SESSION SUMMARY */}
          {step === "summary" && (
            <View>
              <Text style={styles.stepTitle}>📋 Session Summary</Text>
              <Text style={styles.stepSubtitle}>Review before signing</Text>
              <ClientHours clientId={activeSession.client_id} sessionMinutes={Math.round(elapsed / 60)} />
              {(() => {
                const sum = draftSummary(draft);
                const behCount = (id: string, name: string) => {
                  const rows = (draft?.behaviorEntries ?? []).filter(b => b.behaviorId === id);
                  const abc = (draft?.abcEntries ?? []).filter(a => a.behaviorId === id || (!a.behaviorId && a.behaviorName === name)).length;
                  const total = rows.reduce((n, r) => n + r.frequency, 0) + abc;
                  const detail = rows.filter(r => r.severityLabel).map(r => `${r.severityLabel} ×${r.frequency}`).join(", ");
                  return { total, detail: [detail, abc ? `ABC ×${abc}` : ""].filter(Boolean).join(" · ") };
                };
                const tgtStats = (id: string) => {
                  const t = (draft?.trialEntries ?? []).filter(x => x.targetId === id);
                  const correct = t.filter(x => x.result === "correct").length;
                  return { n: t.length, pct: t.length ? Math.round((correct / t.length) * 100) : 0 };
                };
                const row = (done: boolean) => ({ fontSize: 13, color: done ? "#166534" : "#6b7280", marginBottom: 3 });
                return (
                  <View style={{ backgroundColor: "#fff", borderRadius: 12, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: "#e5e7eb" }}>
                    <Text style={{ fontSize: 13, fontWeight: "800", color: "#111827", marginBottom: 8 }}>What was tracked this visit</Text>

                    <Text style={{ fontSize: 11, fontWeight: "700", color: "#6b7280", marginBottom: 4 }}>BEHAVIORS</Text>
                    {program.behaviors.length === 0 && <Text style={row(false)}>No behaviors set up for this client.</Text>}
                    {program.behaviors.map(b => {
                      const c = behCount(b.id, b.name);
                      return <Text key={b.id} style={row(c.total > 0)}>{c.total > 0 ? "✓" : "○"} {b.name}: {c.total > 0 ? `${c.total}${c.detail ? ` (${c.detail})` : ""}` : "0 recorded"}</Text>;
                    })}

                    <Text style={{ fontSize: 11, fontWeight: "700", color: "#6b7280", marginTop: 8, marginBottom: 4 }}>SKILL ACQUISITION</Text>
                    {program.targets.length === 0 && <Text style={row(false)}>No skill targets set up for this client.</Text>}
                    {program.targets.map(t => {
                      const st = tgtStats(t.id);
                      return <Text key={t.id} style={row(st.n > 0)}>{st.n > 0 ? "✓" : "○"} {t.program_name}: {t.target_name}: {st.n > 0 ? `${st.n} trials, ${st.pct}% correct` : "not run"}</Text>;
                    })}
                    {(draft?.trials.length ?? 0) > 0 && <Text style={row(true)}>✓ DTT ({draft?.trialProgram || "program"}): {draft?.trials.length} trials</Text>}

                    <Text style={{ fontSize: 11, fontWeight: "700", color: "#6b7280", marginTop: 8, marginBottom: 4 }}>NOTE & INTERVENTIONS</Text>
                    <Text style={row(sum.interventions > 0)}>{sum.interventions > 0 ? "✓" : "○"} Interventions: {sum.interventions > 0 ? draft?.interventions.join(", ") : "none selected"}</Text>
                    <Text style={row(sum.hasNotes)}>{sum.hasNotes ? "✓" : "○"} Session note: {sum.hasNotes ? "written" : "not written"}</Text>

                    <TouchableOpacity onPress={() => { onClose(); router.push("/(tabs)/session"); }}
                      style={{ marginTop: 10, borderWidth: 1, borderColor: "#2563eb", borderRadius: 10, paddingVertical: 10, alignItems: "center" }}>
                      <Text style={{ color: "#2563eb", fontWeight: "700" }}>＋ Add more data before submitting</Text>
                    </TouchableOpacity>
                    <Text style={{ fontSize: 11, color: "#2563eb", marginTop: 6, textAlign: "center" }}>Everything above saves with this visit when you submit.</Text>
                  </View>
                );
              })()}

              <View style={styles.summaryCard}>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Client</Text>
                  <Text style={styles.summaryValue}>{activeSession.client_name}</Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Date</Text>
                  <Text style={styles.summaryValue}>{new Date().toLocaleDateString()}</Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Start Time</Text>
                  <Text style={styles.summaryValue}>
                    {startDt.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
                    {activeSession.start_time_adjusted && " ⚠️ Adjusted"}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>End Time</Text>
                  <Text style={styles.summaryValue}>
                    {endTime}
                    {endAdjusted && " ⚠️ Adjusted"}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Duration</Text>
                  <Text style={styles.summaryValue}>{fmt(elapsed)}</Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Location</Text>
                  <Text style={styles.summaryValue}>
                    {activeSession.location_name}
                    {endGeofenceVerified ? " ✅" : locationChecked ? " ⚠️" : " —"}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Behaviors</Text>
                  <Text style={styles.summaryValue}>{behaviorsCount} recorded</Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Trials</Text>
                  <Text style={styles.summaryValue}>{trialsCount} recorded</Text>
                </View>
              </View>

              <TouchableOpacity style={styles.primaryBtn} onPress={() => setStep("rbt_signature")}>
                <Text style={styles.primaryBtnText}>Proceed to Signatures →</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.backBtn} onPress={() => setStep("time")}>
                <Text style={styles.backBtnText}>‹ Back</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* STEP 4 — RBT SIGNATURE */}
          {step === "rbt_signature" && (
            <View>
              <Text style={styles.stepTitle}>✍️ RBT Signature</Text>
              <Text style={styles.stepSubtitle}>Sign to verify this visit occurred as documented</Text>

              <View style={styles.sigBox}>
                {rbtSignature ? (
                  <View style={styles.sigDone}>
                    <Text style={styles.sigDoneText}>✅ Signature captured</Text>
                    <TouchableOpacity onPress={() => setRbtSignature(null)}>
                      <Text style={styles.sigClearText}>Clear & redo</Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View style={{ height: 200 }}>
                    <SignatureCanvas
                      ref={rbtSigRef}
                      onOK={(sig: string) => setRbtSignature(sig)}
                      onEmpty={() => {}}
                      descriptionText="Sign above"
                      clearText="Clear"
                      confirmText="Save Signature"
                      webStyle={`.m-signature-pad { box-shadow: none; border: 1px solid #e5e7eb; border-radius: 12px; } .m-signature-pad--body { border: none; }`}
                    />
                  </View>
                )}
              </View>

              <TouchableOpacity
                style={[styles.primaryBtn, !rbtSignature && styles.primaryBtnDisabled]}
                onPress={() => rbtSignature ? setStep("guardian_signature") : rbtSigRef.current?.readSignature()}
                disabled={false}>
                <Text style={styles.primaryBtnText}>{rbtSignature ? "Continue →" : "Save Signature"}</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.backBtn} onPress={() => setStep("summary")}>
                <Text style={styles.backBtnText}>‹ Back</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* STEP 5 — GUARDIAN SIGNATURE */}
          {step === "guardian_signature" && (
            <View>
              <Text style={styles.stepTitle}>✍️ Parent/Guardian Signature</Text>
              <Text style={styles.stepSubtitle}>Parent or guardian must sign to confirm visit</Text>

              <View style={styles.unavailableToggle}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.unavailableLabel}>Parent/Guardian unavailable to sign</Text>
                  <Text style={styles.unavailableSubLabel}>Check if they cannot sign right now</Text>
                </View>
                <Switch value={guardianUnavailable} onValueChange={setGuardianUnavailable} trackColor={{ true: "#dc2626" }} />
              </View>

              {guardianUnavailable ? (
                <View style={{ marginTop: 12 }}>
                  <Text style={styles.fieldLabel}>Reason guardian could not sign *</Text>
                  {GUARDIAN_UNAVAILABLE_REASONS.map(r => (
                    <TouchableOpacity key={r}
                      style={[styles.reasonOption, guardianUnavailableReason === r && styles.reasonOptionActive]}
                      onPress={() => setGuardianUnavailableReason(r)}>
                      <Text style={[styles.reasonOptionText, guardianUnavailableReason === r && styles.reasonOptionTextActive]}>{r}</Text>
                      {guardianUnavailableReason === r && <Text style={{ color: "#2563eb" }}>✓</Text>}
                    </TouchableOpacity>
                  ))}
                </View>
              ) : (
                <View style={styles.sigBox}>
                  {guardianSignature ? (
                    <View style={styles.sigDone}>
                      <Text style={styles.sigDoneText}>✅ Signature captured</Text>
                      <TouchableOpacity onPress={() => setGuardianSignature(null)}>
                        <Text style={styles.sigClearText}>Clear & redo</Text>
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={{ height: 200 }}>
                      <SignatureCanvas
                        ref={guardianSigRef}
                        onOK={(sig: string) => setGuardianSignature(sig)}
                        onEmpty={() => {}}
                        descriptionText="Parent/Guardian signs above"
                        clearText="Clear"
                        confirmText="Save Signature"
                        webStyle={`.m-signature-pad { box-shadow: none; border: 1px solid #e5e7eb; border-radius: 12px; } .m-signature-pad--body { border: none; }`}
                      />
                    </View>
                  )}
                </View>
              )}

              <TouchableOpacity
                style={[styles.primaryBtn, { marginTop: 16 },
                  (!guardianSignature && !guardianUnavailable) && styles.primaryBtnDisabled]}
                onPress={() => {
                  if (!guardianUnavailable && !guardianSignature) {
                    guardianSigRef.current?.readSignature();
                    return;
                  }
                  if (guardianUnavailable && !guardianUnavailableReason) {
                    Alert.alert("Required", "Please select a reason.");
                    return;
                  }
                  setStep("confirm");
                }}>
                <Text style={styles.primaryBtnText}>
                  {(!guardianSignature && !guardianUnavailable) ? "Save Signature" : "Continue →"}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.backBtn} onPress={() => setStep("rbt_signature")}>
                <Text style={styles.backBtnText}>‹ Back</Text>
              </TouchableOpacity>
            </View>
          )}

          {/* STEP 6 — CONFIRM & SUBMIT */}
          {step === "confirm" && (
            <View>
              <Text style={styles.stepTitle}>✅ Confirm & Submit EVV</Text>
              <Text style={styles.stepSubtitle}>This record will be locked after submission</Text>

              <View style={styles.summaryCard}>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>RBT Signature</Text>
                  <Text style={[styles.summaryValue, { color: "#16a34a" }]}>✅ Signed</Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Guardian Signature</Text>
                  <Text style={[styles.summaryValue, { color: guardianSignature ? "#16a34a" : "#d97706" }]}>
                    {guardianSignature ? "✅ Signed" : `⚠️ ${guardianUnavailableReason}`}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>End Location</Text>
                  <Text style={[styles.summaryValue, { color: endGeofenceVerified ? "#16a34a" : "#d97706" }]}>
                    {endGeofenceVerified ? "✅ Verified" : locationChecked ? `⚠️ ${endDistance}m away` : "— Not checked"}
                  </Text>
                </View>
                <View style={styles.summaryRow}>
                  <Text style={styles.summaryLabel}>Duration</Text>
                  <Text style={styles.summaryValue}>{fmt(elapsed)}</Text>
                </View>
                {endAdjusted && (
                  <View style={styles.summaryRow}>
                    <Text style={styles.summaryLabel}>Time Adjusted</Text>
                    <Text style={[styles.summaryValue, { color: "#d97706" }]}>⚠️ {endReason}</Text>
                  </View>
                )}
              </View>

              <View style={{ backgroundColor: "#f8fafc", borderRadius: 12, padding: 12, marginBottom: 12, borderWidth: 1, borderColor: "#e5e7eb" }}>
                <TouchableOpacity onPress={() => setSubmitBilling(!submitBilling)} style={{ flexDirection: "row", alignItems: "center", marginBottom: submitBilling ? 10 : 0 }}>
                  <Text style={{ fontSize: 18, marginRight: 8 }}>{submitBilling ? "☑️" : "⬜"}</Text>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: "#111827", flex: 1 }}>Also submit the billing entry for this visit</Text>
                </TouchableOpacity>
                {submitBilling && (
                  <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
                    {BILLING_CODES.map(c => (
                      <TouchableOpacity key={c.code} onPress={() => setCptCode(c.code)}
                        style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: 16, borderWidth: 1,
                          borderColor: effectiveCpt === c.code ? "#2563eb" : "#d1d5db",
                          backgroundColor: effectiveCpt === c.code ? "#2563eb" : "#fff" }}>
                        <Text style={{ fontSize: 12, color: effectiveCpt === c.code ? "#fff" : "#374151", fontWeight: "600" }}>{c.label}</Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                )}
                {!submitBilling && <Text style={{ fontSize: 12, color: "#6b7280", marginTop: 4 }}>You can submit it later from the Time Entry screen.</Text>}
              </View>

              <View style={styles.lockWarning}>
                <Text style={styles.lockWarningText}>
                  🔒 Once submitted, this EVV record cannot be modified. It will be stored as the official record of this visit.
                </Text>
              </View>

              <TouchableOpacity
                style={[styles.submitBtn, saving && { opacity: 0.6 }]}
                onPress={completeEVV}
                disabled={saving}>
                {saving ? <ActivityIndicator color="#fff" /> : <Text style={styles.submitBtnText}>✅ Submit EVV Record</Text>}
              </TouchableOpacity>
              <TouchableOpacity style={styles.backBtn} onPress={() => setStep("guardian_signature")}>
                <Text style={styles.backBtnText}>‹ Back</Text>
              </TouchableOpacity>
            </View>
          )}
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
    adjustBtn: { backgroundColor: "#f3f4f6", borderRadius: 10, paddingVertical: 12, alignItems: "center", marginBottom: 12 },
    adjustBtnText: { fontSize: 14, color: "#374151", fontWeight: "600" },
    adjustBox: { backgroundColor: "#fff", borderRadius: 14, padding: 16, borderWidth: 1, borderColor: "#e5e7eb", marginBottom: 8 },
    dtInput: { backgroundColor: "#f9fafb", borderWidth: 1, borderColor: "#d1d5db", borderRadius: 10, paddingHorizontal: 16, paddingVertical: 14, fontSize: 18, fontWeight: "700", color: "#111827", textAlign: "center", marginBottom: 4 },
    dtHint: { fontSize: 12, color: "#9ca3af", textAlign: "center" },
  container: { flex: 1, backgroundColor: "#f9fafb" },
  header: { backgroundColor: "#1a2234", paddingTop: 56, paddingBottom: 16, paddingHorizontal: 20, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  headerTitle: { fontSize: 18, fontWeight: "800", color: "#fff" },
  closeBtn: { width: 36, height: 36, alignItems: "center", justifyContent: "center" },
  closeBtnText: { color: "#fff", fontSize: 18 },
  headerRight: { width: 36 },
  steps: { flexDirection: "row", justifyContent: "center", gap: 8, paddingVertical: 12, backgroundColor: "#fff", borderBottomWidth: 1, borderBottomColor: "#f3f4f6" },
  stepDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: "#e5e7eb" },
  stepDotActive: { backgroundColor: "#2563eb", width: 24 },
  stepDotDone: { backgroundColor: "#16a34a" },
  stepTitle: { fontSize: 22, fontWeight: "800", color: "#111827", marginBottom: 6 },
  stepSubtitle: { fontSize: 14, color: "#6b7280", marginBottom: 24 },
  sessionInfo: { backgroundColor: "#fff", borderRadius: 14, padding: 16, marginBottom: 20, borderWidth: 1, borderColor: "#e5e7eb" },
  sessionInfoLabel: { fontSize: 11, fontWeight: "700", color: "#9ca3af", textTransform: "uppercase", marginTop: 8 },
  sessionInfoValue: { fontSize: 16, fontWeight: "600", color: "#111827", marginTop: 2 },
  primaryBtn: { backgroundColor: "#2563eb", paddingVertical: 16, borderRadius: 14, alignItems: "center", marginBottom: 10 },
  primaryBtnDisabled: { backgroundColor: "#93c5fd" },
  primaryBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  skipBtn: { paddingVertical: 12, alignItems: "center" },
  skipBtnText: { color: "#9ca3af", fontSize: 14, textDecorationLine: "underline" },
  backBtn: { paddingVertical: 12, alignItems: "center" },
  backBtnText: { color: "#6b7280", fontSize: 14 },
  geofenceResult: { borderRadius: 12, padding: 16, alignItems: "center", marginBottom: 16 },
  geofenceOk: { backgroundColor: "#f0fdf4" },
  geofenceWarn: { backgroundColor: "#fffbeb" },
  geofenceEmoji: { fontSize: 32, marginBottom: 8 },
  geofenceText: { fontSize: 14, fontWeight: "600", color: "#374151", textAlign: "center" },
  timeRow: { flexDirection: "row", alignItems: "center", gap: 12, marginBottom: 16 },
  timeBox: { flex: 1, backgroundColor: "#fff", borderRadius: 12, padding: 14, alignItems: "center", borderWidth: 1, borderColor: "#e5e7eb" },
  timeBoxLabel: { fontSize: 11, fontWeight: "700", color: "#9ca3af", textTransform: "uppercase", marginBottom: 6 },
  timeBoxValue: { fontSize: 20, fontWeight: "800", color: "#111827" },
  timeInput: { fontSize: 20, fontWeight: "800", color: "#111827", textAlign: "center", borderWidth: 0, padding: 0 },
  timeArrow: { fontSize: 20, color: "#9ca3af" },
  durationBox: { backgroundColor: "#eff6ff", borderRadius: 12, padding: 14, alignItems: "center", marginBottom: 20 },
  durationLabel: { fontSize: 12, color: "#6b7280", fontWeight: "600" },
  durationValue: { fontSize: 28, fontWeight: "900", color: "#2563eb", fontVariant: ["tabular-nums"] },
  fieldLabel: { fontSize: 12, fontWeight: "700", color: "#6b7280", textTransform: "uppercase", marginBottom: 8, letterSpacing: 0.5 },
  reasonOption: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: 12, borderRadius: 10, borderWidth: 1, borderColor: "#e5e7eb", marginBottom: 6, backgroundColor: "#fff" },
  reasonOptionActive: { backgroundColor: "#eff6ff", borderColor: "#2563eb" },
  reasonOptionText: { fontSize: 13, color: "#374151" },
  reasonOptionTextActive: { color: "#2563eb", fontWeight: "600" },
  notesInput: { borderWidth: 1, borderColor: "#d1d5db", borderRadius: 10, paddingHorizontal: 14, paddingVertical: 12, fontSize: 14, color: "#111827", minHeight: 80, marginBottom: 16, backgroundColor: "#fff" },
  summaryCard: { backgroundColor: "#fff", borderRadius: 14, padding: 16, marginBottom: 20, borderWidth: 1, borderColor: "#e5e7eb", gap: 8 },
  summaryRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", paddingVertical: 4, borderBottomWidth: 1, borderBottomColor: "#f9fafb" },
  summaryLabel: { fontSize: 13, color: "#6b7280", fontWeight: "500" },
  summaryValue: { fontSize: 13, fontWeight: "600", color: "#111827", flex: 1, textAlign: "right" },
  sigBox: { backgroundColor: "#fff", borderRadius: 14, borderWidth: 1, borderColor: "#e5e7eb", overflow: "hidden", marginBottom: 16, minHeight: 200 },
  sigDone: { alignItems: "center", paddingVertical: 32, gap: 12 },
  sigDoneText: { fontSize: 16, fontWeight: "700", color: "#16a34a" },
  sigClearText: { fontSize: 13, color: "#6b7280", textDecorationLine: "underline" },
  unavailableToggle: { flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 12, padding: 14, borderWidth: 1, borderColor: "#e5e7eb", marginBottom: 16, gap: 12 },
  unavailableLabel: { fontSize: 14, fontWeight: "600", color: "#111827" },
  unavailableSubLabel: { fontSize: 12, color: "#9ca3af", marginTop: 2 },
  lockWarning: { backgroundColor: "#fef9c3", borderRadius: 10, padding: 12, marginBottom: 16 },
  lockWarningText: { fontSize: 12, color: "#92400e", lineHeight: 18 },
  submitBtn: { backgroundColor: "#16a34a", paddingVertical: 16, borderRadius: 14, alignItems: "center", marginBottom: 10 },
  submitBtnText: { color: "#fff", fontSize: 16, fontWeight: "700" },
});