import React, { createContext, useContext, useEffect, useState } from "react";
import { supabase } from "./supabase";
import { cachedQuery, getCurrentUser } from "./offline";

type RoleState = {
  loading: boolean;
  /** Parents/guardians (profiles.role = "parent"). They get the parent-only app. */
  isParent: boolean;
  /** Clinic role from company_users: admin, supervisor, clinician, rbt, ... */
  companyRole: string | null;
  /** Can approve time change requests and mastery advancements. */
  canApprove: boolean;
  refresh: () => Promise<void>;
};

const APPROVER_ROLES = ["admin", "director", "clinical_director", "supervisor", "clinician", "bcba"];

const RoleContext = createContext<RoleState>({
  loading: true, isParent: false, companyRole: null, canApprove: false, refresh: async () => {},
});

export async function loadRole(): Promise<{ isParent: boolean; companyRole: string | null }> {
  const user = await getCurrentUser();
  if (!user) return { isParent: false, companyRole: null };
  const [{ data: profile }, { data: cu }] = await Promise.all([
    cachedQuery<any>(`profile_${user.id}`, supabase.from("profiles").select("full_name, role").eq("id", user.id).maybeSingle()),
    cachedQuery<any>(`company_${user.id}`, supabase.from("company_users").select("company_id, role").eq("user_id", user.id).eq("status", "active").limit(1).maybeSingle()),
  ]);
  return { isParent: profile?.role === "parent" && !cu, companyRole: cu?.role ?? null };
}

export function RoleProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = useState({ loading: true, isParent: false, companyRole: null as string | null });

  async function refresh() {
    const r = await loadRole();
    setState({ loading: false, ...r });
  }

  useEffect(() => {
    refresh();
    const { data: sub } = supabase.auth.onAuthStateChange(() => { refresh(); });
    return () => sub.subscription.unsubscribe();
  }, []);

  return (
    <RoleContext.Provider value={{
      ...state,
      canApprove: !!state.companyRole && APPROVER_ROLES.includes(state.companyRole),
      refresh,
    }}>
      {children}
    </RoleContext.Provider>
  );
}

export const useRole = () => useContext(RoleContext);
