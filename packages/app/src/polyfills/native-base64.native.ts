import { getNativeBase64Decoder, getNativeBase64Encoder } from "../../modules/paseo-compression";

let fastUpload = false;
export function hasNativeUploadEncoder(): boolean {
  return fastUpload;
}

const NATIVE_DECODE_MIN_CHARS = 1024;

export interface Base64JsModule {
  fromByteArray?: (input: Uint8Array) => string;
  toByteArray: (b64: string) => Uint8Array;
}

export function installNativeBase64IntoModule(
  target: Base64JsModule,
  decodeNative: (input: string) => Uint8Array,
  encodeNative?: ((input: Uint8Array) => string) | null,
): void {
  const encodeJs = target.fromByteArray;
  if (encodeNative && encodeJs) {
    // Keep synchronous work bounded to ordinary file transfer frames.
    target.fromByteArray = (bytes) => {
      if (!(bytes instanceof Uint8Array) || bytes.length < 1024 || bytes.length > 513 * 1024)
        return encodeJs(bytes);
      try {
        const exact =
          bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
            ? bytes
            : bytes.slice();
        return encodeNative(exact);
      } catch {
        return encodeJs(bytes);
      }
    };
  }
  const fallback = target.toByteArray;
  target.toByteArray = function nativeAcceleratedToByteArray(b64: string): Uint8Array {
    if (b64.length < NATIVE_DECODE_MIN_CHARS) {
      return fallback(b64);
    }
    try {
      const decoded = decodeNative(b64);
      if (decoded.byteOffset !== 0 || decoded.byteLength !== decoded.buffer.byteLength) {
        return decoded.slice();
      }
      return decoded;
    } catch {
      return fallback(b64);
    }
  };
}

/**
 * Accelerates React Native's WebSocket binary frame decoding (`WebSocket.js` -> `base64-js`)
 * using the native Base64 decoder in `PaseoCompression` for large frames (>= 1 KiB).
 * Falls back cleanly to pure JS when the native method is absent (e.g. older dev clients).
 */
export function polyfillNativeBase64(): void {
  const decodeNative = getNativeBase64Decoder();
  // COMPAT(nativeBase64Decoder): added in v0.20.4, remove after 2027-06-01.
  if (!decodeNative) {
    return;
  }
  try {
    // oxlint-disable-next-line @typescript-eslint/no-require-imports -- Patch CJS export shared with RN WebSocket.js.
    const base64Module = require("base64-js") as Base64JsModule;
    if (typeof base64Module?.toByteArray === "function") {
      const encoder = getNativeBase64Encoder();
      installNativeBase64IntoModule(base64Module, decodeNative, encoder);
      fastUpload = !!encoder && typeof base64Module.fromByteArray === "function";
    }
  } catch {
    // Keep pure-JS base64-js when module lookup is unavailable.
  }
}
