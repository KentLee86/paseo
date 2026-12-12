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

export function buildShareProjectKey(serverId: string, projectId: string) {
  return `${serverId}:${projectId}`;
}

export function normalizeShareFavoriteKeys(keys: readonly string[]) {
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const raw of keys) {
    const key = raw.trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    normalized.push(key);
  }
  return normalized;
}

export function toggleShareFavoriteKey(favoriteKeys: readonly string[], key: string) {
  const trimmed = key.trim();
  const normalized = normalizeShareFavoriteKeys(favoriteKeys);
  if (!trimmed) return normalized;
  if (normalized.includes(trimmed)) {
    return normalized.filter((item) => item !== trimmed);
  }
  return [...normalized, trimmed];
}

export function moveShareFavoriteKey(
  favoriteKeys: readonly string[],
  key: string,
  direction: "up" | "down",
  visibleKeys?: readonly string[],
) {
  const normalized = normalizeShareFavoriteKeys(favoriteKeys);
  const currentIndex = normalized.indexOf(key);
  if (currentIndex < 0) return normalized;

  let targetIndex = -1;
  const visibleSet = visibleKeys ? new Set(visibleKeys) : null;
  const step = direction === "up" ? -1 : 1;
  for (let i = currentIndex + step; i >= 0 && i < normalized.length; i += step) {
    if (!visibleSet || visibleSet.has(normalized[i])) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex < 0) return normalized;

  const next = normalized.slice();
  const [moved] = next.splice(currentIndex, 1);
  next.splice(targetIndex, 0, moved);
  return next;
}

export function sortShareProjectRows<
  T extends { key: string; isOnline: boolean; preferred: boolean; title: string },
>(rows: readonly T[], favoriteKeys: readonly string[]) {
  const rankByKey = new Map<string, number>();
  normalizeShareFavoriteKeys(favoriteKeys).forEach((key, index) => {
    rankByKey.set(key, index);
  });

  return rows.slice().sort((a, b) => {
    const onlineDiff = Number(b.isOnline) - Number(a.isOnline);
    if (onlineDiff !== 0) return onlineDiff;

    const aRank = rankByKey.get(a.key);
    const bRank = rankByKey.get(b.key);
    if (aRank !== undefined && bRank !== undefined) return aRank - bRank;
    if (aRank !== undefined) return -1;
    if (bRank !== undefined) return 1;

    const preferredDiff = Number(b.preferred) - Number(a.preferred);
    if (preferredDiff !== 0) return preferredDiff;

    return a.title.localeCompare(b.title);
  });
}

export function isAndroidShareLink(path: string) {
  return /^(?:[\w.+-]+:\/\/|\/)?expo-sharing(?:\/?(?:[?#].*)?)$/i.test(path);
}

export function getShareChatDate(agent: { lastUserMessageAt?: Date | null; createdAt: Date }) {
  return agent.lastUserMessageAt ?? agent.createdAt;
}
