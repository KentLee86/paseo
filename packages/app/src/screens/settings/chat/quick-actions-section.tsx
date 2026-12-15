import { useMemo, useState } from "react";
import { confirmDialog } from "@/utils/confirm-dialog";
import { View, ScrollView } from "react-native";
import { useTranslation } from "react-i18next";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import type { Theme } from "@/styles/theme";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { AppearanceText as Text } from "@/appearance/text";
import { SettingsSection, SettingsCard } from "@/components/settings";
import { CenteredDialog } from "@/components/ui/centered-dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { FormTextInput } from "@/components/ui/form-field";
import { SearchField } from "@/components/ui/search-field";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useStableEvent } from "@/hooks/use-stable-event";
import {
  arrows,
  bindingLabel,
  assign,
  defaults,
  directions,
  filterChoices,
  type Choice,
} from "@/quick-actions/model";
import { useQuickCatalog } from "@/quick-actions/catalog";
import { saveBindings, useQuickBindings } from "@/quick-actions/preferences";
import type { QuickDirection } from "@/quick-actions/direction";

const Chevron = withUnistyles(ChevronRight);
const chevronColor = (theme: Theme) => ({
  color: theme.colors.foregroundMuted,
});
function DirectionRow({
  direction,
  summary,
  onOpen,
}: {
  direction: QuickDirection;
  summary: string;
  onOpen: (direction: QuickDirection) => void;
}) {
  const { t } = useTranslation();
  const open = useStableEvent(() => onOpen(direction));
  const label = t(`agentStream.quickDirections.${direction}` as const);
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={`${label}, ${summary}`}
      testID={`quick-direction-${direction}`}
      style={styles.option}
      onPress={open}
    >
      <Text style={styles.arrow}>{arrows[direction]}</Text>
      <Text style={styles.direction}>{label}</Text>
      <Text style={styles.summary}>{summary}</Text>
      <Chevron size={16} uniProps={chevronColor} />
    </PressHighlight>
  );
}
function Option({
  choice,
  active,
  assigned,
  onPick,
}: {
  choice: Choice;
  active: boolean;
  assigned?: QuickDirection;
  onPick: (id: string) => void;
}) {
  const pick = useStableEvent(() => onPick(choice.id));
  return (
    <PressHighlight
      accessibilityRole="button"
      accessibilityLabel={choice.label}
      testID={`quick-choice-${choice.id}`}
      style={[styles.option, active && styles.selected]}
      onPress={pick}
    >
      <Text style={styles.label}>{choice.label}</Text>
      <Text style={styles.mark}>
        {assigned ? arrows[assigned] : ""}
        {active ? " ✓" : ""}
      </Text>
    </PressHighlight>
  );
}

