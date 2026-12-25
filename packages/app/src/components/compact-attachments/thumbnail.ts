import { Image, type ImageRef } from "expo-image";

// Hold only the small native bitmap. No full-size bytes or Base64 enter the JS draft.
const waiting: Array<() => void> = [];
let active = 0;

export function requestThumbnail(uri: string, show: (image: ImageRef) => void): () => void {
  let cancelled = false;
  let current: ImageRef | undefined;
  const start = async () => {
    active++;
    try {
      const image = await Image.loadAsync({ uri }, { maxWidth: 128, maxHeight: 128 });
      if (cancelled || image.width > 128 || image.height > 128) {
        image.release();
        return;
      }
      current = image;
      show(image);
    } catch {
      // A missing or invalid file leaves the placeholder; never retry at full size.
    } finally {
      active--;
      waiting.shift()?.();
    }
  };
  if (active < 2) void start();
  else waiting.push(start);
  return () => {
    cancelled = true;
    const index = waiting.indexOf(start);
    if (index >= 0) waiting.splice(index, 1);
    current?.release();
    current = undefined;
  };
}
