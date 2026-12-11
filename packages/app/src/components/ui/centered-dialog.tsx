import type { ReactNode } from "react";
import { KeyboardAvoidingView, Pressable, View, type DimensionValue } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { Modal } from "@/components/ui/modal";
import { WindowSafeArea } from "@/window-layout";

export function CenteredDialog({
  children,
  onClose,
  maxHeight,
  avoidKeyboard = false,
  testID,
}: {
  children: ReactNode;
  onClose: () => void;
  maxHeight?: DimensionValue;
  avoidKeyboard?: boolean;
  testID?: string;
}) {
  return (
    <Modal
      transparent
      animationType="fade"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={onClose}
    >
      <WindowSafeArea>
        <View style={styles.viewport}>
          <Pressable accessible={false} style={styles.backdrop} onPress={onClose} />
          <KeyboardAvoidingView
            behavior="height"
            enabled={avoidKeyboard}
            pointerEvents="box-none"
            style={styles.viewport}
          >
            <SafeAreaView pointerEvents="box-none" style={styles.frame}>
              <View
                accessibilityViewIsModal
                style={[styles.card, maxHeight !== undefined && { maxHeight }]}
                testID={testID}
              >
                {children}
              </View>
            </SafeAreaView>
          </KeyboardAvoidingView>
        </View>
      </WindowSafeArea>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  viewport: { flex: 1 },
  frame: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: "rgba(0, 0, 0, 0.55)",
  },
  card: {
    width: "100%",
    maxWidth: 520,
    maxHeight: "88%",
    flexShrink: 1,
    overflow: "hidden",
    borderRadius: theme.borderRadius.xl,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface0,
    ...theme.shadow.sm,
  },
}));
