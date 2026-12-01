"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { getMyCompanyId } from "@/lib/supabase/insertScoped";
import Section from "@/components/ui/Section";
import PageHeader from "@/components/layout/PageHeader";

type LogEntry = {
  id: string;
  source: "session" | "abc" | "legacy";
  client_id: string | null;
  client_name: string;
  behavior_name: string;
  antecedent: string | null;
  consequence: string | null;
  frequency: string | null;
  duration_seconds: number | null;
  intensity: string | null;
  notes: string | null;
  at: string;
};

const SOURCE_LABEL: Record<LogEntry["source"], string> = {
  session: "Session",
  abc: "ABC",
  legacy: "Older entry",
};

export default function BehaviorLogPage() {
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [filterClient, setFilterClient] = useState("");
  const [filterBehavior, setFilterBehavior] = useState("");

  useEffect(() => {
    async function load() {
      const companyId = await getMyCompanyId();
      if (!companyId) { setLoading(false); return; }

      // behavior_data = every behavior recorded in sessions, the data collection hub, and ABC.
      // behaviors = older entries made before everything was merged into behavior_data.
      const [{ data: events }, { data: legacy }, { data: clientRows }, { data: behaviorRows }] = await Promise.all([
        supabase.from("behavior_data")
          .select("id, client_id, behavior_name, antecedent, consequence, frequency, duration_seconds, severity_label, notes, recording_method, recorded_at, created_at, behavior_id")
          .eq("company_id", companyId)
          .order("recorded_at", { ascending: false })
          .limit(500),
        supabase.from("behaviors")
          .select("id, client_id, behavior_name, antecedent, consequence, frequency, intensity, notes, created_at")
          .order("created_at", { ascending: false })
          .limit(200),
        supabase.from("clients").select("id, full_name").eq("company_id", companyId),
        supabase.from("custom_behaviors").select("id, name").eq("company_id", companyId),
      ]);
      // Names looked up separately so the log works even without database foreign keys.
      const clientName = new Map<string, string>((clientRows ?? []).map((c: any) => [c.id, c.full_name]));
      const behaviorName = new Map<string, string>((behaviorRows ?? []).map((b: any) => [b.id, b.name]));

      const merged: LogEntry[] = [
        ...(events ?? []).map((e: any): LogEntry => ({
          id: e.id,
          source: e.recording_method === "abc" ? "abc" : "session",
          client_id: e.client_id,
          client_name: clientName.get(e.client_id) ?? "Unknown client",
          behavior_name: e.behavior_name ?? behaviorName.get(e.behavior_id) ?? "Behavior",
          antecedent: e.antecedent,
          consequence: e.consequence,
          frequency: e.frequency != null ? String(e.frequency) : null,
          duration_seconds: e.duration_seconds,
          intensity: e.severity_label,
          notes: e.notes,
          at: e.recorded_at ?? e.created_at,
        })),
        ...(legacy ?? []).map((b: any): LogEntry => ({
          id: b.id,
          source: "legacy",
          client_id: b.client_id,
          client_name: clientName.get(b.client_id) ?? "Unknown client",
          behavior_name: b.behavior_name ?? "Behavior",
          antecedent: b.antecedent,
          consequence: b.consequence,
          frequency: b.frequency,
          duration_seconds: null,
          intensity: b.intensity,
          notes: b.notes,
          at: b.created_at,
        })),
      ].sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());

      setEntries(merged);
      setLoading(false);
    }
    load();
  }, []);

  const clients = useMemo(() => {
    const m = new Map<string, string>();
    entries.forEach(e => { if (e.client_id) m.set(e.client_id, e.client_name); });
    return [...m.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [entries]);

  const behaviorNames = useMemo(
    () => [...new Set(entries.map(e => e.behavior_name))].sort(),
    [entries]
  );

  const filtered = entries.filter(e =>
    (!filterClient || e.client_id === filterClient) &&
    (!filterBehavior || e.behavior_name === filterBehavior)
  );

  const totalOccurrences = filtered.reduce((sum, e) => sum + (parseInt(e.frequency ?? "1") || 1), 0);

  return (
    <div className="space-y-6">
      <PageHeader title="Behavior Log">
        <p className="text-gray-500 text-sm">Every behavior recorded in sessions, the Data Collection Hub, and ABC data, in one place.</p>
      </PageHeader>

      <Section title={`Log — ${filtered.length} records · ${totalOccurrences} occurrences`}>
        <div className="flex flex-wrap gap-2 mb-4">
          <select value={filterClient} onChange={e => setFilterClient(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-300">
            <option value="">All clients</option>
            {clients.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
          <select value={filterBehavior} onChange={e => setFilterBehavior(e.target.value)}
            className="border rounded-lg px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-blue-300">
            <option value="">All behaviors</option>
            {behaviorNames.map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>

        {loading && <p className="text-gray-400 text-sm">Loading...</p>}
        {!loading && filtered.length === 0 && (
          <p className="text-gray-400 text-sm">No behaviors recorded yet.</p>
        )}
        <div className="space-y-3">
          {filtered.map((b) => (
            <div key={`${b.source}-${b.id}`} className="border border-gray-100 rounded-xl p-4 bg-white">
              <div className="flex justify-between items-start gap-2">
                <div>
                  <p className="font-semibold text-gray-800">{b.behavior_name}</p>
                  <p className="text-xs text-gray-500">{b.client_name}</p>
                </div>
                <div className="text-right">
                  <span className="text-[10px] px-2 py-0.5 rounded-full bg-gray-100 text-gray-600">{SOURCE_LABEL[b.source]}</span>
                  <p className="text-xs text-gray-400 mt-1">{new Date(b.at).toLocaleString()}</p>
                </div>
              </div>
              <div className="grid grid-cols-2 md:grid-cols-3 gap-3 mt-3 text-sm text-gray-600">
                {b.antecedent && <p><span className="font-medium">Antecedent:</span> {b.antecedent}</p>}
                {b.consequence && <p><span className="font-medium">Consequence:</span> {b.consequence}</p>}
                {b.frequency && <p><span className="font-medium">Count:</span> {b.frequency}</p>}
                {b.duration_seconds != null && b.duration_seconds > 0 && (
                  <p><span className="font-medium">Duration:</span> {Math.round(b.duration_seconds / 60)} min</p>
                )}
                {b.intensity && <p><span className="font-medium">Severity:</span> {b.intensity}</p>}
              </div>
              {b.notes && <p className="text-xs text-gray-500 mt-2 italic">{b.notes}</p>}
            </div>
          ))}
        </div>
      </Section>
    </div>
  );
}
