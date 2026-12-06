import { Alert } from "react-native";

// Android pop-ups show at most 3 buttons: 2 reasons + "Keep visit".
const REASONS = ["Started by mistake", "Client cancelled / no-show"];

/** Ask why, confirm, then cancel the active visit. Data recorded during the visit is discarded. */
export function promptCancelVisit(clientName: string, cancel: (reason: string) => Promise<{ ok: boolean; error?: string }>, onDone?: () => void) {
  Alert.alert(
    "Cancel this visit?",
    `The visit for ${clientName} will be cancelled. No EVV record or billing entry is created, and any data recorded during it is discarded. Why are you cancelling?`,
    [
      ...REASONS.map(reason => ({
        text: reason,
        style: "destructive" as const,
        onPress: async () => {
          const r = await cancel(reason);
          if (!r.ok) Alert.alert("Could not cancel", r.error ?? "Please try again.");
          else { Alert.alert("Visit cancelled", "You can start a new visit anytime."); onDone?.(); }
        },
      })),
      { text: "Keep visit", style: "cancel" as const },
    ]
  );
}
