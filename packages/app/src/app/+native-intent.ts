import { isAndroidShareLink } from "@/sharing/android-share-model";

export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  // The share picker is an overlay. Keep the active chat underneath it on a warm launch.
  return isAndroidShareLink(path) ? (initial ? "/" : null) : path;
}
