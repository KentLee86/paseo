import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { StyleSheet } from "react-native-unistyles";
import { Modal } from "@/components/ui/modal";
import { WindowSafeArea } from "@/window-layout";

export function CenteredDialog({
  children,
  onClose,
  testID,
}: {
  children: ReactNode;
  onClose: () => void;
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
        <SafeAreaView style={styles.frame}>
          <Pressable accessible={false} style={styles.backdrop} onPress={onClose} />
          <View accessibilityViewIsModal style={styles.card} testID={testID}>
            {children}
          </View>
        </SafeAreaView>
      </WindowSafeArea>
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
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
