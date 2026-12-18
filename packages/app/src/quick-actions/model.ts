import { scoreSearchFields, compareCommandCenterScores } from "@/command-center/results";
import type { QuickDirection } from "@/agent-stream/chat-outline/mobile-outline-model";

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
  "paseo/chat.back",
  "paseo/chat.forward",
  "paseo/chat.previous-tab",
  "paseo/chat.next-tab",
] as const;
export const newAgent = "paseo/workspace.tab.target.agent";
export const copyId = "paseo/workspace.tab.copy-id";
export type Bindings = Partial<Record<QuickDirection, string>>;
export const defaults: Bindings = {
  up: newAgent,
  left: chatActions[0],
  right: chatActions[1],
  down: copyId,
};
export function assign(
  current: Bindings,
  direction: QuickDirection,
  action: string | undefined,
): Bindings {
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
      if (typeof id === "string" && /^[a-z][a-z0-9-]*\/[a-z0-9][a-z0-9._-]*$/i.test(id))
        result[key] = id;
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
