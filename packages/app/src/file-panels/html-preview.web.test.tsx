// @vitest-environment jsdom

import { render, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { FileHtmlPreview } from "./html-preview.web";

describe("FileHtmlPreview on web", () => {
  it("loads a changed document in a new frame", () => {
    const view = render(<FileHtmlPreview html="<h1>First plan</h1>" testID="preview" />);
    const firstFrame = view.getByTestId("preview");

    view.rerender(<FileHtmlPreview html="<h1>Changed plan</h1>" testID="preview" />);
    const changedFrame = view.getByTestId("preview");

    expect(changedFrame).not.toBe(firstFrame);
    expect(decodeURIComponent(changedFrame.getAttribute("src") ?? "")).toContain("Changed plan");
  });

  it("reports oversized desktop previews using the encoded URL length", () => {
    window.paseoDesktop = { platform: "linux" };
    try {
      // Percent encoding puts this document over the limit even though its source is smaller.
      const html = `<h1>Slides</h1><!--${" ".repeat(750_000)}-->`;
      const view = render(<FileHtmlPreview html={html} testID="preview" />);

      const preview = within(view.container);
      const status = preview.getByRole("status");
      const message = within(status).getByText("panels.file.tooLargeToDisplay");
      expect(getComputedStyle(message).color).toBe("rgb(102, 102, 102)");
      expect(preview.queryByTestId("preview")).toBeNull();

      view.rerender(<FileHtmlPreview html="<h1>Slides</h1>" testID="preview" />);
      expect(preview.getByTestId("preview").getAttribute("sandbox")).toBe("allow-scripts");
    } finally {
      delete window.paseoDesktop;
    }
  });

  it("opens a generated document above the desktop URL limit in an isolated frame", () => {
    window.paseoDesktop = { platform: "darwin" };
    try {
      const html = `<h1>Generated PDF viewer</h1><!--${" ".repeat(750_000)}-->`;
      const view = render(<FileHtmlPreview html={html} inlineDocument testID="preview" />);
      const preview = within(view.container);
      const frame = preview.getByTestId("preview");
      expect(frame.getAttribute("src")).toBeNull();
      expect(frame.getAttribute("srcdoc")).toContain("<h1>Generated PDF viewer</h1>");
      expect(frame.getAttribute("srcdoc")).toMatch(
        /^<!doctype html><meta http-equiv="Content-Security-Policy"/,
      );
      expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
      view.rerender(
        <FileHtmlPreview html="<h1>Another PDF viewer</h1>" inlineDocument testID="preview" />,
      );
      expect(preview.getByTestId("preview")).not.toBe(frame);
    } finally {
      delete window.paseoDesktop;
    }
  });
});
