import { useState } from "react";
import type { TextFileView } from "./toolbar";

export function useTextFileView({
  hasLine,
  revision,
  previewOnOpen,
}: {
  hasLine: boolean;
  revision: number;
  previewOnOpen: boolean;
}): [TextFileView, (view: TextFileView) => void] {
  const requestedView = previewOnOpen ? "preview" : hasLine ? "source" : null;
  const openRevision = requestedView ? revision : null;
  const [view, setView] = useState<TextFileView>(requestedView ?? "preview");
  const [shownRevision, setShownRevision] = useState(openRevision);

  // An explicit open can reuse the same file tab. Reset the view only for that new navigation,
  // so choosing Source in the toolbar and editing within the same tab continues to work.
  if (requestedView && openRevision !== shownRevision) {
    setShownRevision(openRevision);
    setView(requestedView);
  }
  return [view, setView];
}
