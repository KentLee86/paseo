import { compareMatchScores, scoreTextFields } from "@getpaseo/protocol/search/text-match";
import type { SharePayload } from "expo-sharing";
import type { DraftInput } from "@/stores/draft-store";
import type { UserComposerAttachment } from "@/attachments/types";

export function parseAndroidShare(payloads: readonly SharePayload[]) {
  const text: string[] = [];
  const files = new Map<string, { uri: string; mimeType: string }>();
  for (const { value, shareType, mimeType } of payloads) {
    if (!value?.trim()) continue;
    if (/^content:\/\/[^/]+\//i.test(value)) {
      const authority = value.split("/")[2].replace(/^\d+@/, "");
      if (!/^sh\.paseo(?:\.|$)/i.test(authority)) {
        files.set(value, { uri: value, mimeType: mimeType || "application/octet-stream" });
      }
    } else if (shareType === "text" || shareType === "url") {
      text.push(value.trim());
    }
  }
  return { text: [...new Set(text)].join("\n"), files: [...files.values()] };
}

export type AndroidShare = ReturnType<typeof parseAndroidShare>;

export function appendAndroidShare(
  draft: DraftInput,
  text: string,
  attachments: UserComposerAttachment[],
): DraftInput {
  return {
    ...draft,
    text: draft.text && text ? `${draft.text}\n\n${text}` : draft.text || text,
    attachments: [...(draft.attachments ?? []), ...attachments],
  };
}

export function filterShareDestinations<T>(
  rows: readonly T[],
  query: string,
  fields: (row: T) => string[],
) {
  if (!query.trim()) return rows;
  return rows
    .flatMap((row) => {
      const score = scoreTextFields(query, fields(row));
      return score ? [{ row, score }] : [];
    })
    .sort((a, b) => compareMatchScores(a.score, b.score))
    .map(({ row }) => row);
}

export function isSmallJobsProject(...fields: string[]) {
  return fields.some((field) => {
    const basename = field.split(/[\\/]/).filter(Boolean).at(-1) ?? "";
    return /^small[ _-]?jobs?$/i.test(basename);
  });
}

export function isAndroidShareLink(path: string) {
  return /^(?:[\w.+-]+:\/\/|\/)?expo-sharing(?:\/?(?:[?#].*)?)$/i.test(path);
}

export function getShareChatDate(agent: { lastUserMessageAt?: Date | null; createdAt: Date }) {
  return agent.lastUserMessageAt ?? agent.createdAt;
}
