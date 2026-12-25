import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { PluginComposer, PluginExportedUserAttachment } from "@getpaseo/plugin/client";
import type { UserComposerAttachment } from "@/attachments/types";
import { persistAttachmentFromBytes, readAttachmentBytes } from "@/attachments/service";
import type { ComposerModel, ComposerState } from "@/composer/model";
import type { InstalledPlugin } from "../types";
import { createPluginResourceAttachment } from "../attachments/model";
import { cloneAndFreeze, ownCopy } from "../freeze";
import { clearCommandCenterFocusRestoreElement } from "@/utils/command-center-focus-restore";

const BASE64_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (a << 16) | (b << 8) | c;
    out += BASE64_CHARS[(triple >> 18) & 63];
    out += BASE64_CHARS[(triple >> 12) & 63];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 63] : "=";
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 63] : "=";
  }
  return out;
}

function base64ToBytes(input: string): Uint8Array {
  const clean = input.replace(/[^A-Za-z0-9+/=]/g, "");
  const pad = clean.endsWith("==") ? 2 : clean.endsWith("=") ? 1 : 0;
  const out = new Uint8Array((clean.length * 3) / 4 - pad);
  let offset = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c1 = BASE64_CHARS.indexOf(clean[i]);
    const c2 = BASE64_CHARS.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === "=" ? 0 : BASE64_CHARS.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === "=" ? 0 : BASE64_CHARS.indexOf(clean[i + 3]);
    const triple = (c1 << 18) | (c2 << 12) | (c3 << 6) | c4;
    if (offset < out.length) out[offset++] = (triple >> 16) & 255;
    if (offset < out.length) out[offset++] = (triple >> 8) & 255;
    if (offset < out.length) out[offset++] = triple & 255;
  }
  return out;
}

function isExportableUserAttachment(attachment: UserComposerAttachment): boolean {
  return (
    attachment.kind === "image" ||
    attachment.kind === "file" ||
    attachment.kind === "workspace_file" ||
    attachment.kind === "agent_attachment"
  );
}

function isPluginAttachment(
  attachment: UserComposerAttachment,
  pluginId: string,
  sourceId: string,
  itemId?: string,
): boolean {
  return (
    attachment.kind === "plugin_resource" &&
    attachment.pluginId === pluginId &&
    attachment.sourceId === sourceId &&
    (itemId === undefined || attachment.item.id === itemId)
  );
}

const handles = new WeakMap<InstalledPlugin, WeakMap<ComposerState, PluginComposer>>();

/**
 * What a plugin sees of a composer. Reads are `state`; every command goes to the model, so the
 * mounted composer, a panel's handle and a Command Center item all reach the same one.
 *
 * A plugin gets one handle for each state of a composer, wherever it reads it from: the item
 * mounted in the composer and `useComposers` by reference hand out the same object, and it
 * changes only when the composer does.
 */
export function toPluginComposer(input: {
  plugin: InstalledPlugin;
  model: ComposerModel;
  state: ComposerState;
}): PluginComposer {
  const { plugin, state } = input;
  let ofPlugin = handles.get(plugin);
  if (!ofPlugin) {
    ofPlugin = new WeakMap();
    handles.set(plugin, ofPlugin);
  }
  let handle = ofPlugin.get(state);
  if (!handle) {
    handle = createPluginComposer(input);
    ofPlugin.set(state, handle);
  }
  return handle;
}

