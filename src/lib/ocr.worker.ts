import { renderForOcr } from "./imaging.ts";
import type { CropRect, Prepared, SizeBand } from "./imaging.ts";

/**
 * Prepares photos off the page's thread, which would otherwise freeze for the
 * length of two passes over ten-odd megapixels. Holds one decoded photo, so
 * finding the table and reading it decode it only once. Terminated after each
 * scan, which is what gives the memory back.
 */

export type PrepareRequest =
  | { type: "photo"; bitmap: ImageBitmap }
  | { type: "prepare"; crop: CropRect | null; band: SizeBand };

export type PrepareReply = { ok: true; prepared: Prepared } | { ok: false; error: string };

const scope = self as unknown as {
  onmessage: (event: MessageEvent<PrepareRequest>) => void;
  postMessage: (reply: PrepareReply) => void;
};

let photo: ImageBitmap | null = null;

scope.onmessage = async ({ data }) => {
  if (data.type === "photo") {
    photo = data.bitmap;
    return;
  }
  try {
    if (photo === null) throw new Error("No photo to prepare.");
    scope.postMessage({ ok: true, prepared: await renderForOcr(photo, data.crop, data.band) });
  } catch (cause) {
    scope.postMessage({ ok: false, error: String(cause) });
  }
};
