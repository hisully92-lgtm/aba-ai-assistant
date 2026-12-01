import { supabase } from "@/lib/supabase/client";

let cachedCompanyId: string | null = null;

export async function getMyCompanyId(): Promise<string | null> {
  if (cachedCompanyId) return cachedCompanyId;
  const { data: auth } = await supabase.auth.getUser();
  if (!auth?.user) return null;
  const { data } = await supabase
    .from("company_users")
    .select("company_id")
    .eq("user_id", auth.user.id)
    .eq("status", "active")
    .limit(1)
    .maybeSingle();
  cachedCompanyId = data?.company_id ?? null;
  return cachedCompanyId;
}

/**
 * Insert rows with the caller's company_id attached, so company-scoped RLS
 * policies accept them. If the table has no company_id column, retries
 * without it. Always returns Supabase's { data, error } so callers can show errors.
 */
export async function insertScoped(table: string, rows: Record<string, any> | Record<string, any>[]) {
  const list = Array.isArray(rows) ? rows : [rows];
  const companyId = await getMyCompanyId();
  const withCompany = list.map((r) => ({ company_id: companyId, ...r }));
  let res = await supabase.from(table).insert(withCompany).select();
  const msg = res.error?.message ?? "";
  if (res.error && (res.error.code === "PGRST204" || res.error.code === "42703") && msg.includes("company_id")) {
    res = await supabase.from(table).insert(list).select();
  }
  return res;
}

/** Same as insertScoped, for a single row; returns { data: row | null, error } like .select().single(). */
export async function insertScopedOne(table: string, row: Record<string, any> | Record<string, any>[]) {
  const res = await insertScoped(table, row);
  return { data: (res.data?.[0] ?? null) as any, error: res.error };
}
