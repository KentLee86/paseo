import type { ReactNode } from "react";
import { Pressable, View, type DimensionValue } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { Modal } from "@/components/ui/modal";

export function CenteredDialog({
  children,
  onClose,
  maxHeight,
  testID,
}: {
  children: ReactNode;
  onClose: () => void;
  maxHeight?: DimensionValue;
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
      <View style={styles.viewport}>
        <Pressable
          accessible={false}
          style={styles.backdrop}
          onPress={onClose}
        />
        <View pointerEvents="box-none" style={styles.frame}>
          <View
            accessibilityViewIsModal
            style={[styles.card, maxHeight !== undefined && { maxHeight }]}
            testID={testID}
          >
            {children}
          </View>
        </View>
      </View>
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
