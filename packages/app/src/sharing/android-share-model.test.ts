import { describe, expect, it } from "vitest";
import {
  appendAndroidShare,
  buildShareProjectKey,
  filterShareDestinations,
  getShareChatDate,
  isAndroidShareLink,
  isSmallJobsProject,
  moveShareFavoriteKey,
  parseAndroidShare,
  sortShareProjectRows,
  toggleShareFavoriteKey,
} from "./android-share-model";

describe("Android share intake", () => {
  it("keeps literal text and links and deduplicates granted file URIs", () => {
    const file = {
      shareType: "image",
      value: "content://photos/1",
      mimeType: "image/png",
    } as const;
    expect(
      parseAndroidShare([
        { shareType: "url", value: "https://example.test/private?token=local-only" },
        file,
        file,
        { shareType: "file", value: "content://downloads/report.pdf", mimeType: "application/pdf" },
        { shareType: "file", value: "file:///data/local/report.pdf" },
        { shareType: "file", value: "content://sh.paseo.FileProvider/private" },
      ]),
    ).toEqual({
      text: "https://example.test/private?token=local-only",
      files: [
        { uri: "content://photos/1", mimeType: "image/png" },
        { uri: "content://downloads/report.pdf", mimeType: "application/pdf" },
      ],
    });
  });

  it("appends to the existing input, leaving its attachments and metadata intact", () => {
    const attachment = {
      kind: "workspace_file",
      path: "notes.md",
      selection: { kind: "whole_file" },
    } as const;
    const draft = { text: "Draft", attachments: [attachment], metadata: { flag: true } };
    expect(appendAndroidShare(draft, "https://example.test", [])).toEqual({
      ...draft,
      text: "Draft\n\nhttps://example.test",
    });
    expect(appendAndroidShare(draft, "", [attachment]).text).toBe("Draft");
  });

  it("keeps the input order until filtering and finds partial names", () => {
    const rows = ["Latest Android chat", "Fix native share", "Write notes"];
    expect(filterShareDestinations(rows, "", (row) => [row])).toEqual(rows);
    expect(filterShareDestinations(rows, "ntv shr", (row) => [row])).toEqual(["Fix native share"]);
    expect(isSmallJobsProject("renamed project", "/home/example/repos/small-jobs")).toBe(true);
    expect(isSmallJobsProject("/home/example/repos/not-small-jobs")).toBe(false);
  });

  it("uses the latest user message and falls back to chat creation", () => {
    const createdAt = new Date("2026-12-01");
    const lastUserMessageAt = new Date("2026-12-09");
    expect(getShareChatDate({ createdAt, lastUserMessageAt })).toEqual(lastUserMessageAt);
    expect(getShareChatDate({ createdAt, lastUserMessageAt: null })).toEqual(createdAt);
  });

  it("only consumes the sharing route", () => {
    expect(isAndroidShareLink("paseo://expo-sharing")).toBe(true);
    expect(isAndroidShareLink("/expo-sharing/")).toBe(true);
    expect(isAndroidShareLink("paseo://h/host/agent/123")).toBe(false);
  });

  it("toggles, reorders, and ranks favorited share projects", () => {
    const kAlpha = buildShareProjectKey("srv-1", "alpha");
    const kBeta = buildShareProjectKey("srv-1", "beta");
    const kSmall = buildShareProjectKey("srv-1", "small-jobs");
    const kOfflineFav = buildShareProjectKey("srv-2", "gamma");

    let favs = toggleShareFavoriteKey([], kBeta);
    favs = toggleShareFavoriteKey(favs, kAlpha);
    favs = toggleShareFavoriteKey(favs, kOfflineFav);
    expect(favs).toEqual([kBeta, kAlpha, kOfflineFav]);

    // Move kAlpha up past kBeta
    favs = moveShareFavoriteKey(favs, kAlpha, "up");
    expect(favs).toEqual([kAlpha, kBeta, kOfflineFav]);

    // Visible-aware move: when kBeta is hidden, moving kOfflineFav up skips straight above kAlpha
    expect(moveShareFavoriteKey(favs, kOfflineFav, "up", [kAlpha, kOfflineFav])).toEqual([
      kOfflineFav,
      kAlpha,
      kBeta,
    ]);

    const sorted = sortShareProjectRows(
      [
        { key: kOfflineFav, isOnline: false, preferred: false, title: "Gamma" },
        { key: kSmall, isOnline: true, preferred: true, title: "small-jobs" },
        { key: kBeta, isOnline: true, preferred: false, title: "Beta" },
        { key: kAlpha, isOnline: true, preferred: false, title: "Alpha" },
        { key: "srv-1:zebra", isOnline: true, preferred: false, title: "Zebra" },
      ],
      favs,
    );
    expect(sorted.map((row) => row.key)).toEqual([
      kAlpha,
      kBeta,
      kSmall,
      "srv-1:zebra",
      kOfflineFav,
    ]);

    // Unfavoriting removes the key
    expect(toggleShareFavoriteKey(favs, kAlpha)).toEqual([kBeta, kOfflineFav]);
  });
});