export function QuickActionsSection() {
  const { t } = useTranslation();
  const bindings = useQuickBindings();
  const { describe, list } = useQuickCatalog();
  const [editing, setEditing] = useState<QuickDirection | null>(null);
  const [query, setQuery] = useState("");
  const [phrase, setPhrase] = useState("");
  const [tab, setTab] = useState<"action" | "phrase">("action");
  const tabs = useMemo(
    () => [
      {
        value: "action" as const,
        label: t("agentStream.quickDirections.functionTab"),
        testID: "quick-action-tab",
      },
      {
        value: "phrase" as const,
        label: t("agentStream.quickDirections.phraseTab"),
        testID: "quick-phrase-tab",
      },
    ],
    [t]
  );
  const open = useStableEvent((dir: QuickDirection) => {
    const binding = bindings[dir];
    setTab(typeof binding === "object" ? "phrase" : "action");
    setPhrase(typeof binding === "object" ? binding.phrase : "");
    setQuery("");
    setEditing(dir);
  });
  const close = useStableEvent(() => setEditing(null));
  const reset = useStableEvent(() => {
    if (!Object.values(bindings).some((value) => typeof value === "object"))
      return saveBindings(defaults);
    void confirmDialog({
      title: t("agentStream.quickDirections.reset"),
      message: t("agentStream.quickDirections.resetPhrases"),
      cancelLabel: t("common.actions.cancel"),
      confirmLabel: t("agentStream.quickDirections.reset"),
      destructive: true,
    }).then((confirmed) => {
      if (confirmed) saveBindings(defaults);
    });
  });
  const savePhrase = useStableEvent(() => {
    if (!editing || !phrase.trim()) return;
    saveBindings(assign(bindings, editing, { phrase }));
    close();
  });
  const pick = useStableEvent((id: string) => {
    if (editing) saveBindings(assign(bindings, editing, id || undefined));
    close();
  });
  const none = t("agentStream.quickDirections.none");
  const resetButton = useMemo(
    () => (
      <Button variant="ghost" size="sm" testID="quick-reset" onPress={reset}>
        {t("agentStream.quickDirections.reset")}
      </Button>
    ),
    [t, reset]
  );
  const clearChoice = useMemo(
    () => ({ id: "", label: none, title: none }),
    [none]
  );
  const choices =
    editing && tab === "action" ? filterChoices(list(), query) : [];
  const clearable =
    editing && (!bindings[editing] || Object.keys(bindings).length > 1);
  return (
    <SettingsSection
      title={t("agentStream.quickActions")}
      info={t("agentStream.quickDirections.hint")}
      trailing={resetButton}
    >
      <SettingsCard>
        {directions.map((direction) => (
          <DirectionRow
            key={direction}
            direction={direction}
            onOpen={open}
            summary={
              bindings[direction]
                ? bindingLabel(bindings[direction], describe)
                : none
            }
          />
        ))}
      </SettingsCard>
      {editing ? (
        <CenteredDialog
          onClose={close}
          maxHeight="85%"
          testID="quick-action-picker"
        >
          <View style={styles.heading}>
            <Text style={styles.label}>
              {arrows[editing]}{" "}
              {t(`agentStream.quickDirections.${editing}` as const)}
            </Text>
            <Button size="sm" variant="ghost" onPress={close}>
              {t("common.actions.close")}
            </Button>
          </View>
          <View style={styles.search}>
            <SegmentedControl
              options={tabs}
              value={tab}
              onValueChange={setTab}
              fill
              size="sm"
            />
          </View>
          {tab === "phrase" ? (
            <ScrollView
              keyboardShouldPersistTaps="handled"
              style={styles.scroll}
            >
              <View style={styles.editor}>
                <FormTextInput
                  initialValue={phrase}
                  onChangeText={setPhrase}
                  multiline
                  numberOfLines={4}
                  placeholder={t(
                    "agentStream.quickDirections.phrasePlaceholder"
                  )}
                  accessibilityLabel={t(
                    "agentStream.quickDirections.phraseTab"
                  )}
                  textAlignVertical="top"
                  style={styles.field}
                  testID="quick-phrase-input"
                />
                <Text style={styles.hint}>
                  {t("agentStream.quickDirections.phraseHint")}
                </Text>
                <Button
                  onPress={savePhrase}
                  disabled={!phrase.trim()}
                  testID="quick-phrase-save"
                >
                  {t("common.actions.save")}
                </Button>
              </View>
            </ScrollView>
          ) : (
            <>
              <View style={styles.search}>
                <SearchField
                  fullWidth
                  value={query}
                  onChangeText={setQuery}
                  placeholder={t("agentStream.quickDirections.search")}
                  clearAccessibilityLabel={t("providerCatalog.clearSearch")}
                  testID="quick-search"
                />
              </View>
              <ScrollView
                keyboardShouldPersistTaps="handled"
                style={styles.scroll}
              >
                {clearable && !query.trim() ? (
                  <Option
                    choice={clearChoice}
                    active={!bindings[editing]}
                    onPick={pick}
                  />
                ) : null}
                {choices.map((choice) => (
                  <Option
                    key={choice.id}
                    choice={choice}
                    active={choice.id === bindings[editing]}
                    assigned={directions.find(
                      (dir) => bindings[dir] === choice.id
                    )}
                    onPick={pick}
                  />
                ))}
                {!choices.length ? (
                  <Text style={styles.empty}>
                    {t("common.empty.noResults")}
                  </Text>
                ) : null}
              </ScrollView>
            </>
          )}
        </CenteredDialog>
      ) : null}
    </SettingsSection>
  );
}
const styles = StyleSheet.create((theme) => ({
  arrow: {
    width: 22,
    textAlign: "center",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.lg,
  },
  direction: {
    maxWidth: "36%",
    color: theme.colors.foreground,
    fontSize: theme.fontSize.content,
  },
  summary: {
    flex: 1,
    textAlign: "right",
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.base,
  },
  editor: { padding: theme.spacing[3], gap: theme.spacing[3] },
  field: { height: 112 },
  hint: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.sm },
  heading: {
    flexDirection: "row",
    alignItems: "center",
    padding: theme.spacing[3],
  },
  label: {
    flex: 1,
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
  },
  mark: { color: theme.colors.foregroundMuted, fontSize: theme.fontSize.lg },
  search: {
    paddingHorizontal: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  scroll: { flexShrink: 1 },
  option: {
    minHeight: 48,
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  selected: { backgroundColor: theme.colors.surface2 },
  empty: { color: theme.colors.foregroundMuted, padding: theme.spacing[4] },
}));
