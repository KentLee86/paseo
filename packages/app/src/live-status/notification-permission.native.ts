import * as Notifications from "expo-notifications";
import type { LiveStatusNative } from "../../modules/paseo-live-status";

// Asks through the system dialog; after a permanent denial only the settings screen can grant it.
export async function askNotificationPermission(
  native: Pick<LiveStatusNative, "openNotificationSettings">,
): Promise<void> {
  const current = await Notifications.getPermissionsAsync();
  if (current.canAskAgain) {
    await Notifications.requestPermissionsAsync();
    return;
  }
  native.openNotificationSettings();
}
