import { describe, expect, it, vi } from "vitest";
import { installNativeBase64IntoModule, type Base64JsModule } from "./native-base64.native";

describe("installNativeBase64IntoModule", () => {
  it("keeps small payloads on the JS fallback and accelerates large payloads with native decode", () => {
    const fallback = vi.fn((s: string) => new Uint8Array([s.length & 0xff]));
    const target: Base64JsModule = { toByteArray: fallback };
    const nativeBytes = new Uint8Array([10, 20, 30, 40]);
    const nativeDecode = vi.fn(() => nativeBytes);

    installNativeBase64IntoModule(target, nativeDecode);

    const small = target.toByteArray("AAAA");
    expect(small).toEqual(new Uint8Array([4]));
    expect(fallback).toHaveBeenCalledTimes(1);
    expect(nativeDecode).not.toHaveBeenCalled();

    const largeInput = "A".repeat(2048);
    const large = target.toByteArray(largeInput);
    expect(large).toBe(nativeBytes);
    expect(nativeDecode).toHaveBeenCalledWith(largeInput);
    expect(fallback).toHaveBeenCalledTimes(1);
  });

  it("slices a sub-view so callers reading .buffer get exact byte length", () => {
    const backing = new ArrayBuffer(16);
    const subview = new Uint8Array(backing, 4, 6);
    subview.set([1, 2, 3, 4, 5, 6]);
    const target: Base64JsModule = { toByteArray: () => new Uint8Array() };

    installNativeBase64IntoModule(target, () => subview);

    const result = target.toByteArray("A".repeat(2048));
    expect(result).toEqual(new Uint8Array([1, 2, 3, 4, 5, 6]));
    expect(result.byteOffset).toBe(0);
    expect(result.buffer.byteLength).toBe(6);
  });

  it("falls back to JS decoder when native decoding throws", () => {
    const fallback = vi.fn(() => new Uint8Array([99]));
    const target: Base64JsModule = { toByteArray: fallback };
    installNativeBase64IntoModule(target, () => {
      throw new Error("invalid base64");
    });

    expect(target.toByteArray("A".repeat(2048))).toEqual(new Uint8Array([99]));
    expect(fallback).toHaveBeenCalledTimes(1);
  });
});

it("encodes only the selected frame and falls back outside bounded native calls", () => {
  const fallback = vi.fn(() => "js");
  const target = {
    fromByteArray: fallback as (input: Uint8Array) => string,
    toByteArray: () => new Uint8Array(),
  };
  const encode = vi.fn((data: Uint8Array) => Buffer.from(data.buffer).toString("base64"));
  installNativeBase64IntoModule(target, target.toByteArray, encode);
  const bytes = new Uint8Array(524334).fill(42).subarray(4, 524330);
  expect(target.fromByteArray(bytes)).toBe(Buffer.from(bytes).toString("base64"));
  expect(encode).toHaveBeenCalledOnce();
  expect(target.fromByteArray(new Uint8Array(1023))).toBe("js");
  expect(target.fromByteArray(new Uint8Array(513 * 1024 + 1))).toBe("js");
  encode.mockImplementationOnce(() => {
    throw new Error("unavailable");
  });
  expect(target.fromByteArray(new Uint8Array(1024))).toBe("js");
  expect(fallback).toHaveBeenCalledTimes(3);
});