function createPluginComposer(input: {
  plugin: InstalledPlugin;
  model: ComposerModel;
  state: ComposerState;
}): PluginComposer {
  const { plugin, model, state } = input;
  return {
    context: state.context,
    prompt: state.prompt,
    attachments: state.attachments.flatMap((attachment) =>
      attachment.kind === "plugin_resource" && attachment.pluginId === plugin.id
        ? [{ sourceId: attachment.sourceId, item: cloneAndFreeze(attachment.item) }]
        : [],
    ),
    userAttachmentCount: state.attachments.filter(isExportableUserAttachment).length,
    // Provider options are JSON on the wire.
    agent: {
      provider: state.provider,
      model: state.model,
      mode: state.mode,
      thinking: state.thinking,
      options: cloneAndFreeze(state.options as Record<string, JsonValue>),
      metadata: cloneAndFreeze(state.metadata),
    },
    setPrompt: (text) => model.setPrompt(text),
    insertText: (text) => model.insertText(text),
    focus(options) {
      // The Command Center, which may have run this command, gives focus back when it closes.
      clearCommandCenterFocusRestoreElement();
      return model.focus(options);
    },
    submit: () => model.submit(),
    addAttachment({ sourceId, item }) {
      const source = plugin.attachmentSources.find((candidate) => candidate.id === sourceId);
      if (!source) throw new Error(`Unknown attachment source: ${sourceId}`);
      const attachment = createPluginResourceAttachment(
        {
          pluginId: plugin.id,
          sourceId,
          sourceTitle: plugin.i18n.resolve(source.title, plugin.locale),
          sourceIcon: source.icon,
        },
        ownCopy(item),
      );
      model.changeAttachments((current) =>
        current.some((candidate) => isPluginAttachment(candidate, plugin.id, sourceId, item.id))
          ? current
          : [...current, attachment],
      );
    },
    removeAttachment({ sourceId, itemId }) {
      model.changeAttachments((current) =>
        current.filter((candidate) => !isPluginAttachment(candidate, plugin.id, sourceId, itemId)),
      );
    },
    async exportUserAttachments() {
      const exported: PluginExportedUserAttachment[] = [];
      for (const attachment of state.attachments) {
        if (attachment.kind === "image") {
          const bytes = await readAttachmentBytes(attachment.metadata);
          exported.push({
            kind: "image",
            mimeType: attachment.metadata.mimeType,
            fileName: attachment.metadata.fileName ?? null,
            base64: bytesToBase64(bytes),
          });
        } else if (attachment.kind === "file") {
          exported.push({
            kind: "file",
            attachment: cloneAndFreeze(attachment.attachment as unknown as JsonValue),
          });
        } else if (attachment.kind === "workspace_file") {
          exported.push({
            kind: "workspace_file",
            path: attachment.path,
            selection: cloneAndFreeze(attachment.selection as unknown as JsonValue),
          });
        } else if (attachment.kind === "agent_attachment") {
          exported.push({
            kind: "agent_attachment",
            attachment: cloneAndFreeze(attachment.attachment as unknown as JsonValue),
          });
        }
      }
      return exported;
    },
    async replaceUserAttachments(items) {
      const restored: UserComposerAttachment[] = [];
      for (const item of items) {
        if (item.kind === "image") {
          const metadata = await persistAttachmentFromBytes({
            bytes: base64ToBytes(item.base64),
            mimeType: item.mimeType,
            fileName: item.fileName ?? null,
          });
          restored.push({ kind: "image", metadata });
        } else if (item.kind === "file") {
          restored.push({
            kind: "file",
            attachment: ownCopy(item.attachment) as Extract<
              UserComposerAttachment,
              { kind: "file" }
            >["attachment"],
          });
        } else if (item.kind === "workspace_file") {
          restored.push({
            kind: "workspace_file",
            path: item.path,
            selection: ownCopy(item.selection) as Extract<
              UserComposerAttachment,
              { kind: "workspace_file" }
            >["selection"],
          });
        } else if (item.kind === "agent_attachment") {
          restored.push({
            kind: "agent_attachment",
            attachment: ownCopy(item.attachment) as Extract<
              UserComposerAttachment,
              { kind: "agent_attachment" }
            >["attachment"],
          });
        }
      }
      model.changeAttachments((current) => [
        ...current.filter((candidate) => !isExportableUserAttachment(candidate)),
        ...restored,
      ]);
    },
    setProvider: (provider) => model.setProvider(provider),
    setModel: (modelId) => model.setModel(modelId),
    setMode: (modeId) => model.setMode(modeId),
    setThinking: (thinkingOptionId) => model.setThinking(thinkingOptionId),
    setOptions: (patch) => model.setOptions(ownCopy(patch)),
    setMetadata: (patch) => model.setMetadata(ownCopy(patch)),
  };
}
