import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import { qualityOptions, type ImageQuality } from "@/attachments/image-quality";
import { imageQuality } from "@/attachments/image-quality-preference";
import { SegmentedControl } from "@/components/ui/segmented-control";

export function ImageQualityControl({ disabled }: { disabled: boolean }) {
  const { t } = useTranslation();
  const selected = useStore(imageQuality.store);
  useEffect(() => {
    void imageQuality.load();
  }, []);
  const options = useMemo(
    () =>
      qualityOptions.map((value) => ({
        value,
        disabled,
        label: t(`composer.input.imageQuality.${value}` as const),
        testID: `image-quality-${value}`,
      })),
    [disabled, t],
  );
  return (
    <SegmentedControl<ImageQuality>
      fill
      touchLine
      size="sm"
      options={options}
      value={selected}
      onValueChange={imageQuality.select}
      testID="composer-image-quality"
    />
  );
}
