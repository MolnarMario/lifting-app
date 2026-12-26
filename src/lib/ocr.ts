/**
 * On-device OCR for nutrition labels. Tesseract is pulled in through a dynamic
 * import so its ~6 MB of engine and language data never touch the main bundle —
 * only someone who actually opens the scanner pays for it.
 *
 * Cleaning up the photo first is imaging.ts; this is the engine around it.
 */

import { findPanel, scalePanel } from "./panel.ts";
import type { WordBox } from "./panel.ts";
import { LOCATE_BAND, READ_BAND, WHOLE_BAND, renderForOcr } from "./imaging.ts";
import type { CropRect, Prepared, SizeBand } from "./imaging.ts";
import type { PrepareReply, PrepareRequest } from "./ocr.worker.ts";

type TesseractModule = typeof import("tesseract.js");
type TesseractWorker = Awaited<ReturnType<TesseractModule["createWorker"]>>;

/** Romanian first, English alongside it for labels read while travelling. */
const LANGUAGES = "ron+eng";

/**
 * Engine and language data come from jsDelivr by default. Only the first scan
 * pays for them: tesseract keeps the language data in IndexedDB and the browser
 * caches the wasm, so later scans work with no connection.
 *
 * `npm run fetch-ocr-assets` writes the same files into public/ — about 13 MB,
 * since covering every device means shipping three builds of the core. Flip this
 * to true afterwards to make even the first scan network-free.
 */
const LOCAL_ASSETS: boolean = false;

export interface OcrProgress {
  /** Tesseract's own stage name, e.g. "loading language traineddata". */
  status: string;
  /** 0..1 within the current stage. */
  progress: number;
  /** Which of the two passes this is, so the bar can explain itself restarting. */
  phase: OcrPhase;
}

export type OcrPhase = "locating" | "reading";

export interface OcrResult {
  text: string;
  /** Tesseract's page confidence, 0..100. Low values mean the photo was poor. */
  confidence: number;
  /** Whether the table was located and read from a crop, or the whole frame was read. */
  cropped: boolean;
}

// --- the photo ----------------------------------------------------------------

// Phone cameras record orientation in EXIF rather than rotating the pixels;
// without this a portrait photo reaches tesseract lying on its side.
const decode = (image: Blob) => createImageBitmap(image, { imageOrientation: "from-image" });

/** A photo being scanned: decoded once, prepared as often as needed, then closed. */
interface OpenPhoto {
  prepare(crop: CropRect | null, band: SizeBand): Promise<Prepared>;
  close(): void;
}

async function openPhoto(image: Blob): Promise<OpenPhoto> {
  let bitmap: ImageBitmap | null = await decode(image);
  let worker: Worker | null = null;
  // Listening from the start: a worker that cannot load says so only once.
  let fail: (cause: Error) => void = () => undefined;
  const failure = new Promise<never>((_, reject) => (fail = reject));
  failure.catch(() => undefined);

  // Older browsers have workers but no canvas inside them.
  if (typeof Worker !== "undefined" && typeof OffscreenCanvas !== "undefined") {
    try {
      worker = new Worker(new URL("./ocr.worker.ts", import.meta.url), { type: "module" });
      worker.onerror = () => fail(new Error("The image worker failed."));
      const request: PrepareRequest = { type: "photo", bitmap };
      worker.postMessage(request, [bitmap]);
      bitmap = null;
    } catch {
      worker?.terminate();
      worker = null;
    }
  }

  const inWorker = (active: Worker, crop: CropRect | null, band: SizeBand) =>
    new Promise<Prepared>((resolve, reject) => {
      active.onmessage = ({ data }: MessageEvent<PrepareReply>) => {
        if (data.ok) resolve(data.prepared);
        else reject(new Error(data.error));
      };
      const request: PrepareRequest = { type: "prepare", crop, band };
      active.postMessage(request);
    });

  return {
    async prepare(crop, band) {
      if (worker !== null) {
        try {
          return await Promise.race([inWorker(worker, crop, band), failure]);
        } catch {
          // Slower on the page than in a worker, but it still works.
          worker.terminate();
          worker = null;
        }
      }
      bitmap ??= await decode(image);
      return renderForOcr(bitmap, crop, band);
    },
    close() {
      worker?.terminate();
      bitmap?.close();
    },
  };
}

// --- worker ------------------------------------------------------------------

let workerPromise: Promise<TesseractWorker> | null = null;
/** The logger is fixed when the worker is built, so the active listener lives here. */
let listener: ((progress: OcrProgress) => void) | null = null;
/** Likewise the pass in flight, which the logger has no other way to know. */
let phase: OcrPhase = "reading";
/** One worker, one job at a time — concurrent recognitions would interleave. */
let queue: Promise<unknown> = Promise.resolve();
let running = 0;

/** The engine holds on to well over 100 MB, so it is let go once nobody is scanning. */
const IDLE_MS = 90_000;
let idleTimer: ReturnType<typeof setTimeout> | undefined;

function releaseWhenIdle(): void {
  clearTimeout(idleTimer);
  if (running === 0) idleTimer = setTimeout(() => void disposeOcr(), IDLE_MS);
}

function assetPath(folder: string): string {
  return new URL(folder, document.baseURI).href;
}

