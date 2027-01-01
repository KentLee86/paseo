import { useWorkspace, useFileUrl } from "@getpaseo/plugin/client";
import type { BuiltinFilePanelProps } from "./panels";
import { useCallback, useEffect, useState } from "react";
import { Platform, ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { ZoomableImage } from "@/components/zoomable-viewport/image";
import { attachmentBytesToBase64 } from "@/attachments/utils";
import { getRasterImageMimeTypeFromPath } from "@/attachments/file-types";
import { useSessionStore } from "@/stores/session-store";
import { FileHtmlPreview } from "./html-preview";
import { FilePanelLoading } from "./loading";
import { FileMarkdownPreview } from "./markdown-preview";
import { PdfPanel } from "./pdf/panel";
import { TextFilePanel, type TextFilePreviewProps } from "./source/panel";
import type { RenderingFilePanel, SourceFilePanel } from "./catalog";

/** Source: the text file panel with no Preview, for text files no other built-in panel claims. */
function SourcePanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} />;
}

/** Markdown: the text file panel with the rendered document as its Preview. */
function MarkdownPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={MarkdownPreview} previewOnOpen />;
}

/** HTML: the text file panel with the sandboxed page as its Preview. */
function HtmlPanel(props: BuiltinFilePanelProps) {
  return <TextFilePanel {...props} preview={HtmlPreview} />;
}

/** Shows Loading until the rendered Markdown has laid out once; later edits keep the content. */
function MarkdownPreview({ text, params, workspaceId, host }: TextFilePreviewProps) {
  const client = useSessionStore((state) => state.sessions[host.id]?.client ?? null);
  const workspaceRoot = useWorkspace(workspaceId, (workspace) => workspace.directory);
  const [rendered, setRendered] = useState(false);
  const handleLayout = useCallback(() => setRendered(true), []);
  return (
    <View style={styles.container}>
      <ScrollView style={styles.container} showsVerticalScrollIndicator>
        <View onLayout={handleLayout}>
          <FileMarkdownPreview
            source={text}
            filePath={params.path}
            workspaceRoot={workspaceRoot ?? ""}
            client={client}
            serverId={host.id}
          />
        </View>
      </ScrollView>
      {rendered ? null : <FilePanelLoading />}
    </View>
  );
}

/** The page owns its scrolling, so there is no ScrollView around it. */
function HtmlPreview({ text }: TextFilePreviewProps) {
  return (
    <View style={styles.container}>
      <FileHtmlPreview html={text} testID="file-html-preview" />
    </View>
  );
}

function ImagePanel({ file, params }: BuiltinFilePanelProps) {
  const mimeType = getRasterImageMimeTypeFromPath(params.path);
  if (Platform.OS === "android" && mimeType) {
    return <AndroidRasterFilePanel key={params.path} file={file} mimeType={mimeType} />;
  }
  return <UrlImagePanel file={file} />;
}

type AndroidImageSource =
  | { kind: "loading" }
  | { kind: "ready"; uri: string }
  | { kind: "error"; message?: string };

function AndroidRasterFilePanel({
  file,
  mimeType,
}: Pick<BuiltinFilePanelProps, "file"> & { mimeType: string }) {
  const [source, setSource] = useState<AndroidImageSource>({ kind: "loading" });
  const { t } = useTranslation();
  useEffect(() => {
    let generation = 0;
    const load = async () => {
      const current = ++generation;
      try {
        const bytes = await file.readBytes();
        if (current !== generation) return;
        if (!bytes?.byteLength) {
          console.warn("[ImagePanel] No file data returned");
          setSource({ kind: "error" });
          return;
        }
        setSource({
          kind: "ready",
          uri: `data:${mimeType};base64,${attachmentBytesToBase64(bytes)}`,
        });
      } catch (error) {
        if (current === generation) {
          console.warn("[ImagePanel] Unable to read file bytes", {
            errorType: error instanceof Error ? error.name : typeof error,
          });
          setSource({ kind: "error", message: error instanceof Error ? error.message : undefined });
        }
      }
    };
    void load();
    const unwatch = file.watch((event) => {
      if (event.type === "deleted") {
        generation++;
        setSource({ kind: "error" });
      } else {
        void load();
      }
    });
    return () => {
      generation++;
      unwatch();
    };
  }, [file, mimeType]);

  if (source.kind === "loading") return <FilePanelLoading />;
  const errorMessage = t("message.attachments.imagePreviewLoadFailed");
  if (source.kind === "error") return <FilePanelError message={source.message ?? errorMessage} />;
  return <FilePanelImage key={source.uri} uri={source.uri} errorMessage={errorMessage} />;
}

function UrlImagePanel({ file }: Pick<BuiltinFilePanelProps, "file">) {
  const url = useFileUrl(file);
  const { t } = useTranslation();
  if (url.status === "loading") return <FilePanelLoading />;
  if (url.status === "error") return <FilePanelError message={url.error.message} />;
  const errorMessage = t("message.attachments.imagePreviewLoadFailed");
  if (!url.url?.trim()) return <FilePanelError message={errorMessage} />;
  return <FilePanelImage key={url.url} uri={url.url} errorMessage={errorMessage} />;
}

function FilePanelImage({ uri, errorMessage }: { uri: string; errorMessage: string }) {
  const [failed, setFailed] = useState(false);
  const handleError = useCallback(() => setFailed(true), []);
  if (failed) return <FilePanelError message={errorMessage} />;
  return <ZoomableImage uri={uri} testID="image-file-preview" onError={handleError} />;
}

function FilePanelError({ message }: { message: string }) {
  return (
    <View style={styles.centerState}>
      <Text style={styles.errorText}>{message}</Text>
    </View>
  );
}

const components = {
  "builtin:pdf": PdfPanel,
  "builtin:markdown": MarkdownPanel,
  "builtin:html": HtmlPanel,
  "builtin:image": ImagePanel,
  "builtin:source": SourcePanel,
};

export function BuiltinFilePanelView({
  panel,
  ...props
}: BuiltinFilePanelProps & { panel: RenderingFilePanel | SourceFilePanel }) {
  const Component = components[panel.id];
  return <Component {...props} />;
}

const styles = StyleSheet.create((theme) => ({
  container: { flex: 1, minHeight: 0 },
  centerState: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  errorText: {
    color: theme.colors.destructive,
    fontSize: theme.fontSize.base,
    textAlign: "center",
  },
}));
