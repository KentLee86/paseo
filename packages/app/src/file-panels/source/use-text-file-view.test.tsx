// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useTextFileView } from "./use-text-file-view";

describe("text file view on open", () => {
  it("opens Markdown line links in Preview, while allowing manual Source until the next open", () => {
    const { result, rerender } = renderHook(useTextFileView, {
      initialProps: { hasLine: true, revision: 1, previewOnOpen: true },
    });

    expect(result.current[0]).toBe("preview");
    act(() => result.current[1]("source"));
    rerender({ hasLine: true, revision: 1, previewOnOpen: true });
    expect(result.current[0]).toBe("source");

    rerender({ hasLine: true, revision: 2, previewOnOpen: true });
    expect(result.current[0]).toBe("preview");
    act(() => result.current[1]("source"));
    rerender({ hasLine: false, revision: 3, previewOnOpen: true });
    expect(result.current[0]).toBe("preview");
  });

  it("still shows a referenced line in Source for other text panels", () => {
    const { result, rerender } = renderHook(useTextFileView, {
      initialProps: { hasLine: false, revision: 1, previewOnOpen: false },
    });
    expect(result.current[0]).toBe("preview");
    rerender({ hasLine: true, revision: 2, previewOnOpen: false });
    expect(result.current[0]).toBe("source");
  });
});
