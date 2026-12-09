import { shallowRef } from 'vue';

// The one full-size image view: a click on any attached image — the task form's strip, a
// chat composer's pending files, a sent message, the task brief — opens it here:
//
//   viewImage(srcs, index);
//
// `srcs` is every image of that group (data URLs or signed URLs), so ← / → walk through the
// rest without closing. Painted by KImageViewer, mounted once in MainLayout.

export type ImageView = { images: readonly string[]; index: number };

export const imageView = shallowRef<ImageView | null>(null);

export function viewImage(images: readonly string[], index = 0): void {
  if (!images.length) return;
  imageView.value = { images, index: Math.min(Math.max(index, 0), images.length - 1) };
}

export function closeImageView(): void {
  imageView.value = null;
}

// The images among a message's or a composer's files — what a click on one walks through.
export function imageUrls(files: readonly { url?: string | undefined }[]): string[] {
  return files.flatMap((f) => (f.url ? [f.url] : []));
}

// The neighbour `delta` away, wrapping at both ends.
export function stepImageView(delta: number): void {
  const v = imageView.value;
  if (!v || v.images.length < 2) return;
  const n = v.images.length;
  imageView.value = { images: v.images, index: (((v.index + delta) % n) + n) % n };
}
