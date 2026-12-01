import { useEffect, useRef, useState } from "react";
import {
  View, Text, StyleSheet, ScrollView, TouchableOpacity, ActivityIndicator,
  TextInput, KeyboardAvoidingView, Platform,
} from "react-native";
import { supabase } from "../../lib/supabase";
import { cachedQuery, getCurrentUser } from "../../lib/offline";
import { useRole } from "../../lib/RoleContext";
import AppHeader from "../../components/AppHeader";

type Child = { id: string; full_name: string; company_id: string | null };
type Session = { id: string; date: string | null; status: string; behaviors_observed: string | null; programs_targeted: string | null; notes: string | null; created_at: string };
type HomeProgram = { id: string; title: string; description: string; frequency: string | null; created_at: string };
type Group = { id: string; name: string | null };
type GroupMessage = { id: string; message: string; sender_name: string | null; user_id: string; created_at: string };
type Tab = "sessions" | "programs" | "progress" | "messages";

export default function ParentScreen() {
  const { isParent } = useRole();
  const [userId, setUserId] = useState("");
  const [userName, setUserName] = useState("");
  const [children, setChildren] = useState<Child[]>([]);
  const [child, setChild] = useState<Child | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [homePrograms, setHomePrograms] = useState<HomeProgram[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [group, setGroup] = useState<Group | null>(null);
  const [messages, setMessages] = useState<GroupMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [loading, setLoading] = useState(true);
  const [activeTab, setActiveTab] = useState<Tab>("sessions");
  const scrollRef = useRef<ScrollView>(null);

  const attendanceTotal = sessions.length;
  const attendanceCompleted = sessions.filter(s => s.status === "completed").length;
  const attendanceRate = attendanceTotal ? Math.round((attendanceCompleted / attendanceTotal) * 100) : 0;
  const tabs: Tab[] = isParent ? ["sessions", "programs", "progress", "messages"] : ["sessions", "programs", "progress"];

  useEffect(() => { init(); }, [isParent]); // eslint-disable-line react-hooks/exhaustive-deps

  async function init() {
    const user = await getCurrentUser();
    if (!user) { setLoading(false); return; }
    setUserId(user.id);

    const { data: profile } = await cachedQuery<any>(`profile_${user.id}`,
      supabase.from("profiles").select("full_name, role").eq("id", user.id).maybeSingle());
    setUserName(profile?.full_name ?? "");

    // Parents see only their own children. Staff see their clinic's clients (to preview the parent view).
    let list: Child[] = [];
    if (isParent) {
      const { data } = await cachedQuery<Child[]>(`parent_children_${user.id}`,
        supabase.from("clients").select("id, full_name, company_id").eq("parent_user_id", user.id).order("full_name"));
      list = data ?? [];
    } else {
      const { data: cu } = await cachedQuery<any>(`company_${user.id}`,
        supabase.from("company_users").select("company_id, role").eq("user_id", user.id).eq("status", "active").limit(1).maybeSingle());
      if (cu?.company_id) {
        const { data } = await cachedQuery<Child[]>(`parent_preview_clients_${cu.company_id}`,
          supabase.from("clients").select("id, full_name, company_id").eq("company_id", cu.company_id).order("full_name"));
        list = data ?? [];
      }
    }
    setChildren(list);

    const { data: programData } = await cachedQuery<HomeProgram[]>(`home_programs_${user.id}`,
      supabase.from("home_programs").select("*").eq("parent_user_id", user.id).order("created_at", { ascending: false }));
    setHomePrograms(programData ?? []);

    if (list.length > 0) await selectChild(list[0], user.id);
    setLoading(false);
  }

  async function selectChild(c: Child, uid = userId) {
    setChild(c);
    setGroup(null);
    setMessages([]);
    const { data } = await cachedQuery<Session[]>(`parent_sessions_${c.id}`,
      supabase.from("sessions")
        .select("id, date, status, behaviors_observed, programs_targeted, notes, created_at")
        .eq("client_id", c.id)
        .order("created_at", { ascending: false })
        .limit(20));
    setSessions(data ?? []);
    if (isParent && c.company_id) await loadGroups(c, uid);
  }

  // Group chats in the child's clinic that this parent belongs to (same as the parent website).
  async function loadGroups(c: Child, uid: string) {
    const { data: groupRows } = await cachedQuery<any[]>(`parent_groups_${c.company_id}`,
      supabase.from("group_chats").select("id, name").eq("company_id", c.company_id).order("created_at", { ascending: false }));
    const ids = (groupRows ?? []).map((g: any) => g.id);
    if (ids.length === 0) { setGroups([]); return; }
    const { data: memberRows } = await cachedQuery<any[]>(`parent_group_members_${uid}`,
      supabase.from("group_chat_members").select("group_chat_id").eq("user_id", uid).in("group_chat_id", ids));
    const mine = new Set((memberRows ?? []).map((m: any) => m.group_chat_id));
    setGroups((groupRows ?? []).filter((g: any) => mine.has(g.id)));
  }

  async function openGroup(g: Group) {
    setGroup(g);
    const { data } = await cachedQuery<GroupMessage[]>(`parent_group_msgs_${g.id}`,
      supabase.from("group_chat_messages")
        .select("id, message, sender_name, user_id, created_at")
        .eq("group_chat_id", g.id)
        .order("created_at", { ascending: true })
        .limit(100));
    setMessages(data ?? []);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: false }), 100);
  }

  async function send() {
    const text = draft.trim();
    if (!text || !group) return;
    setSending(true);
    const temp: GroupMessage = { id: `temp_${Date.now()}`, message: text, sender_name: userName, user_id: userId, created_at: new Date().toISOString() };
    setMessages(prev => [...prev, temp]);
    setDraft("");
    const { error } = await supabase.from("group_chat_messages").insert({
      group_chat_id: group.id, user_id: userId, message: text, sender_name: userName, sender_role: "parent",
    });
    if (error) setMessages(prev => prev.filter(m => m.id !== temp.id));
    setSending(false);
    setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 100);
  }

  if (loading) return <View style={styles.center}><ActivityIndicator color="#2563eb" /></View>;

  return (
    <KeyboardAvoidingView style={styles.container} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <AppHeader title={isParent ? (child ? child.full_name : "My Child") : "Parent Portal (preview)"} />

      {children.length > 1 && (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.childBar} contentContainerStyle={{ paddingHorizontal: 12, gap: 8 }}>
          {children.map(c => (
            <TouchableOpacity key={c.id} onPress={() => selectChild(c)}
              style={[styles.childPill, child?.id === c.id && styles.childPillActive]}>
              <Text style={[styles.childPillText, child?.id === c.id && styles.childPillTextActive]}>{c.full_name}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      )}

      {children.length === 0 ? (
        <View style={styles.empty}>
          <Text style={styles.emptyEmoji}>👨‍👩‍👧</Text>
          <Text style={styles.emptyText}>{isParent ? "No child is linked to your account yet." : "No clients yet."}</Text>
          {isParent && <Text style={styles.emptySubText}>Ask your clinic to link your child to this email address.</Text>}
        </View>
      ) : (
        <>
          <View style={styles.statsRow}>
            <View style={styles.stat}><Text style={styles.statNum}>{attendanceTotal}</Text><Text style={styles.statLabel}>Sessions</Text></View>
            <View style={styles.stat}><Text style={[styles.statNum, { color: "#16a34a" }]}>{attendanceRate}%</Text><Text style={styles.statLabel}>Attendance</Text></View>
            <View style={styles.stat}><Text style={[styles.statNum, { color: "#7c3aed" }]}>{homePrograms.length}</Text><Text style={styles.statLabel}>Home Programs</Text></View>
          </View>
          <View style={styles.tabs}>
            {tabs.map(tab => (
              <TouchableOpacity key={tab} style={[styles.tab, activeTab === tab && styles.tabActive]} onPress={() => setActiveTab(tab)}>
                <Text style={[styles.tabText, activeTab === tab && styles.tabTextActive]}>
                  {tab === "sessions" ? "Sessions" : tab === "programs" ? "Home" : tab === "progress" ? "Progress" : "Messages"}
                </Text>
              </TouchableOpacity>
            ))}
          </View>

          <ScrollView ref={scrollRef} style={{ flex: 1 }} contentContainerStyle={{ padding: 16, paddingBottom: 40 }}>
            {activeTab === "sessions" && (
              sessions.length === 0 ? (
                <View style={styles.empty}><Text style={styles.emptyEmoji}>📋</Text><Text style={styles.emptyText}>No sessions recorded yet.</Text></View>
              ) : sessions.map(s => (
                <View key={s.id} style={styles.card}>
                  <View style={styles.cardHeader}>
                    <Text style={styles.cardDate}>{new Date(s.date ?? s.created_at).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}</Text>
                    <View style={[styles.badge, s.status === "completed" ? styles.badgeGreen : styles.badgeYellow]}><Text style={styles.badgeText}>{s.status}</Text></View>
                  </View>
                  {s.behaviors_observed && <Text style={styles.cardDetail}><Text style={styles.cardDetailLabel}>Behaviors: </Text>{s.behaviors_observed}</Text>}
                  {s.programs_targeted && <Text style={styles.cardDetail}><Text style={styles.cardDetailLabel}>Programs: </Text>{s.programs_targeted}</Text>}
                  {s.notes && <Text style={styles.cardNote}>{s.notes}</Text>}
                </View>
              ))
            )}

            {activeTab === "programs" && (
              homePrograms.length === 0 ? (
                <View style={styles.empty}><Text style={styles.emptyEmoji}>🏠</Text><Text style={styles.emptyText}>No home programs yet.</Text><Text style={styles.emptySubText}>Your BCBA will add home practice programs here.</Text></View>
              ) : homePrograms.map(p => (
                <View key={p.id} style={styles.card}>
                  <Text style={styles.programTitle}>{p.title}</Text>
                  {p.frequency && <Text style={styles.programFreq}>📅 {p.frequency}</Text>}
                  <Text style={styles.programDesc}>{p.description}</Text>
                </View>
              ))
            )}

            {activeTab === "progress" && (
              <View>
                <View style={styles.progressCard}>
                  <Text style={styles.progressLabel}>Attendance Rate</Text>
                  <Text style={styles.progressPct}>{attendanceRate}%</Text>
                  <View style={styles.progressBar}><View style={[styles.progressFill, { width: `${attendanceRate}%` as any }]} /></View>
                  <Text style={styles.progressSub}>{attendanceCompleted} of {attendanceTotal} sessions completed</Text>
                </View>
                <View style={styles.progressCard}>
                  <Text style={styles.progressLabel}>Recent Programs</Text>
                  {[...new Set(sessions.flatMap(s => (s.programs_targeted ?? "").split(", ").filter(Boolean)))].slice(0, 6).map(p => (
                    <View key={p} style={styles.programPill}><Text style={styles.programPillText}>{p}</Text></View>
                  ))}
                </View>
              </View>
            )}

            {activeTab === "messages" && (
              !group ? (
                groups.length === 0 ? (
                  <View style={styles.empty}><Text style={styles.emptyEmoji}>💬</Text><Text style={styles.emptyText}>No conversations yet.</Text><Text style={styles.emptySubText}>Your child's team will start a chat with you here.</Text></View>
                ) : groups.map(g => (
                  <TouchableOpacity key={g.id} style={styles.card} onPress={() => openGroup(g)}>
                    <Text style={styles.programTitle}>{g.name ?? "Care team"}</Text>
                    <Text style={styles.cardDetail}>Tap to open</Text>
                  </TouchableOpacity>
                ))
              ) : (
                <View>
                  <TouchableOpacity onPress={() => setGroup(null)}><Text style={styles.back}>‹ All conversations</Text></TouchableOpacity>
                  {messages.map(m => (
                    <View key={m.id} style={[styles.bubble, m.user_id === userId ? styles.bubbleMine : styles.bubbleTheirs]}>
                      {m.user_id !== userId && <Text style={styles.bubbleName}>{m.sender_name ?? "Team"}</Text>}
                      <Text style={m.user_id === userId ? styles.bubbleTextMine : styles.bubbleText}>{m.message}</Text>
                    </View>
                  ))}
                </View>
              )
            )}
          </ScrollView>

          {activeTab === "messages" && group && (
            <View style={styles.composer}>
              <TextInput style={styles.input} value={draft} onChangeText={setDraft} placeholder="Message your child's team" placeholderTextColor="#9ca3af" multiline />
              <TouchableOpacity style={styles.sendBtn} onPress={send} disabled={sending || !draft.trim()}>
                <Text style={styles.sendText}>Send</Text>
              </TouchableOpacity>
            </View>
          )}
        </>
      )}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#f9fafb" },
  center: { flex: 1, justifyContent: "center", alignItems: "center" },
  childBar: { backgroundColor: "#fff", paddingVertical: 10, maxHeight: 56, borderBottomWidth: 1, borderBottomColor: "#f3f4f6" },
  childPill: { paddingHorizontal: 14, paddingVertical: 7, borderRadius: 20, backgroundColor: "#f3f4f6" },
  childPillActive: { backgroundColor: "#2563eb" },
  childPillText: { fontSize: 13, color: "#374151", fontWeight: "600" },
  childPillTextActive: { color: "#fff" },
  statsRow: { flexDirection: "row", backgroundColor: "#fff", paddingVertical: 16, borderBottomWidth: 1, borderBottomColor: "#f3f4f6" },
  stat: { flex: 1, alignItems: "center" },
  statNum: { fontSize: 24, fontWeight: "900", color: "#2563eb" },
  statLabel: { fontSize: 11, color: "#9ca3af", marginTop: 2 },
  tabs: { flexDirection: "row", backgroundColor: "#fff", borderBottomWidth: 1, borderBottomColor: "#f3f4f6" },
  tab: { flex: 1, paddingVertical: 12, alignItems: "center", borderBottomWidth: 2, borderBottomColor: "transparent" },
  tabActive: { borderBottomColor: "#2563eb" },
  tabText: { fontSize: 13, color: "#9ca3af" },
  tabTextActive: { color: "#2563eb", fontWeight: "700" },
  card: { backgroundColor: "#fff", borderRadius: 12, padding: 14, marginBottom: 10, shadowColor: "#000", shadowOpacity: 0.03, shadowRadius: 6, elevation: 1 },
  cardHeader: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 8 },
  cardDate: { fontSize: 13, fontWeight: "600", color: "#111827", flex: 1 },
  badge: { paddingHorizontal: 8, paddingVertical: 3, borderRadius: 10 },
  badgeGreen: { backgroundColor: "#dcfce7" },
  badgeYellow: { backgroundColor: "#fef9c3" },
  badgeText: { fontSize: 11, fontWeight: "600", color: "#374151" },
  cardDetail: { fontSize: 13, color: "#6b7280", marginBottom: 4 },
  cardDetailLabel: { fontWeight: "600", color: "#374151" },
  cardNote: { fontSize: 12, color: "#9ca3af", fontStyle: "italic", marginTop: 4 },
  programTitle: { fontSize: 15, fontWeight: "700", color: "#111827", marginBottom: 4 },
  programFreq: { fontSize: 12, color: "#2563eb", marginBottom: 6 },
  programDesc: { fontSize: 13, color: "#6b7280", lineHeight: 20 },
  progressCard: { backgroundColor: "#fff", borderRadius: 12, padding: 16, marginBottom: 10 },
  progressLabel: { fontSize: 13, fontWeight: "700", color: "#374151", marginBottom: 8 },
  progressPct: { fontSize: 36, fontWeight: "900", color: "#16a34a", marginBottom: 8 },
  progressBar: { height: 10, backgroundColor: "#f3f4f6", borderRadius: 5, marginBottom: 6 },
  progressFill: { height: 10, backgroundColor: "#16a34a", borderRadius: 5 },
  progressSub: { fontSize: 12, color: "#9ca3af" },
  programPill: { backgroundColor: "#eff6ff", borderRadius: 20, paddingHorizontal: 12, paddingVertical: 6, marginBottom: 6, alignSelf: "flex-start" },
  programPillText: { fontSize: 12, color: "#2563eb", fontWeight: "500" },
  empty: { alignItems: "center", paddingVertical: 40, paddingHorizontal: 24 },
  emptyEmoji: { fontSize: 40, marginBottom: 10 },
  emptyText: { fontSize: 14, color: "#9ca3af", textAlign: "center" },
  emptySubText: { fontSize: 12, color: "#9ca3af", textAlign: "center", marginTop: 4 },
  back: { color: "#2563eb", fontWeight: "600", marginBottom: 12 },
  bubble: { maxWidth: "80%", borderRadius: 14, padding: 10, marginBottom: 8 },
  bubbleMine: { alignSelf: "flex-end", backgroundColor: "#2563eb" },
  bubbleTheirs: { alignSelf: "flex-start", backgroundColor: "#fff" },
  bubbleName: { fontSize: 11, fontWeight: "700", color: "#6b7280", marginBottom: 2 },
  bubbleText: { fontSize: 14, color: "#111827" },
  bubbleTextMine: { fontSize: 14, color: "#fff" },
  composer: { flexDirection: "row", alignItems: "flex-end", padding: 10, backgroundColor: "#fff", borderTopWidth: 1, borderTopColor: "#f3f4f6", gap: 8 },
  input: { flex: 1, minHeight: 40, maxHeight: 120, borderWidth: 1, borderColor: "#e5e7eb", borderRadius: 20, paddingHorizontal: 14, paddingVertical: 8, fontSize: 14, color: "#111827" },
  sendBtn: { backgroundColor: "#2563eb", borderRadius: 20, paddingHorizontal: 16, paddingVertical: 10 },
  sendText: { color: "#fff", fontWeight: "700" },
});
