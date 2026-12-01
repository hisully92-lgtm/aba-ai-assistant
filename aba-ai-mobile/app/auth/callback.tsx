import { useEffect } from "react";
import { View, ActivityIndicator, Text } from "react-native";
import * as Linking from "expo-linking";
import { router } from "expo-router";
import { completeSignInFromUrl } from "../../lib/authLinks";

// Magic-link emails open this screen. The root layout routes the user once signed in.
export default function AuthCallback() {
  const url = Linking.useURL();
  useEffect(() => {
    completeSignInFromUrl(url).then(ok => {
      if (!ok) setTimeout(() => router.replace("/(auth)/login"), 4000);
    });
  }, [url]);
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: "#0f172a" }}>
      <ActivityIndicator color="#2563eb" size="large" />
      <Text style={{ color: "#cbd5e1", marginTop: 12 }}>Signing you in…</Text>
    </View>
  );
}