async function startWorker(): Promise<TesseractWorker> {
  // Page segmentation is set per scan instead, since it depends on whether the
  // photo was cropped to the table.
  const { createWorker } = await import("tesseract.js");

  const worker = await createWorker(LANGUAGES, undefined, {
    ...(LOCAL_ASSETS
      ? {
          workerPath: assetPath("tesseract/worker.min.js"),
          corePath: assetPath("tesseract/"),
          langPath: assetPath("tessdata/"),
        }
      : {}),
    logger: (message) => {
      listener?.({ status: message.status, progress: message.progress, phase });
    },
  });

  await worker.setParameters({
    // Column gaps are what separate the 100 g values from the per-portion ones.
    preserve_interword_spaces: "1",
    // Photos carry no DPI. Declaring one keeps tesseract from guessing badly.
    user_defined_dpi: "300",
  });

  return worker;
}

function getWorker(): Promise<TesseractWorker> {
  if (workerPromise === null) {
    workerPromise = startWorker().catch((error: unknown) => {
      // A failed load must not poison every later attempt — a dropped connection
      // mid-download should be retryable by pressing the button again.
      workerPromise = null;
      throw error;
    });
  }
  return workerPromise;
}

/**
 * Begins loading the engine without recognising anything, so the download can
 * overlap with the user framing their shot rather than following it.
 */
export function warmUpOcr(onProgress?: (progress: OcrProgress) => void): Promise<void> {
  const mine = onProgress ?? null;
  listener = mine;

  // The engine can still be downloading when the user starts a scan. Clearing
  // unconditionally would then drop *their* listener, leaving the progress bar
  // frozen for the rest of a run — so only stand down if nobody took over.
  // Warming up is best-effort either way; a failure resurfaces on the real scan.
  const release = () => {
    if (listener === mine) listener = null;
    releaseWhenIdle();
  };

  return getWorker().then(release, release);
}

/** Flattens tesseract's block/paragraph/line tree down to the words themselves. */
function wordsOf(page: { blocks: unknown }): WordBox[] {
  const blocks = (page.blocks ?? []) as {
    paragraphs?: { lines?: { words?: { text: string; confidence: number; bbox: WordBox["bbox"] }[] }[] }[];
  }[];

  const words: WordBox[] = [];
  for (const block of blocks) {
    for (const paragraph of block.paragraphs ?? []) {
      for (const line of paragraph.lines ?? []) {
        for (const word of line.words ?? []) {
          words.push({ text: word.text, bbox: word.bbox, confidence: word.confidence });
        }
      }
    }
  }
  return words;
}

/**
 * Reads the text off a captured label photo.
 *
 * When the user has not framed the table themselves the photo is read twice:
 * once small and fast purely to find where the table is, then again on a crop of
 * it at real resolution. That second pass is the whole point — a nutrition table
 * in a 12 MP back-of-pack shot arrives around 21 px tall if the frame is read
 * whole, under the ~30 px recognition needs, which is why scanning an uncropped
 * photo used to fail almost every time.
 */
export function recognizeLabel(
  image: Blob,
  options: {
    crop?: CropRect | null;
    onProgress?: (progress: OcrProgress) => void;
    /** Aborting skips a queued scan, and stops a running one at its next step. */
    signal?: AbortSignal;
  } = {},
): Promise<OcrResult> {
  const { signal } = options;
  running++;
  clearTimeout(idleTimer);

  const run = queue.then(async (): Promise<OcrResult> => {
    signal?.throwIfAborted();
    listener = options.onProgress ?? null;
    phase = "reading";
    let photo: OpenPhoto | null = null;
    try {
      const worker = await getWorker();
      const { PSM } = await import("tesseract.js");
      signal?.throwIfAborted();
      photo = await openPhoto(image);

      // A crop the user drew needs no locating; they have already said where the
      // table is, and it deserves the full reading resolution straight away.
      let crop = options.crop ?? null;

      if (crop === null) {
        phase = "locating";
        const scout = await photo.prepare(null, LOCATE_BAND);
        signal?.throwIfAborted();
        await worker.setParameters({ tessedit_pageseg_mode: PSM.AUTO });

        const located = await worker.recognize(scout.blob, {}, { text: false, blocks: true });
        signal?.throwIfAborted();
        const panel = findPanel(wordsOf(located.data), scout.width, scout.height);

        // Boxes come back in the scout's downscaled pixels; the crop has to be
        // taken from the original photo, which is where the detail still is.
        if (panel !== null) {
          crop = scalePanel(
            panel,
            { width: scout.width, height: scout.height },
            { width: scout.naturalWidth, height: scout.naturalHeight },
          );
        }
      }

      // A cropped table really is one uniform block. A whole back panel is not
      // — it is a table sitting among headings, a paragraph of small print and
      // an address, and forcing that into one block is what jumbles the rows
      // and strands a value on the line above its label.
      phase = "reading";
      const prepared = await photo.prepare(crop, crop === null ? WHOLE_BAND : READ_BAND);
      photo.close();
      photo = null;
      signal?.throwIfAborted();
      await worker.setParameters({
        tessedit_pageseg_mode: crop === null ? PSM.AUTO : PSM.SINGLE_BLOCK,
      });

      const { data } = await worker.recognize(prepared.blob, {}, { text: true, blocks: false });
      return { text: data.text, confidence: data.confidence, cropped: crop !== null };
    } finally {
      photo?.close();
      listener = null;
    }
  });

  // The queue must survive a failed job, or one bad scan blocks every later one.
  queue = run
    .catch(() => undefined)
    .then(() => {
      running--;
      releaseWhenIdle();
    });
  return run;
}

/** Releases the worker and its memory. Safe to call when nothing is running. */
export async function disposeOcr(): Promise<void> {
  const pending = workerPromise;
  workerPromise = null;
  if (pending === null) return;

  const worker = await pending.catch(() => null);
  await worker?.terminate();
}
