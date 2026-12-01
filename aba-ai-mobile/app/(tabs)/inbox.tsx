import { useCallback, useEffect, useState } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator,
  TextInput, RefreshControl, Alert,
} from "react-native";
import { supabase } from "../../lib/supabase";
import { cachedQuery, getCurrentUser } from "../../lib/offline";
import { useRole } from "../../lib/RoleContext";
import AppHeader from "../../components/AppHeader";

const API_URL = "https://aba-ai-assistant.com";

type Over = { period: string; limit_hours: number; used_hours: number; over_by_hours: number };
type TimeRequest = {
  id: string; client_id: string; requested_by: string | null; session_date: string;
  requested_minutes: number; over_details: Over[]; reason: string | null;
  status: "pending" | "approved" | "denied"; decision_note: string | null; created_at: string;
};
type Notification = { id: string; message: string; type: string; read: boolean; created_at: string; metadata: any | null };

const PERIOD: Record<string, string> = { week: "weekly", month: "monthly", year: "yearly" };

export default function InboxScreen() {
  const { canApprove } = useRole();
  const [userId, setUserId] = useState("");
  const [toDecide, setToDecide] = useState<TimeRequest[]>([]);
  const [mine, setMine] = useState<TimeRequest[]>([]);
  const [notifications, setNotifications] = useState<Notification[]>([]);
  const [names, setNames] = useState<Record<string, string>>({});
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const load = useCallback(async () => {
    const user = await getCurrentUser();
    if (!user) { setLoading(false); return; }
    setUserId(user.id);
    const { data: cu } = await cachedQuery<any>(`company_${user.id}`,
      supabase.from("company_users").select("company_id, role").eq("user_id", user.id).eq("status", "active").limit(1).maybeSingle());

    const [{ data: pending }, { data: myReqs }, { data: notifs }] = await Promise.all([
      canApprove && cu?.company_id
        ? cachedQuery<TimeRequest[]>(`inbox_pending_${cu.company_id}`,
            supabase.from("time_change_requests").select("*").eq("company_id", cu.company_id).eq("status", "pending").order("created_at", { ascending: false }))
        : Promise.resolve({ data: [] as TimeRequest[] }),
      cachedQuery<TimeRequest[]>(`inbox_mine_${user.id}`,
        supabase.from("time_change_requests").select("*").eq("requested_by", user.id).order("created_at", { ascending: false }).limit(20)),
      cachedQuery<Notification[]>(`inbox_notifs_${user.id}`,
        supabase.from("notifications").select("*").eq("user_id", user.id).order("created_at", { ascending: false }).limit(40)),
    ]);
    const decideList = pending ?? [];
    const myList = myReqs ?? [];
    setToDecide(decideList);
    setMine(myList);
    setNotifications(notifs ?? []);
    setReasons(Object.fromEntries(myList.map(r => [r.id, r.reason ?? ""])));

    const clientIds = [...new Set([...decideList, ...myList].map(r => r.client_id))];
    const userIds = [...new Set(decideList.map(r => r.requested_by).filter(Boolean))] as string[];
    const map: Record<string, string> = {};
    if (clientIds.length) {
      const { data } = await supabase.from("clients").select("id, full_name").in("id", clientIds);
      (data ?? []).forEach((c: any) => { map[c.id] = c.full_name; });
    }
    if (userIds.length) {
      const { data } = await supabase.from("profiles").select("id, full_name").in("id", userIds);
      (data ?? []).forEach((p: any) => { map[p.id] = p.full_name; });
    }
    setNames(map);
    setLoading(false);
  }, [canApprove]);

  useEffect(() => { load(); }, [load]);

  async function refresh() { setRefreshing(true); await load(); setRefreshing(false); }

  async function decide(r: TimeRequest, approve: boolean) {
    setBusy(r.id);
    const { error } = await supabase.rpc("decide_time_change_request", {
      p_request: r.id, p_approve: approve, p_note: notes[r.id]?.trim() || null,
    });
    if (error) Alert.alert("Error", error.message);
    await load();
    setBusy(null);
  }

  async function saveReason(r: TimeRequest) {
    setBusy(r.id);
    const { error } = await supabase.from("time_change_requests").update({ reason: reasons[r.id]?.trim() || null }).eq("id", r.id);
    if (error) Alert.alert("Error", error.message);
    else Alert.alert("Saved", "Your reason was added to the request.");
    setBusy(null);
  }

  async function actOnMastery(n: Notification, action: "approve-advancement" | "reject-advancement" | "manual-advance") {
    const targetId = n.metadata?.target_id;
    if (!targetId) return;
    setBusy(n.id);
    const { data } = await supabase.auth.getSession();
    const res = await fetch(`${API_URL}/api/targets/${targetId}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${data.session?.access_token ?? ""}` },
      body: JSON.stringify({}),
    }).catch(() => null);
    if (!res || !res.ok) Alert.alert("Error", "That action didn't go through. Check your connection and try again.");
    else await markRead(n.id);
    setBusy(null);
  }

  async function markRead(id: string) {
    await supabase.from("notifications").update({ read: true }).eq("id", id);
    setNotifications(prev => prev.map(n => (n.id === id ? { ...n, read: true } : n)));
  }

  async function markAllRead() {
    await supabase.from("notifications").update({ read: true }).eq("user_id", userId).eq("read", false);
    setNotifications(prev => prev.map(n => ({ ...n, read: true })));
  }

  if (loading) return <View style={styles.center}><ActivityIndicator color="#2563eb" /></View>;

  const masteryActions = notifications.filter(n => !n.read && n.metadata?.kind === "mastery_advancement" && n.metadata?.actionable);
  const otherNotifs = notifications.filter(n => !(n.metadata?.kind === "mastery_advancement" && n.metadata?.actionable && !n.read)
    && n.metadata?.kind !== "time_change_request");
  const fmtMin = (m: number) => `${Math.floor(m / 60)}h ${m % 60}m`;

  return (
    <View style={styles.container}>
      <AppHeader title="Inbox" />
      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 40 }}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} />}>

        {canApprove && (
          <>
            <Text style={styles.section}>Time change requests ({toDecide.length})</Text>
            {toDecide.length === 0 && <Text style={styles.empty}>Nothing waiting for approval.</Text>}
            {toDecide.map(r => (
              <View key={r.id} style={styles.card}>
                <Text style={styles.cardTitle}>{names[r.client_id] ?? "Client"} · {new Date(r.session_date + "T00:00:00").toLocaleDateString()}</Text>
                <Text style={styles.cardSub}>{fmtMin(r.requested_minutes)} · from {r.requested_by ? names[r.requested_by] ?? "staff" : "staff"}</Text>
                {(r.over_details ?? []).map(o => (
                  <Text key={o.period} style={styles.over}>Over the {PERIOD[o.period] ?? o.period} limit by {o.over_by_hours} h ({o.used_hours}/{o.limit_hours} h used)</Text>
                ))}
                {r.reason ? <Text style={styles.reason}>Reason: {r.reason}</Text> : <Text style={styles.noReason}>No reason given yet.</Text>}
                <TextInput style={styles.input} placeholder="Note to staff (optional)" placeholderTextColor="#9ca3af"
                  value={notes[r.id] ?? ""} onChangeText={t => setNotes({ ...notes, [r.id]: t })} />
                <View style={styles.btnRow}>
                  <TouchableOpacity style={[styles.btn, styles.approve]} disabled={busy === r.id} onPress={() => decide(r, true)}>
                    <Text style={styles.btnTextLight}>{busy === r.id ? "Working…" : "✓ Approve time"}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity style={[styles.btn, styles.deny]} disabled={busy === r.id} onPress={() => decide(r, false)}>
                    <Text style={styles.denyText}>Deny</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}

            {masteryActions.length > 0 && (
              <>
                <Text style={styles.section}>Mastery advancements ({masteryActions.length})</Text>
                {masteryActions.map(n => (
                  <View key={n.id} style={styles.card}>
                    <Text style={styles.cardBody}>{n.message}</Text>
                    <View style={styles.btnRow}>
                      {n.metadata?.advancement_mode === "manual" ? (
                        <TouchableOpacity style={[styles.btn, styles.primary]} disabled={busy === n.id} onPress={() => actOnMastery(n, "manual-advance")}>
                          <Text style={styles.btnTextLight}>Advance now</Text>
                        </TouchableOpacity>
                      ) : (
                        <>
                          <TouchableOpacity style={[styles.btn, styles.approve]} disabled={busy === n.id} onPress={() => actOnMastery(n, "approve-advancement")}>
                            <Text style={styles.btnTextLight}>✓ Approve</Text>
                          </TouchableOpacity>
                          <TouchableOpacity style={[styles.btn, styles.deny]} disabled={busy === n.id} onPress={() => actOnMastery(n, "reject-advancement")}>
                            <Text style={styles.denyText}>Dismiss</Text>
                          </TouchableOpacity>
                        </>
                      )}
                    </View>
                  </View>
                ))}
              </>
            )}
          </>
        )}

        {mine.length > 0 && (
          <>
            <Text style={styles.section}>My time change requests</Text>
            {mine.map(r => (
              <View key={r.id} style={styles.card}>
                <View style={styles.titleRow}>
                  <Text style={styles.cardTitle}>{names[r.client_id] ?? "Client"} · {new Date(r.session_date + "T00:00:00").toLocaleDateString()}</Text>
                  <Text style={[styles.badge, r.status === "pending" ? styles.badgeWait : r.status === "approved" ? styles.badgeOk : styles.badgeNo]}>
                    {r.status === "pending" ? "Waiting" : r.status === "approved" ? "Approved" : "Denied"}
                  </Text>
                </View>
                <Text style={styles.cardSub}>{fmtMin(r.requested_minutes)}</Text>
                {r.status === "pending" ? (
                  <>
                    <TextInput style={styles.input} placeholder="Why was extra time needed?" placeholderTextColor="#9ca3af"
                      value={reasons[r.id] ?? ""} onChangeText={t => setReasons({ ...reasons, [r.id]: t })} multiline />
                    <TouchableOpacity style={[styles.btn, styles.primary, { alignSelf: "flex-start" }]} disabled={busy === r.id} onPress={() => saveReason(r)}>
                      <Text style={styles.btnTextLight}>Save reason</Text>
                    </TouchableOpacity>
                  </>
                ) : r.decision_note ? <Text style={styles.reason}>Note: {r.decision_note}</Text> : null}
              </View>
            ))}
          </>
        )}

        <View style={styles.titleRow}>
          <Text style={styles.section}>Notifications</Text>
          {otherNotifs.some(n => !n.read) && (
            <TouchableOpacity onPress={markAllRead}><Text style={styles.link}>Mark all read</Text></TouchableOpacity>
          )}
        </View>
        {otherNotifs.length === 0 && <Text style={styles.empty}>No notifications.</Text>}
        {otherNotifs.map(n => (
          <TouchableOpacity key={n.id} style={[styles.card, !n.read && styles.unread]} onPress={() => !n.read && markRead(n.id)}>
            <Text style={styles.cardBody}>{n.message}</Text>
            <Text style={styles.time}>{new Date(n.created_at).toLocaleString()}</Text>
          </TouchableOpacity>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f9fafb" },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  section: { fontSize: 14, fontWeight: "800", color: "#111827", marginTop: 12, marginBottom: 8 },
  empty: { fontSize: 13, color: "#9ca3af", marginBottom: 8 },
  card: { backgroundColor: "#fff", borderRadius: 12, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: "#f3f4f6" },
  unread: { borderColor: "#bfdbfe", backgroundColor: "#eff6ff" },
  titleRow: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  cardTitle: { fontSize: 14, fontWeight: "700", color: "#111827", flexShrink: 1 },
  cardSub: { fontSize: 12, color: "#6b7280", marginTop: 2 },
  cardBody: { fontSize: 13, color: "#374151" },
  over: { fontSize: 12, color: "#dc2626", marginTop: 4 },
  reason: { fontSize: 13, color: "#374151", marginTop: 6 },
  noReason: { fontSize: 12, color: "#9ca3af", marginTop: 6, fontStyle: "italic" },
  input: { borderWidth: 1, borderColor: "#e5e7eb", borderRadius: 8, paddingHorizontal: 10, paddingVertical: 8, fontSize: 13, marginTop: 8, color: "#111827" },
  btnRow: { flexDirection: "row", gap: 8, marginTop: 10 },
  btn: { paddingHorizontal: 14, paddingVertical: 9, borderRadius: 8, marginTop: 8 },
  approve: { backgroundColor: "#16a34a" },
  primary: { backgroundColor: "#2563eb" },
  deny: { backgroundColor: "#fff", borderWidth: 1, borderColor: "#fecaca" },
  btnTextLight: { color: "#fff", fontWeight: "700", fontSize: 13 },
  denyText: { color: "#dc2626", fontWeight: "700", fontSize: 13 },
  badge: { fontSize: 11, fontWeight: "700", paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10, overflow: "hidden" },
  badgeWait: { backgroundColor: "#ffedd5", color: "#c2410c" },
  badgeOk: { backgroundColor: "#dcfce7", color: "#15803d" },
  badgeNo: { backgroundColor: "#fee2e2", color: "#b91c1c" },
  link: { color: "#2563eb", fontWeight: "600", fontSize: 13 },
  time: { fontSize: 11, color: "#9ca3af", marginTop: 4 },
});
