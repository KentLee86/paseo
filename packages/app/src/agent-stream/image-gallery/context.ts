import { createContext } from "react";
import type { ImageLightboxSource } from "@/components/use-lightbox-preview";
import type { TimelineSyncCursor } from "@/timeline/timeline-sync-plan";

export interface OpenChatImage {
  cursor: TimelineSyncCursor;
  identity: string;
  label?: string;
  preview: ImageLightboxSource;
}

export const ChatImageRowContext = createContext<{
  cursor: TimelineSyncCursor;
  open: (image: OpenChatImage) => void;
} | null>(null);
