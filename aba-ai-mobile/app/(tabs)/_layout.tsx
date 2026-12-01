import { Tabs } from "expo-router";
import { View, Text } from "react-native";
import { useRole } from "../../lib/RoleContext";

function TabIcon({ emoji, focused }: { emoji: string; focused: boolean }) {
  return (
    <View style={{ alignItems: "center", justifyContent: "center" }}>
      <Text style={{ fontSize: 24, opacity: focused ? 1 : 0.5 }}>{emoji}</Text>
    </View>
  );
}

export default function TabsLayout() {
  const { isParent } = useRole();
  // Parents only see their child's portal. Staff tabs are hidden (href: null) for them.
  const staffOnly = (opts: any) => (isParent ? { ...opts, href: null } : opts);
  return (
    <Tabs screenOptions={{
      headerShown: false,
      tabBarShowLabel: false,
      tabBarStyle: {
        backgroundColor: "#1a2234",
        borderTopWidth: 0,
        height: 70,
        paddingBottom: 8,
      },
    }}>
      <Tabs.Screen name="home" options={staffOnly({
        tabBarIcon: ({ focused }: { focused: boolean }) => <TabIcon emoji="🏠" focused={focused} />,
      })} />
      <Tabs.Screen name="calendar" options={staffOnly({
        tabBarIcon: ({ focused }: { focused: boolean }) => <TabIcon emoji="📅" focused={focused} />,
      })} />
      <Tabs.Screen name="session" options={staffOnly({
        tabBarIcon: ({ focused }: { focused: boolean }) => <TabIcon emoji="📋" focused={focused} />,
      })} />
      <Tabs.Screen name="notes" options={staffOnly({
        tabBarIcon: ({ focused }: { focused: boolean }) => <TabIcon emoji="📝" focused={focused} />,
      })} />
      <Tabs.Screen name="chat" options={staffOnly({
        tabBarIcon: ({ focused }: { focused: boolean }) => <TabIcon emoji="💬" focused={focused} />,
      })} />
      <Tabs.Screen name="parent" options={{
        tabBarIcon: ({ focused }) => <TabIcon emoji="👨‍👧" focused={focused} />,
      }} />
      <Tabs.Screen name="telehealth" options={staffOnly({
        tabBarIcon: ({ focused }: { focused: boolean }) => <TabIcon emoji="🎥" focused={focused} />,
      })} />
      {/* Inbox opens from the ☰ menu, so the tab bar doesn't get crowded. */}
      <Tabs.Screen name="inbox" options={{ href: null }} />
      <Tabs.Screen name="telehealth-history" options={{ href: null }} />
      <Tabs.Screen name="timers" options={{ href: null }} />
      <Tabs.Screen name="profile" options={{ href: null }} />
      <Tabs.Screen name="timeentry" options={{ href: null }} />
    </Tabs>
  );
}
