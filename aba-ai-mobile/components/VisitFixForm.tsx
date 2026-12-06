import { useEffect, useRef, useState } from "react";
import { View, Text, TextInput, TouchableOpacity, ScrollView, Modal, Alert, ActivityIndicator, StyleSheet, Image } from "react-native";
import SignatureCanvas from "react-native-signature-canvas";
import { supabase } from "../lib/supabase";

/**
 * Fix a visit a BCBA sent back: note, billing code, times, signatures and reasons.
 * Every change is logged (visit_corrections) and the visit goes back to the BCBA for review.
 */

const CPT_OPTIONS = ["97153", "97155", "97156", "97151", "97152"];
const TIME_REASONS = ["Wrong time entered", "Forgot to end session", "Session ran over", "App failed to open", "Technical issues", "Other"];
const GUARDIAN_REASONS = [
  "Parent/Guardian not present", "Parent/Guardian refused to sign", "App technical failure",
  "Language barrier", "Child only — no guardian required", "Telehealth session", "Other",
];

type Entry = { id: string; date: string; start_time: string; end_time: string; cpt_code: string | null; notes?: string | null; evv_record_id: string | null };

const hhmm = (iso: string | null | undefined) => {
  if (!iso) return "";
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};
const fmt12 = (iso: string | null | undefined) => iso ? new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }) : "—";

/** Same calendar day as `baseIso`, at the typed HH:MM (24h or with am/pm). */
function withTime(baseIso: string, typed: string): Date | null {
  const m = typed.trim().toLowerCase().match(/^(\d{1,2}):(\d{2})\s*(am|pm)?$/);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2]);
  if (m[3] === "pm" && h < 12) h += 12;
  if (m[3] === "am" && h === 12) h = 0;
  if (h > 23 || min > 59) return null;
  const d = new Date(baseIso);
  d.setHours(h, min, 0, 0);
  return d;
}

