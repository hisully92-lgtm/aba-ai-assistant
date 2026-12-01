"use client";

import { useEffect, useMemo, useState } from "react";
import { supabase } from "@/lib/supabase/client";
import { insertScoped } from "@/lib/supabase/insertScoped";
import StandardCelerationChart from "@/components/analytics/StandardCelerationChart";

type Entry = {
  id: string;
  label: string;
  entry_date: string;
  correct_count: number;
  error_count: number;
  counting_minutes: number;
  notes: string | null;
};

const today = () => new Date().toISOString().split("T")[0];
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Enter raw counts + counting time for a client; plots count-per-minute on the
 * Standard Celeration Chart. Day 1 is the Sunday of the week of the first entry,
 * so the chart's calendar days line up with real dates.
 */
export default function CelerationRawData({ clientId, clientName }: { clientId: string; clientName?: string }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [label, setLabel] = useState("General");
  const [form, setForm] = useState({ entry_date: today(), correct_count: "", error_count: "", counting_minutes: "1", notes: "" });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    const { data, error: err } = await supabase
      .from("celeration_entries")
      .select("id, label, entry_date, correct_count, error_count, counting_minutes, notes")
      .eq("client_id", clientId)
      .order("entry_date", { ascending: true });
    if (err) setError(err.message);
    setEntries((data ?? []) as Entry[]);
  }

  useEffect(() => { if (clientId) void load(); }, [clientId]); // eslint-disable-line react-hooks/exhaustive-deps

  const labels = useMemo(() => {
    const set = new Set(entries.map(e => e.label));
    set.add(label);
    return [...set].sort();
  }, [entries, label]);

  const shown = entries.filter(e => e.label === label);

  // Combine same-day entries, convert to count per minute, map dates to chart days.
  const dataPoints = useMemo(() => {
    if (shown.length === 0) return [];
    const first = new Date(shown[0].entry_date + "T00:00:00");
    const start = new Date(first.getTime() - first.getDay() * DAY_MS); // Sunday
    const byDay = new Map<number, { c: number; e: number; m: number }>();
    for (const e of shown) {
      const day = Math.round((new Date(e.entry_date + "T00:00:00").getTime() - start.getTime()) / DAY_MS) + 1;
      if (day < 1 || day > 140) continue;
      const cur = byDay.get(day) ?? { c: 0, e: 0, m: 0 };
      byDay.set(day, { c: cur.c + Number(e.correct_count), e: cur.e + Number(e.error_count), m: cur.m + Number(e.counting_minutes) });
    }
    return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([day, v]) => ({
      day,
      correct: v.m > 0 ? v.c / v.m : undefined,
      error: v.m > 0 && v.e > 0 ? v.e / v.m : undefined,
    }));
  }, [shown]);

  async function save() {
    const minutes = parseFloat(form.counting_minutes);
    if (!form.entry_date || !(minutes > 0)) { setError("Enter a date and a counting time greater than 0."); return; }
    setSaving(true);
    setError(null);
    const { error: err } = await insertScoped("celeration_entries", {
      client_id: clientId,
      label: label.trim() || "General",
      entry_date: form.entry_date,
      correct_count: parseFloat(form.correct_count) || 0,
      error_count: parseFloat(form.error_count) || 0,
      counting_minutes: minutes,
      notes: form.notes.trim() || null,
    });
    if (err) setError(`Could not save: ${err.message}`);
    else {
      setForm(f => ({ ...f, correct_count: "", error_count: "", notes: "" }));
      await load();
    }
    setSaving(false);
  }

  async function remove(id: string) {
    await supabase.from("celeration_entries").delete().eq("id", id);
    setEntries(prev => prev.filter(e => e.id !== id));
  }

  const input = "border rounded-lg px-2 py-1.5 text-sm w-full focus:outline-none focus:ring-2 focus:ring-blue-300";

  return (
    <div className="space-y-4">
      <div className="border border-gray-100 rounded-xl p-4 bg-gray-50">
        <div className="flex flex-wrap items-end gap-3 mb-3">
          <div className="min-w-[180px]">
            <label className="text-xs font-medium text-gray-600 block mb-1">Pinpoint (what you counted)</label>
            <input list="celeration-labels" value={label} onChange={e => setLabel(e.target.value)} className={input} placeholder="e.g. Says letter sounds" />
            <datalist id="celeration-labels">{labels.map(l => <option key={l} value={l} />)}</datalist>
          </div>
          <p className="text-xs text-gray-500 pb-2">Rate is calculated for you: count ÷ counting time = count per minute.</p>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
          <div>
            <label className="text-xs text-gray-600 block mb-1">Date</label>
            <input type="date" value={form.entry_date} onChange={e => setForm({ ...form, entry_date: e.target.value })} className={input} />
          </div>
          <div>
            <label className="text-xs text-gray-600 block mb-1">Correct count</label>
            <input type="number" min={0} value={form.correct_count} onChange={e => setForm({ ...form, correct_count: e.target.value })} className={input} />
          </div>
          <div>
            <label className="text-xs text-gray-600 block mb-1">Error count</label>
            <input type="number" min={0} value={form.error_count} onChange={e => setForm({ ...form, error_count: e.target.value })} className={input} />
          </div>
          <div>
            <label className="text-xs text-gray-600 block mb-1">Counting time (min)</label>
            <input type="number" min={0.1} step="any" value={form.counting_minutes} onChange={e => setForm({ ...form, counting_minutes: e.target.value })} className={input} />
          </div>
          <div>
            <label className="text-xs text-gray-600 block mb-1">Notes</label>
            <input value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} className={input} />
          </div>
          <button onClick={save} disabled={saving}
            className="bg-blue-600 text-white rounded-lg px-3 py-2 text-sm font-medium hover:bg-blue-700 disabled:opacity-50">
            {saving ? "Saving..." : "+ Add data"}
          </button>
        </div>
        {error && <p className="text-xs text-red-600 mt-2">{error}</p>}
      </div>

      {dataPoints.length > 0 ? (
        <StandardCelerationChart
          dataPoints={dataPoints}
          showCeleration={true}
          performer={clientName}
          counted={label}
          initialTab="daily"
        />
      ) : (
        <p className="text-sm text-gray-400">No raw data for “{label}” yet. Add a timing above to start the chart.</p>
      )}

      {shown.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-gray-500 border-b">
                <th className="py-1 pr-2">Date</th><th className="pr-2">Correct</th><th className="pr-2">Errors</th>
                <th className="pr-2">Minutes</th><th className="pr-2">Correct/min</th><th className="pr-2">Errors/min</th><th className="pr-2">Notes</th><th />
              </tr>
            </thead>
            <tbody>
              {[...shown].reverse().map(e => (
                <tr key={e.id} className="border-b border-gray-50">
                  <td className="py-1 pr-2">{new Date(e.entry_date + "T00:00:00").toLocaleDateString()}</td>
                  <td className="pr-2">{e.correct_count}</td>
                  <td className="pr-2">{e.error_count}</td>
                  <td className="pr-2">{e.counting_minutes}</td>
                  <td className="pr-2 font-medium text-blue-700">{(Number(e.correct_count) / Number(e.counting_minutes)).toFixed(2)}</td>
                  <td className="pr-2 text-red-600">{(Number(e.error_count) / Number(e.counting_minutes)).toFixed(2)}</td>
                  <td className="pr-2 text-gray-500">{e.notes}</td>
                  <td><button onClick={() => remove(e.id)} className="text-gray-300 hover:text-red-500">✕</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
