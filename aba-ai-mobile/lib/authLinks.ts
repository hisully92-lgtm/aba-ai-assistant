import * as Linking from "expo-linking";
import { supabase } from "./supabase";

/** Where magic-link emails send people: abaai://auth/callback in store builds. */
export function magicLinkRedirectUrl() {
  return Linking.createURL("auth/callback");
}

/**
 * Finish a magic-link sign-in from the link the email opened.
 * Handles both token styles Supabase can send (#access_token=... or ?code=...).
 * Returns true if a session was created.
 */
export async function completeSignInFromUrl(url: string | null): Promise<boolean> {
  if (!url || !url.includes("auth/callback")) return false;
  try {
    const hashIndex = url.indexOf("#");
    const fragment = hashIndex >= 0 ? url.slice(hashIndex + 1) : "";
    const query = url.includes("?") ? url.slice(url.indexOf("?") + 1).split("#")[0] : "";
    const params = new URLSearchParams(fragment || query);

    const access_token = params.get("access_token");
    const refresh_token = params.get("refresh_token");
    if (access_token && refresh_token) {
      const { error } = await supabase.auth.setSession({ access_token, refresh_token });
      return !error;
    }

    const code = new URLSearchParams(query).get("code");
    if (code) {
      const { error } = await supabase.auth.exchangeCodeForSession(code);
      return !error;
    }
  } catch (e) {
    console.log("Magic link sign-in failed:", e);
  }
  return false;
}
