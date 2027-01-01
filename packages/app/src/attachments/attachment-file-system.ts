import { File } from "expo-file-system";
import * as FileSystem from "expo-file-system/legacy";

export type AttachmentFileInfo =
  | { exists: true; isDirectory: boolean; size: number | null }
  | { exists: false };

export interface AttachmentFileSystem {
  readonly cacheDirectory: string | null;
  getInfo(uri: string): Promise<AttachmentFileInfo>;
  makeDirectory(uri: string, options: { intermediates: boolean }): Promise<void>;
  writeBase64?(uri: string, base64: string): Promise<void>;
  writeBytes(uri: string, bytes: Uint8Array): Promise<void>;
  movePickerFile?(input: { from: string; to: string }): Promise<boolean>;
  copy(input: { from: string; to: string }): Promise<void>;
  readAsBase64(uri: string): Promise<string>;
  readBytes(uri: string): Promise<Uint8Array>;
  delete(uri: string, options: { idempotent: boolean }): Promise<void>;
  listDirectory(uri: string): Promise<string[]>;
}

export function createExpoAttachmentFileSystem(): AttachmentFileSystem {
  return {
    cacheDirectory: FileSystem.cacheDirectory,
    async getInfo(uri) {
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) {
        return { exists: false };
      }
      const size =
        typeof (info as { size?: number }).size === "number"
          ? (info as { size: number }).size
          : null;
      return { exists: true, isDirectory: info.isDirectory ?? false, size };
    },
    async makeDirectory(uri, options) {
      await FileSystem.makeDirectoryAsync(uri, options);
    },
    async writeBase64(uri, base64) {
      await FileSystem.writeAsStringAsync(uri, base64, {
        encoding: FileSystem.EncodingType.Base64,
      });
    },
    async writeBytes(uri, bytes) {
      new File(uri).write(bytes);
    },
    async movePickerFile({ from, to }) {
      const cache = FileSystem.cacheDirectory;
      if (!cache) return false;
      const prefix = `${cache}ImagePicker/`;
      if (!from.startsWith(prefix) || !/^[a-f0-9-]+\.[a-z0-9]+$/i.test(from.slice(prefix.length)))
        return false;
      try {
        await FileSystem.moveAsync({ from, to });
        return true;
      } catch {
        return false;
      }
    },
    async copy(input) {
      await FileSystem.copyAsync(input);
    },
    readAsBase64(uri) {
      return FileSystem.readAsStringAsync(uri, { encoding: FileSystem.EncodingType.Base64 });
    },
    async readBytes(uri) {
      const file = new File(uri);
      const bytes = await file.bytes();
      if (bytes?.byteLength) return bytes;
      // Synchronous reads return through a different Expo bridge path. Call only when
      // the async read did not return data, and leave Base64 recovery to the caller.
      return file.bytesSync();
    },
    async delete(uri, options) {
      await FileSystem.deleteAsync(uri, options);
    },
    async listDirectory(uri) {
      return await FileSystem.readDirectoryAsync(uri);
    },
  };
}
