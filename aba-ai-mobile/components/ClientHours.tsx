import { useEffect, useState } from "react";
import { View, Text, StyleSheet } from "react-native";
import { supabase } from "../lib/supabase";

type Row = { period: string; limit_hours: number | null; used_hours: number; remaining_hours: number | null };
const LABEL: Record<string, string> = { week: "Week", month: "Month", year: "Year" };

/** Remaining authorized hours for a client (week / month / year). Hidden when no limits are set. */
export default function ClientHours({ clientId, sessionMinutes }: { clientId: string; sessionMinutes?: number }) {
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    if (!clientId) return;
    supabase.rpc("client_hours_summary", { p_client: clientId }).then(({ data }: { data: Row[] | null }) => setRows(data ?? []));
  }, [clientId]);

  const limited = rows.filter(r => r.limit_hours != null);
  if (limited.length === 0) return null;
  const sessionHours = (sessionMinutes ?? 0) / 60;
  const willExceed = limited.some(r => (r.remaining_hours ?? 0) - sessionHours < 0);

  return (
    <View style={[styles.card, willExceed && styles.cardWarn]}>
      <Text style={styles.title}>Authorized hours left</Text>
      <View style={styles.row}>
        {limited.map(r => {
          const after = (r.remaining_hours ?? 0) - sessionHours;
          return (
            <View key={r.period} style={styles.cell}>
              <Text style={styles.label}>{LABEL[r.period]}</Text>
              <Text style={[styles.value, after < 0 ? styles.red : after <= (r.limit_hours ?? 0) * 0.1 ? styles.amber : styles.green]}>
                {r.remaining_hours} h
              </Text>
              <Text style={styles.sub}>of {r.limit_hours} h</Text>
            </View>
          );
        })}
      </View>
      {willExceed && (
        <Text style={styles.warn}>
          This visit goes over the authorized hours. When you submit, it will be sent to your BCBA/supervisor for approval before it counts.
        </Text>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: "#f8fafc", borderRadius: 12, padding: 12, marginVertical: 10, borderWidth: 1, borderColor: "#e5e7eb" },
  cardWarn: { borderColor: "#fca5a5", backgroundColor: "#fef2f2" },
  title: { fontSize: 12, fontWeight: "700", color: "#374151", marginBottom: 8 },
  row: { flexDirection: "row", gap: 8 },
  cell: { flex: 1, backgroundColor: "#fff", borderRadius: 8, padding: 8, alignItems: "center" },
  label: { fontSize: 11, color: "#6b7280" },
  value: { fontSize: 16, fontWeight: "800", marginTop: 2 },
  sub: { fontSize: 10, color: "#9ca3af" },
  green: { color: "#16a34a" }, amber: { color: "#d97706" }, red: { color: "#dc2626" },
  warn: { fontSize: 12, color: "#b91c1c", marginTop: 8 },
});
