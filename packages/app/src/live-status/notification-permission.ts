import type { LiveStatusNative } from "../../modules/paseo-live-status";

// Keeps expo-notifications out of the web bundle. The section only renders where the native
// module exists, so this fallback only runs if that ever changes.
export async function askNotificationPermission(
  native: Pick<LiveStatusNative, "openNotificationSettings">,
): Promise<void> {
  native.openNotificationSettings();
}
