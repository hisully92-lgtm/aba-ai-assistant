import { useEffect } from "react";
import { Stack, router } from "expo-router";
import { supabase } from "../lib/supabase";
import { TimerProvider } from "../lib/TimerContext";
import { EVVProvider } from "../lib/EVVContext";
import { prefetchForOffline, syncQueue } from "../lib/offline";
import { syncPendingVisits } from "../lib/offlineVisits";
import NetInfo from "@react-native-community/netinfo";
import { AppState } from "react-native";
import * as Linking from "expo-linking";
import * as Updates from "expo-updates";
import { RoleProvider, loadRole } from "../lib/RoleContext";
import { completeSignInFromUrl } from "../lib/authLinks";

// Parents land on their child's portal; staff land on Home.
async function goToStart() {
  const { isParent } = await loadRole();
  router.replace(isParent ? "/(tabs)/parent" : "/(tabs)/home");
}

let notificationTapListenerAdded = false;

async function setupNotifications() {
  try {
    const Notifications = await import("expo-notifications");

    // Tapping an approval alert opens the Inbox.
    if (!notificationTapListenerAdded) {
      notificationTapListenerAdded = true;
      Notifications.addNotificationResponseReceivedListener(response => {
        const screen = (response.notification.request.content.data as any)?.screen;
        if (screen === "inbox") router.push("/(tabs)/inbox");
      });
    }

    Notifications.setNotificationHandler({
      handleNotification: async () => ({
        shouldShowAlert: true,
        shouldPlaySound: true,
        shouldSetBadge: true,
        shouldShowBanner: true,
        shouldShowList: true,
      }),
    });

    const { status: existing } = await Notifications.getPermissionsAsync();
    let finalStatus = existing;
    if (existing !== "granted") {
      const { status } = await Notifications.requestPermissionsAsync();
      finalStatus = status;
    }
    if (finalStatus !== "granted") return;

    const token = (await Notifications.getExpoPushTokenAsync()).data;
    const { data: auth } = await supabase.auth.getUser();
    const user = auth?.user;
    if (!user || !token) return;

    const { data: companyUser } = await supabase
      .from("company_users").select("company_id")
      .eq("user_id", user.id).eq("status", "active").limit(1).maybeSingle();

    const { data: existing_pref } = await supabase
      .from("notification_preferences")
      .select("id").eq("user_id", user.id).limit(1).maybeSingle();

    if (existing_pref) {
      await supabase.from("notification_preferences")
        .update({ expo_push_token: token, push_enabled: true })
        .eq("id", existing_pref.id);
    } else {
      await supabase.from("notification_preferences").insert({
        user_id: user.id,
        company_id: companyUser?.company_id,
        expo_push_token: token,
        push_enabled: true,
      });
    }

    if (companyUser?.company_id) {
      await prefetchForOffline(companyUser.company_id, user.id);
    }
    await syncQueue();
  } catch (e) {
    console.log("Notification setup error:", e);
  }
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  // Upload anything saved offline: at start, when signal returns, and when the app is reopened.
  useEffect(() => {
    const syncAll = () => { syncPendingVisits().catch(() => {}); syncQueue().catch(() => {}); };
    syncAll();
    let wasOffline = false;
    const netSub = NetInfo.addEventListener(state => {
      const online = !!state.isConnected && state.isInternetReachable !== false;
      if (online && wasOffline) syncAll();
      wasOffline = !online;
    });
    const appSub = AppState.addEventListener("change", st => { if (st === "active") syncAll(); });
    // Safety net: keep retrying every 30 seconds (does nothing when there's nothing to upload).
    const timer = setInterval(syncAll, 30000);
    return () => { netSub(); appSub.remove(); clearInterval(timer); };
  }, []);

  // Apply a published update right when the app opens (instead of on the next restart).
  useEffect(() => {
    if (__DEV__ || !Updates.isEnabled) return;
    (async () => {
      try {
        const check = await Updates.checkForUpdateAsync();
        if (check.isAvailable) {
          await Updates.fetchUpdateAsync();
          await Updates.reloadAsync();
        }
      } catch (e) { console.log("Update check skipped:", e); }
    })();
  }, []);

  useEffect(() => {
    // Magic-link emails open the app with the sign-in tokens in the link.
    Linking.getInitialURL().then(url => { completeSignInFromUrl(url); });
    const linkSub = Linking.addEventListener("url", ({ url }) => { completeSignInFromUrl(url); });

    supabase.auth.getSession().then(({ data: { session } }) => {
      if (session) {
        goToStart();
        setupNotifications();
      } else {
        router.replace("/(auth)/login");
      }
    });
    const { data: authSub } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === "TOKEN_REFRESHED") return;
      if (session) {
        goToStart();
        setupNotifications();
      } else {
        router.replace("/(auth)/login");
      }
    });
    return () => { linkSub.remove(); authSub.subscription.unsubscribe(); };
  }, []);
  return (
    <RoleProvider>
    <EVVProvider>
      <TimerProvider>
        <Stack screenOptions={{ headerShown: false }} />
      </TimerProvider>
    </EVVProvider>
    </RoleProvider>
  );
}
