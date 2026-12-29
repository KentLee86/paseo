import { scoreSearchFields, compareCommandCenterScores } from "@/command-center/results";
import type { QuickDirection } from "@/quick-actions/direction";

export const directions = [
  "up",
  "left",
  "right",
  "down",
  "up-left",
  "up-right",
  "down-left",
  "down-right",
] as const satisfies readonly QuickDirection[];
export const arrows: Record<QuickDirection, string> = {
  up: "↑",
  left: "←",
  right: "→",
  down: "↓",
  "up-left": "↖",
  "up-right": "↗",
  "down-left": "↙",
  "down-right": "↘",
};
export const chatActions = [
  "paseo.chat.back",
  "paseo.chat.forward",
  "paseo.chat.previous-tab",
  "paseo.chat.next-tab",
] as const;
export const newAgent = "paseo.workspace.tab.target.agent";
export const copyId = "paseo.workspace.tab.copy-id";
export const insertPhraseAction = "paseo.chat.insert-quick-phrase";
export type Binding = string | { phrase: string };
export type Bindings = Partial<Record<QuickDirection, Binding>>;

export function phraseAt(bindings: Bindings, index: number | undefined) {
  const direction = index === undefined ? undefined : directions[index];
  const value = direction && bindings[direction];
  return typeof value === "object" ? value.phrase : null;
}
export function bindingLabel(value: Binding, describe: (id: string) => Choice) {
  if (typeof value === "string") return describe(value).label;
  const preview = Array.from(value.phrase.trim().replace(/\s+/g, " "));
  return "“" + preview.slice(0, 36).join("") + (preview.length > 36 ? "…" : "") + "”";
}
export const defaults: Bindings = {
  up: newAgent,
  left: chatActions[0],
  right: chatActions[1],
  down: copyId,
};
export function assign(
  current: Bindings,
  direction: QuickDirection,
  action: Binding | undefined,
): Bindings {
  if (typeof action === "object") {
    if (!action.phrase.trim()) return current;
    return { ...current, [direction]: { phrase: action.phrase } };
  }
  const next = { ...current };
  const other = directions.find((key) => key !== direction && action && current[key] === action);
  if (other) {
    if (current[direction]) next[other] = current[direction];
    else delete next[other];
  }
  if (action) next[direction] = action;
  else if (Object.keys(next).length > 1) delete next[direction];
  return next;
}
export function decodeBindings(json: string | null): Bindings {
  if (!json) return defaults;
  try {
    const input = JSON.parse(json);
    const result: Bindings = {};
    for (const key of directions) {
      const id = input?.[key];
      if (typeof id === "string") {
        // COMPAT(dotOnlyQuickActions): preserve saved core and plugin actions from 0.22.
        const current = id
          .replace(/^paseo\//, "paseo.")
          .replace(/^plugin-([a-z][a-z0-9-]*)\//, "$1.");
        if (/^[a-z][a-z0-9-]*(?:\.[a-z0-9_-]+)+$/i.test(current)) result[key] = current;
      } else if (typeof id?.phrase === "string" && id.phrase.trim())
        result[key] = { phrase: id.phrase };
    }
    if (Object.keys(result).length) return result;
  } catch {
    /* Unreadable local preferences fall back to the four defaults. */
  }
  return defaults;
}
export interface Choice {
  id: string;
  label: string;
  title: string;
}
export function filterChoices(choices: Choice[], query: string) {
  if (!query.trim()) return choices;
  return choices
    .flatMap((choice) => {
      const fields = [choice.label, choice.title, choice.id];
      const score = scoreSearchFields(query, {
        visible: [...fields, ...fields.map((s) => s.replace(/[\s./_-]/g, ""))],
        hidden: [],
      });
      return score ? [{ choice, score }] : [];
    })
    .sort((a, b) => compareCommandCenterScores(a.score, b.score))
    .map((item) => item.choice);
}