export default function VisitFixForm({ entry, onDone }: { entry: Entry; onDone: () => void }) {
  const [evv, setEvv] = useState<any | null>(null);
  const [loading, setLoading] = useState(true);
  const [note, setNote] = useState(entry.notes ?? "");
  const [cpt, setCpt] = useState(entry.cpt_code ?? "97153");
  const [start, setStart] = useState(hhmm(entry.start_time));
  const [end, setEnd] = useState(hhmm(entry.end_time));
  const [timeReason, setTimeReason] = useState("");
  const [rbtSig, setRbtSig] = useState<string | null>(null);
  const [guardianSig, setGuardianSig] = useState<string | null>(null);
  const [guardianUnavailable, setGuardianUnavailable] = useState(false);
  const [guardianReason, setGuardianReason] = useState("");
  const [reply, setReply] = useState("");
  const [signing, setSigning] = useState<null | "rbt" | "guardian">(null);
  const [saving, setSaving] = useState(false);
  const sigRef = useRef<any>(null);

  useEffect(() => {
    (async () => {
      if (entry.evv_record_id) {
        const { data } = await supabase.from("evv_records").select("*").eq("id", entry.evv_record_id).maybeSingle();
        if (data) {
          setEvv(data);
          setStart(hhmm(data.actual_start)); setEnd(hhmm(data.actual_end));
          if (!data.guardian_signature && data.guardian_unavailable) { setGuardianUnavailable(true); setGuardianReason(data.guardian_unavailable_reason ?? ""); }
          if (!entry.notes && data.session_notes) setNote(data.session_notes);
        }
      }
      setLoading(false);
    })();
  }, [entry.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const origStart = evv?.actual_start ?? entry.start_time;
  const origEnd = evv?.actual_end ?? entry.end_time;
  const timeChanged = start !== hhmm(origStart) || end !== hhmm(origEnd);

  async function submit() {
    if (!reply.trim()) { Alert.alert("Add a reply", "Tell your BCBA what you changed."); return; }
    const changes: Record<string, any> = { note, cpt };
    if (timeChanged) {
      const s = withTime(origStart, start); const e = withTime(origEnd, end);
      if (!s || !e) { Alert.alert("Check the times", "Enter times like 9:30 or 2:15 pm."); return; }
      if (e <= s) { Alert.alert("Check the times", "End time must be after the start time."); return; }
      if (!timeReason) { Alert.alert("Reason needed", "Pick why the time is changing."); return; }
      changes.start = s.toISOString(); changes.end = e.toISOString(); changes.time_reason = timeReason;
    }
    if (rbtSig) changes.rbt_signature = rbtSig;
    if (guardianSig) changes.guardian_signature = guardianSig;
    else if (guardianUnavailable) {
      if (!guardianReason) { Alert.alert("Reason needed", "Pick why the guardian couldn't sign."); return; }
      changes.guardian_unavailable = true; changes.guardian_unavailable_reason = guardianReason;
    }

    setSaving(true);
    const { data, error } = await supabase.rpc("resubmit_visit", { p_log: entry.id, p_changes: changes, p_reply: reply });
    setSaving(false);
    if (error) { Alert.alert("Couldn't resubmit", error.message); return; }
    Alert.alert("Resubmitted", data === "pending_approval"
      ? "The new time goes over the client's authorized hours, so it goes to your BCBA/supervisor for a time change approval first, then back to review."
      : "Sent back to your BCBA for review.");
    onDone();
  }

  if (loading) return <ActivityIndicator style={{ marginTop: 10 }} />;

  const sigStatus = (sig: string | null, onFile: boolean) =>
    sig ? "✓ New signature captured" : onFile ? "✓ On file" : "✗ Missing";

  return (
    <View style={st.box}>
      <Text style={st.title}>✏️ Fix & Resubmit</Text>
      <Text style={st.hint}>Change anything your BCBA asked for. Every change is recorded with your reason, and the visit goes back to them to approve.</Text>

      {/* NOTE */}
      <Text style={st.label}>Session note</Text>
      <TextInput style={st.input} multiline value={note} onChangeText={setNote} placeholder="Session note…" placeholderTextColor="#9ca3af" />

      {/* CPT */}
      <Text style={st.label}>Billing code</Text>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginBottom: 12 }}>
        {CPT_OPTIONS.map(code => (
          <TouchableOpacity key={code} onPress={() => setCpt(code)} style={[st.chip, cpt === code && st.chipOn]}>
            <Text style={[st.chipText, cpt === code && st.chipTextOn]}>{code}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>

      {/* TIME */}
      <Text style={st.label}>Visit time</Text>
      <Text style={st.small}>Recorded: {fmt12(origStart)} – {fmt12(origEnd)}</Text>
      <View style={{ flexDirection: "row", gap: 10, marginBottom: 8 }}>
        <View style={{ flex: 1 }}>
          <Text style={st.small}>Start</Text>
          <TextInput style={st.timeInput} value={start} onChangeText={setStart} placeholder="9:00" placeholderTextColor="#9ca3af" />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={st.small}>End</Text>
          <TextInput style={st.timeInput} value={end} onChangeText={setEnd} placeholder="10:00" placeholderTextColor="#9ca3af" />
        </View>
      </View>
      {timeChanged && (
        <>
          <Text style={st.small}>Why is the time changing?</Text>
          <View style={st.wrap}>
            {TIME_REASONS.map(r => (
              <TouchableOpacity key={r} onPress={() => setTimeReason(r)} style={[st.chip, timeReason === r && st.chipOn]}>
                <Text style={[st.chipText, timeReason === r && st.chipTextOn]}>{r}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </>
      )}

      {/* SIGNATURES */}
      {evv && (
        <>
          <Text style={[st.label, { marginTop: 4 }]}>Signatures</Text>
          <View style={st.sigRow}>
            <View style={{ flex: 1 }}>
              <Text style={st.sigName}>Your signature</Text>
              <Text style={[st.small, { color: rbtSig || evv.rbt_signature ? "#16a34a" : "#dc2626" }]}>{sigStatus(rbtSig, !!evv.rbt_signature)}</Text>
            </View>
            <TouchableOpacity style={st.sigBtn} onPress={() => setSigning("rbt")}><Text style={st.sigBtnText}>{evv.rbt_signature || rbtSig ? "Re-sign" : "Sign"}</Text></TouchableOpacity>
          </View>
          {rbtSig && <Image source={{ uri: rbtSig }} style={st.sigPreview} resizeMode="contain" />}

          <View style={st.sigRow}>
            <View style={{ flex: 1 }}>
              <Text style={st.sigName}>Guardian signature</Text>
              <Text style={[st.small, { color: guardianSig || evv.guardian_signature ? "#16a34a" : guardianUnavailable ? "#d97706" : "#dc2626" }]}>
                {guardianSig ? "✓ New signature captured (marked as signed after the visit)"
                  : evv.guardian_signature ? "✓ On file"
                  : guardianUnavailable ? `Unavailable${guardianReason ? ` — ${guardianReason}` : ""}` : "✗ Missing"}
              </Text>
            </View>
            <TouchableOpacity style={st.sigBtn} onPress={() => setSigning("guardian")}><Text style={st.sigBtnText}>{evv.guardian_signature || guardianSig ? "Re-sign" : "Get signature"}</Text></TouchableOpacity>
          </View>
          {guardianSig && <Image source={{ uri: guardianSig }} style={st.sigPreview} resizeMode="contain" />}
          {!guardianSig && !evv.guardian_signature && (
            <>
              <TouchableOpacity onPress={() => setGuardianUnavailable(!guardianUnavailable)} style={{ marginBottom: 6 }}>
                <Text style={{ color: "#2563eb", fontSize: 13 }}>{guardianUnavailable ? "☑" : "☐"} Guardian couldn&apos;t sign</Text>
              </TouchableOpacity>
              {guardianUnavailable && (
                <View style={st.wrap}>
                  {GUARDIAN_REASONS.map(r => (
                    <TouchableOpacity key={r} onPress={() => setGuardianReason(r)} style={[st.chip, guardianReason === r && st.chipOn]}>
                      <Text style={[st.chipText, guardianReason === r && st.chipTextOn]}>{r}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              )}
            </>
          )}
        </>
      )}

      {/* REPLY */}
      <Text style={[st.label, { marginTop: 8 }]}>Reply to your BCBA (what you changed)</Text>
      <TextInput style={[st.input, { minHeight: 50 }]} multiline value={reply} onChangeText={setReply}
        placeholder="e.g. Corrected the end time and got the guardian's signature" placeholderTextColor="#9ca3af" />

      <TouchableOpacity style={[st.submit, saving && { opacity: 0.6 }]} disabled={saving} onPress={submit}>
        {saving ? <ActivityIndicator color="#fff" /> : <Text style={st.submitText}>Resubmit for Review</Text>}
      </TouchableOpacity>

      {/* SIGNATURE PAD */}
      <Modal visible={signing !== null} animationType="slide" onRequestClose={() => setSigning(null)}>
        <View style={{ flex: 1, paddingTop: 60, paddingHorizontal: 16, backgroundColor: "#fff" }}>
          <Text style={st.title}>{signing === "rbt" ? "Your signature" : "Guardian signature"}</Text>
          <View style={{ height: 260, marginBottom: 12 }}>
            {signing && (
              <SignatureCanvas
                ref={sigRef}
                onOK={(sig: string) => { signing === "rbt" ? setRbtSig(sig) : (setGuardianSig(sig), setGuardianUnavailable(false)); setSigning(null); }}
                onEmpty={() => Alert.alert("Please sign first")}
                descriptionText=""
                webStyle={`.m-signature-pad { box-shadow: none; border: 1px solid #e5e7eb; border-radius: 12px; } .m-signature-pad--body { border: none; } .m-signature-pad--footer { display: none; }`}
              />
            )}
          </View>
          <View style={{ flexDirection: "row", gap: 10 }}>
            <TouchableOpacity style={[st.submit, { flex: 1, backgroundColor: "#6b7280" }]} onPress={() => sigRef.current?.clearSignature()}><Text style={st.submitText}>Clear</Text></TouchableOpacity>
            <TouchableOpacity style={[st.submit, { flex: 1 }]} onPress={() => sigRef.current?.readSignature()}><Text style={st.submitText}>Save</Text></TouchableOpacity>
          </View>
          <TouchableOpacity onPress={() => setSigning(null)} style={{ alignItems: "center", marginTop: 8 }}><Text style={{ color: "#6b7280" }}>Cancel</Text></TouchableOpacity>
        </View>
      </Modal>
    </View>
  );
}

const st = StyleSheet.create({
  box: { backgroundColor: "#f9fafb", borderRadius: 10, padding: 12, marginTop: 10, borderWidth: 1, borderColor: "#e5e7eb" },
  title: { fontSize: 15, fontWeight: "700", color: "#111827", marginBottom: 6 },
  hint: { fontSize: 12, color: "#6b7280", marginBottom: 12, lineHeight: 17 },
  label: { fontSize: 11, fontWeight: "700", color: "#6b7280", textTransform: "uppercase", marginBottom: 4 },
  small: { fontSize: 12, color: "#6b7280", marginBottom: 4 },
  input: { borderWidth: 1, borderColor: "#d1d5db", borderRadius: 8, padding: 10, fontSize: 14, color: "#111827", backgroundColor: "#fff", minHeight: 90, textAlignVertical: "top", marginBottom: 12 },
  timeInput: { borderWidth: 1, borderColor: "#d1d5db", borderRadius: 8, padding: 10, fontSize: 15, color: "#111827", backgroundColor: "#fff" },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginBottom: 12 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1, borderColor: "#d1d5db", backgroundColor: "#fff", marginRight: 6 },
  chipOn: { backgroundColor: "#2563eb", borderColor: "#2563eb" },
  chipText: { fontSize: 12, color: "#374151" },
  chipTextOn: { color: "#fff", fontWeight: "600" },
  sigRow: { flexDirection: "row", alignItems: "center", backgroundColor: "#fff", borderRadius: 8, padding: 10, marginBottom: 6, borderWidth: 1, borderColor: "#e5e7eb" },
  sigName: { fontSize: 13, fontWeight: "600", color: "#111827" },
  sigBtn: { backgroundColor: "#eff6ff", paddingHorizontal: 12, paddingVertical: 8, borderRadius: 8 },
  sigBtnText: { color: "#2563eb", fontWeight: "700", fontSize: 12 },
  sigPreview: { height: 60, backgroundColor: "#fff", borderRadius: 8, marginBottom: 8 },
  submit: { backgroundColor: "#2563eb", paddingVertical: 14, borderRadius: 12, alignItems: "center" },
  submitText: { color: "#fff", fontWeight: "700", fontSize: 14 },
});
