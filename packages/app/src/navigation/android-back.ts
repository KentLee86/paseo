import { useEffect } from "react";
import { Alert, BackHandler } from "react-native";
import { isAndroid } from "@/constants/platform";
import { i18n } from "@/i18n/i18next";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";

let confirming = false;
function confirmExit() {
  if (confirming) return true;
  confirming = true;
  const reset = () => {
    confirming = false;
  };
  Alert.alert(
    i18n.t("androidExit.title"),
    undefined,
    [
      { text: i18n.t("common.actions.cancel"), style: "cancel", onPress: reset },
      {
        text: i18n.t("androidExit.leave"),
        onPress: () => {
          reset();
          BackHandler.exitApp();
        },
      },
    ],
    { cancelable: true, onDismiss: reset },
  );
  return true;
}

// BackHandler calls the last registered listener first. Install this once before
// mounting the router, so every overlay and normal route gets first refusal.
export function installAndroidExitConfirmation() {
  if (isAndroid) BackHandler.addEventListener("hardwareBackPress", confirmExit);
}

export function useAndroidBack(enabled: boolean, onBack: () => void) {
  useEffect(() => {
    if (!isAndroid || !enabled) return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      onBack();
      return true;
    });
    return () => subscription.remove();
  }, [enabled, onBack]);
}

export function useFileTabBack(
  active: WorkspaceTabDescriptor | null | undefined,
  state: {
    isRouteFocused: boolean;
    hasWorkspace: boolean;
    paneFocusSuspended: boolean;
    isMobile: boolean;
    isExplorerSidebarShowing: boolean;
  },
  closeTab: (tabId: string) => Promise<void>,
) {
  const focused =
    state.isRouteFocused &&
    state.hasWorkspace &&
    !state.paneFocusSuspended &&
    !(state.isMobile && state.isExplorerSidebarShowing);
  const kind = active?.target.kind;
  const id =
    kind === "file" ||
    kind === "files" ||
    kind === "working_diff" ||
    kind === "commit_diff" ||
    kind === "changes_tree"
      ? active?.tabId
      : undefined;
  useEffect(() => {
    if (!isAndroid || !focused || !id) return;
    let pending = false;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      if (!pending) {
        pending = true;
        // Keep the normal unsaved-edit prompt. A canceled close still consumes Back.
        void closeTab(id).finally(() => {
          pending = false;
        });
      }
      return true;
    });
    return () => subscription.remove();
  }, [id, focused, closeTab]);
}
