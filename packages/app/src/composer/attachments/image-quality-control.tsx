import { useCallback, useEffect } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import { AppearanceText as Text } from "@/appearance/text";
import { qualityOptions, type ImageQuality } from "@/attachments/image-quality";
import { imageQuality } from "@/attachments/image-quality-preference";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { TOUCH_TARGET } from "@/components/ui/control-geometry";
import { useSettledKeyboardHeight } from "@/keyboard/shift";
import type { Theme } from "@/styles/theme";

const Chevron = withUnistyles(ChevronDown);
const chevronColor = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function QualityOption({ value, selected }: { value: ImageQuality; selected: boolean }) {
  const { t } = useTranslation();
  const choose = useCallback(() => {
    void imageQuality.select(value);
  }, [value]);
  return (
    <DropdownMenuItem
      testID={`image-quality-${value}`}
      selected={selected}
      showSelectedCheck
      onSelect={choose}
    >
      {t(`composer.input.imageQuality.${value}` as const)}
    </DropdownMenuItem>
  );
}

export function ImageQualityControl({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const keyboardHeight = useSettledKeyboardHeight();
  const selected = useStore(imageQuality.store);
  useEffect(() => {
    void imageQuality.load();
  }, []);
  if (!selected) return null;
  const label = t(`composer.input.imageQuality.${selected}` as const);
  return (
    <DropdownMenu compactMode="popover">
      <DropdownMenuTrigger
        testID="composer-image-quality"
        disabled={disabled}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={styles.trigger}
      >
        <View testID="composer-image-quality-badge" style={styles.badge}>
          <Text numberOfLines={1} style={styles.label}>
            {label}
          </Text>
          <Chevron size={12} uniProps={chevronColor} />
        </View>
      </DropdownMenuTrigger>
      {/* MenuRoot dismisses the keyboard. Measure only after the attachment row settles. */}
      {keyboardHeight === 0 && !disabled ? (
        <DropdownMenuContent
          side="top"
          align="end"
          offset={4}
          minWidth={156}
          testID="composer-quality-menu"
        >
          {qualityOptions.map((value) => (
            <QualityOption key={value} value={value} selected={selected === value} />
          ))}
        </DropdownMenuContent>
      ) : null}
    </DropdownMenu>
  );
}

const styles = StyleSheet.create((theme) => ({
  trigger: {
    alignItems: "center",
    justifyContent: "center",
    minHeight: TOUCH_TARGET,
    minWidth: TOUCH_TARGET,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[1.5],
    gap: theme.spacing[1],
  },
  label: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
}));
