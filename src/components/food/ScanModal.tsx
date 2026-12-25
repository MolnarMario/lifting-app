import { useEffect, useRef, useState } from "react";
import { Barcode, Camera, ScanLine, X } from "lucide-react";
import { Modal } from "../Modal";
import { SwitchRow } from "../SwitchRow";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import {
  FOOD_CATEGORIES,
  baseUnitFor,
  buildFood,
  toBaseQty,
  toggleUnit,
  unitLabel,
} from "../../lib/food";
import type { Food, FoodCategory, FoodType, QtyUnit } from "../../lib/food";
import { MACRO_KEYS, emptyMacros, parseLabel, per100 } from "../../lib/label";
import type { MacroKey } from "../../lib/label";
import { displayToSource } from "../../lib/imaging";
import type { CropRect } from "../../lib/imaging";
import { recognizeLabel, warmUpOcr } from "../../lib/ocr";
import type { OcrProgress } from "../../lib/ocr";
import { macroDrafts, scanBarcode } from "../../lib/barcode";
import { decimalInput, formatDateLong, todayKey } from "../../lib/format";

interface Props {
  pantry: Food[];
  /** The day a logged portion lands on: the one open in the food tab, not always today. */
  date: string;
  onSave: (food: Food, log: { qty: number; unit: QtyUnit } | null) => void;
  onClose: () => void;
}

type Stage = "capture" | "barcode" | "framing" | "working" | "review";

/** Where the numbers in the review form came from, so the user can judge them. */
type Source = "barcode" | "label" | "manual";

const MACRO_FIELDS: { key: MacroKey; label: string; unit: string }[] = [
  { key: "kcal", label: "Calories", unit: "kcal" },
  { key: "protein", label: "Protein", unit: "g" },
  { key: "carbs", label: "Carbs", unit: "g" },
  { key: "fat", label: "Fat", unit: "g" },
  { key: "fiber", label: "Fiber", unit: "g" },
];

type Draft = Record<MacroKey, string>;

const EMPTY_DRAFT: Draft = { kcal: "", protein: "", carbs: "", fat: "", fiber: "" };

/** Below this, tesseract is telling us the photo was not really legible. */
const LOW_CONFIDENCE = 60;

/** Tesseract's stage names are internal; these are what the user is actually waiting on. */
function describe({ status, phase }: OcrProgress): string {
  if (status.includes("core") || status.includes("initializ")) return "Starting the engine";
  if (status.includes("lang") || status.includes("traineddata")) return "Loading Romanian + English";
  // Recognition runs twice, so the bar fills twice. Naming the passes is what
  // keeps that reading as progress rather than as a stall and a restart.
  if (status.includes("recogniz")) {
    return phase === "locating" ? "Finding the nutrition table" : "Reading the label";
  }
  return "Preparing";
}

interface Drag {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Selection {
  left: number;
  top: number;
  width: number;
  height: number;
}

export function ScanModal({ pantry, date, onSave, onClose }: Props) {
  const dayName = date === todayKey() ? "today" : formatDateLong(date);
  const [stage, setStage] = useState<Stage>("capture");
  const [photo, setPhoto] = useState<{ file: File; url: string } | null>(null);
  const [progress, setProgress] = useState<OcrProgress>({ status: "", progress: 0, phase: "locating" });
  const [error, setError] = useState("");

  const [name, setName] = useState("");
  const [cat, setCat] = useState<FoodCategory>("Other");
  const [type, setType] = useState<FoodType>("solid");
  const [draft, setDraft] = useState<Draft>(EMPTY_DRAFT);
  const [notes, setNotes] = useState<string[]>([]);
  const [source, setSource] = useState<Source>("label");
  /** What the engine actually read. The only way to tell a bad photo from a bad parse. */
  const [rawText, setRawText] = useState("");

  /** The numbers are per serving and nobody knows how big one is. Blocks saving. */
  const [unresolved, setUnresolved] = useState(false);
  const [servingSize, setServingSize] = useState("");
  const [lookUp, setLookUp] = useLocalStorage<boolean>("ironlog.scan.lookup", true);

  const [qty, setQty] = useState("");
  const [qtyUnit, setQtyUnit] = useState<QtyUnit>("g");
  const [logToday, setLogToday] = useState(true);

  const imageRef = useRef<HTMLImageElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  /** The pointer drawing the box right now, and the box it is replacing. */
  const drawing = useRef<{ pointer: number; before: Drag | null } | null>(null);

  /**
   * The lookup or scan in progress. Either can outlast the photo it was for, so
   * starting another, or closing, aborts it, and no aborted run touches the form.
   */
  const run = useRef<AbortController | null>(null);

  function startRun(): AbortSignal {
    run.current?.abort();
    run.current = new AbortController();
    return run.current.signal;
  }

  useEffect(() => () => run.current?.abort(), []);

  // The engine is ~6 MB on the first scan. Fetching it while the user is still
  // taking the photo hides most of that wait.
  useEffect(() => {
    void warmUpOcr();
  }, []);

  // Object URLs outlive the component unless they are handed back. This cleanup
  // runs on every replacement as well as on unmount, so it is the only owner.
  useEffect(() => {
    return () => {
      if (photo) URL.revokeObjectURL(photo.url);
    };
  }, [photo]);

  /** Everything known about a product goes when its photo does, or two products end up in one entry. */
  function clearProduct() {
    setName("");
    setCat("Other");
    setType("solid");
    setDraft(EMPTY_DRAFT);
    setNotes([]);
    setRawText("");
    setUnresolved(false);
    setServingSize("");
    setQty("");
    setQtyUnit("g");
    setError("");
  }

  function pick(file: File) {
    clearProduct();
    setPhoto({ file, url: URL.createObjectURL(file) });
    setDrag(null);

    const signal = startRun();
    if (!lookUp) {
      setStage("framing");
      return;
    }
    // A barcode is exact and names the product too, so it is always worth the
    // second it costs — and with ZXing behind the platform detector, every
    // browser gets the attempt. Everything about it stays best-effort: no
    // barcode in frame, not in the database, offline — all fall through to
    // reading the label.
    setStage("barcode");
    void tryBarcode(file, signal);
  }

  /** No photo, or no luck with one. Numbers already read are kept to be corrected. */
  function enterByHand() {
    startRun();
    setError("");
    setSource("manual");
    setStage("review");
  }

  async function tryBarcode(file: File, signal: AbortSignal) {
    const product = await scanBarcode(file, signal).catch(() => null);
    if (signal.aborted) return;

    if (product === null) {
      setStage("framing");
      return;
    }

    setDraft(macroDrafts(product));
    setType(product.type);
    setCat(product.cat);
    setName(product.name);
    setQtyUnit(baseUnitFor(product.type));
    setSource("barcode");

    const missing = MACRO_KEYS.filter((key) => !product.found[key]);
    setNotes(
      missing.length > 0
        ? [`Open Food Facts had no ${missing.join(", ")} for this product. Add it from the label.`]
        : [],
    );

    setStage("review");
  }

  const selection: Selection | null =
    drag === null
      ? null
      : {
          left: Math.min(drag.x0, drag.x1),
          top: Math.min(drag.y0, drag.y1),
          width: Math.abs(drag.x1 - drag.x0),
          height: Math.abs(drag.y1 - drag.y0),
        };

  function pointIn(event: React.PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    return {
      x: Math.max(0, Math.min(event.clientX - box.left, box.width)),
      y: Math.max(0, Math.min(event.clientY - box.top, box.height)),
    };
  }

  /** The rectangle is drawn in displayed pixels; tesseract needs source pixels. */
  function sourceCrop(): CropRect | null {
    const image = imageRef.current;
    if (image === null || selection === null) return null;

    const box = image.getBoundingClientRect();
    return displayToSource(
      selection,
      { width: image.naturalWidth, height: image.naturalHeight },
      { width: box.width, height: box.height },
    );
  }

  async function scan(crop: CropRect | null) {
    if (photo === null) return;

    const signal = startRun();
    setStage("working");
    setProgress({ status: "", progress: 0, phase: "locating" });
    setError("");

    try {
      const result = await recognizeLabel(photo.file, {
        crop,
        signal,
        onProgress: (next) => {
          if (!signal.aborted) setProgress(next);
        },
      });
      if (signal.aborted) return;

      const parse = parseLabel(result.text);

      const next: Draft = { ...EMPTY_DRAFT };
      for (const key of MACRO_KEYS) {
        // A value that was never read stays blank rather than claiming zero.
        next[key] = parse.found[key] ? String(parse.fields[key]) : "";
      }
      setDraft(next);
      setType(parse.type);

      const missing = MACRO_KEYS.filter((key) => !parse.found[key]);
      setNotes([
        ...parse.warnings,
        ...(missing.length > 0
          ? [`Not found on the label: ${missing.join(", ")}. Fill these in yourself.`]
          : []),
        ...(result.confidence < LOW_CONFIDENCE
          ? ["The photo was hard to read — check every number against the label."]
          : []),
      ]);

      setUnresolved(parse.basis === "serving" && parse.servingSize === null);
      setServingSize("");
      setQtyUnit(baseUnitFor(parse.type));
      setRawText(parse.rawText);
      setSource("label");
      setStage("review");
    } catch (cause) {
      if (signal.aborted) return;
      const reason = cause instanceof Error && cause.message !== "" ? ` (${cause.message})` : "";
      setError(
        navigator.onLine
          ? `The label could not be read${reason}. Try again with more light, or enter the numbers yourself.`
          : "There is no connection, and the scanner has to be downloaded before it works offline. Enter the numbers yourself, or try again once connected.",
      );
      setStage("framing");
    }
  }

  /** Turns the per-serving numbers in the form into per-100 ones. */
  function convertServing() {
    const size = Number(servingSize);
    if (servingSize.trim() === "" || !Number.isFinite(size) || size <= 0) {
      setError("Enter how much one serving weighs.");
      return;
    }
    const values = emptyMacros();
    for (const key of MACRO_KEYS) values[key] = Number(draft[key]) || 0;
    const scaled = per100(values, size);
    setDraft((prev) => {
      const next = { ...prev };
      for (const key of MACRO_KEYS) if (prev[key] !== "") next[key] = String(scaled[key]);
      return next;
    });
    setUnresolved(false);
    setNotes((prev) => [`Converted from a ${servingSize} ${baseUnitFor(type)} serving.`, ...prev.filter((n) => !n.includes("per serving"))]);
    setError("");
  }

  function save() {
    if (unresolved) {
      setError("These numbers are per serving. Say how much a serving is, or enter the per-100 values, before saving.");
      return;
    }

    const result = buildFood({ name, cat, type, ...draft }, pantry);
    if (!result.ok) {
      setError(result.error);
      return;
    }

    const amount = Number(qty);
    const valid = qty.trim() !== "" && Number.isFinite(amount) && amount > 0;
    if (logToday && !valid) {
      setError(`Enter how much you had, or turn off adding it to ${dayName}.`);
      return;
    }

    onSave(result.food, logToday ? { qty: toBaseQty(amount, qtyUnit), unit: qtyUnit } : null);
  }

  return (
    <Modal label="Scan a label" onClose={onClose}>
      <div className="day-modal scan-modal">
        <div className="day-modal-head">
          <div className="day-modal-title">Scan a label</div>
          <button className="day-modal-x" onClick={onClose} aria-label="Close">
            <X aria-hidden="true" />
          </button>
        </div>

        <div className="day-modal-body">
          {stage === "capture" && (
            <>
              <p className="modal-note">
                Photograph the nutrition table — the panel with kcal, grăsimi, glucide and
                proteine. Romanian and English labels both work.
                {lookUp && " Or photograph the barcode, which is quicker still."}
              </p>
              <label className="scan-drop">
                <Camera aria-hidden="true" />
                <span className="t">Take a photo</span>
                <span className="d">or choose one from your device</span>
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={(event) => {
                    const file = event.target.files?.[0];
                    if (file) pick(file);
                  }}
                />
              </label>

              <SwitchRow
                title="Look up barcodes online"
                description={
                  lookUp
                    ? "A barcode in the photo is looked up on openfoodfacts.org, which receives its number. Photos stay on this device."
                    : "Off: barcodes are ignored and only the label is read, on this device."
                }
                checked={lookUp}
                onChange={setLookUp}
              />

              <button className="mc-ub scan-manual" onClick={() => { clearProduct(); setPhoto(null); enterByHand(); }}>
                Enter the numbers yourself
              </button>
            </>
          )}

          {stage === "barcode" && (
            <div className="scan-working">
              <div className="scan-stage">Looking for a barcode</div>
              <div className="scan-bar">
                <div className="scan-fill indeterminate" />
              </div>
              <p className="modal-note">
                If the product is in Open Food Facts this fills everything in at once.
                Otherwise the label gets read instead.
              </p>
            </div>
          )}

          {stage === "framing" && photo !== null && (
            <>
              <p className="modal-note">
                Scan it as it is — the nutrition table gets found and zoomed into
                automatically. If that misses, drag a box around just the table and scan
                again.
              </p>

              <div
                className="scan-frame"
                onPointerDown={(event) => {
                  const point = pointIn(event);
                  if (drawing.current !== null) return;
                  event.currentTarget.setPointerCapture(event.pointerId);
                  drawing.current = { pointer: event.pointerId, before: drag };
                  setDrag({ x0: point.x, y0: point.y, x1: point.x, y1: point.y });
                }}
                onPointerMove={(event) => {
                  if (drawing.current?.pointer !== event.pointerId) return;
                  const point = pointIn(event);
                  setDrag((prev) => (prev === null ? prev : { ...prev, x1: point.x, y1: point.y }));
                }}
                onPointerUp={(event) => {
                  if (drawing.current?.pointer === event.pointerId) drawing.current = null;
                }}
                onPointerCancel={(event) => {
                  // The browser took the gesture over, to scroll say. The box
                  // half-drawn by it is not one the user meant.
                  if (drawing.current?.pointer !== event.pointerId) return;
                  setDrag(drawing.current.before);
                  drawing.current = null;
                }}
              >
                <img ref={imageRef} src={photo.url} alt="The label you photographed" />
                {selection !== null && selection.width > 4 && (
                  <div
                    className="scan-sel"
                    style={{
                      left: selection.left,
                      top: selection.top,
                      width: selection.width,
                      height: selection.height,
                    }}
                  />
                )}
              </div>

              {error !== "" && (
                <p className="hint" role="alert">
                  {error}{" "}
                  <button className="mc-ub" onClick={enterByHand}>
                    Enter them yourself
                  </button>
                </p>
              )}

              <div className="scan-actions">
                <button className="mc-mini" onClick={() => setStage("capture")}>
                  Retake
                </button>
                {selection !== null && selection.width >= 16 && (
                  <button className="mc-mini" onClick={() => setDrag(null)}>
                    Clear box
                  </button>
                )}
                <button className="btn btn-primary" onClick={() => void scan(sourceCrop())}>
                  <ScanLine aria-hidden="true" />
                  {sourceCrop() === null ? "Find the table and scan" : "Scan selection"}
                </button>
              </div>
            </>
          )}

          {stage === "working" && (
            <div className="scan-working">
              <div className="scan-stage">{describe(progress)}</div>
              <div className="scan-bar">
                <div
                  className="scan-fill"
                  style={{ width: `${Math.round(Math.min(1, progress.progress) * 100)}%` }}
                />
              </div>
              <p className="modal-note">
                The first scan downloads the reader and both languages, several megabytes in all.
                Browsers usually keep them, so later scans often work offline.
              </p>
            </div>
          )}

          {stage === "review" && (
            <>
              <p className="modal-note">
                {source === "manual"
                  ? `Enter the numbers from the label, per 100 ${type === "liquid" ? "ml" : "g"}.`
                  : unresolved
                  ? "Read off the label, per serving. Check them, then say how big a serving is."
                  : source === "barcode"
                  ? `From Open Food Facts, per 100 ${type === "liquid" ? "ml" : "g"}. Worth a glance against the pack — the database is crowd-sourced.`
                  : `Read off the label, per 100 ${type === "liquid" ? "ml" : "g"}. Check them, then name it.`}
              </p>

              {source !== "manual" && <div className="scan-src">
                {source === "barcode" ? (
                  <>
                    <Barcode aria-hidden="true" />
                    Barcode
                  </>
                ) : (
                  <>
                    <ScanLine aria-hidden="true" />
                    Label photo
                  </>
                )}
              </div>}

              {notes.length > 0 && (
                <ul className="scan-notes">
                  {notes.map((note) => (
                    <li key={note}>{note}</li>
                  ))}
                </ul>
              )}

              <div className="add-ex-form">
                <div className="field grow">
                  <span className="field-label">Name</span>
                  <input
                    className="text-input"
                    value={name}
                    data-autofocus
                    autoFocus
                    placeholder="What is it?"
                    onChange={(event) => setName(event.target.value)}
                  />
                </div>

                <div className="field shrink">
                  <span className="field-label">Category</span>
                  <select
                    className="lib-select"
                    value={cat}
                    onChange={(event) => setCat(event.target.value as FoodCategory)}
                  >
                    {FOOD_CATEGORIES.map((option) => (
                      <option key={option} value={option}>
                        {option}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="field shrink">
                  <span className="field-label">Measured by</span>
                  <div className="seg subtle">
                    {(["solid", "liquid"] as const).map((option) => (
                      <button
                        key={option}
                        className={type === option ? "seg-opt on" : "seg-opt"}
                        onClick={() => {
                          setType(option);
                          // Otherwise a correction to "liquid" leaves the
                          // quantity still being entered in grams.
                          setQtyUnit(baseUnitFor(option));
                        }}
                      >
                        {option === "solid" ? "g" : "ml"}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="mc-grid2" style={{ marginTop: 12 }}>
                {MACRO_FIELDS.map(({ key, label, unit }) => (
                  <div className={draft[key] === "" ? "field scan-unread" : "field"} key={key}>
                    <span className="field-label">{label}</span>
                    <div className="mc-numwrap">
                      <input
                        className="text-input"
                        inputMode="decimal"
                        placeholder="0"
                        value={draft[key]}
                        aria-label={`${label} per ${unresolved ? "serving" : "100"}`}
                        onChange={(event) => {
                          const next = decimalInput(event.target.value);
                          if (next !== null) setDraft((prev) => ({ ...prev, [key]: next }));
                        }}
                      />
                      <span className="unit">{unit}</span>
                    </div>
                  </div>
                ))}
              </div>

              {unresolved && (
                <div className="scan-serving">
                  <span className="scan-log-label">One serving is</span>
                  <div className="mc-numwrap">
                    <input
                      className="text-input"
                      inputMode="decimal"
                      placeholder="30"
                      value={servingSize}
                      aria-label={`Serving size in ${baseUnitFor(type)}`}
                      onChange={(event) => {
                        const next = decimalInput(event.target.value);
                        if (next !== null) setServingSize(next);
                      }}
                    />
                    <span className="unit">{baseUnitFor(type)}</span>
                  </div>
                  <button className="mc-mini" onClick={convertServing}>
                    Convert to per 100
                  </button>
                  <button
                    className="mc-mini"
                    onClick={() => {
                      setUnresolved(false);
                      setNotes((prev) => prev.filter((n) => !n.includes("per serving")));
                      setError("");
                    }}
                  >
                    The numbers above are per 100
                  </button>
                </div>
              )}

              <div className="scan-log">
                <button
                  type="button"
                  role="switch"
                  aria-checked={logToday}
                  aria-label={`Also add this to ${dayName}`}
                  className={logToday ? "switch on" : "switch"}
                  onClick={() => setLogToday((on) => !on)}
                >
                  <span className="knob" />
                </button>

                <span className="scan-log-label">Also add to {dayName}</span>

                <div className="mc-qty">
                  <input
                    type="text"
                    inputMode="decimal"
                    placeholder="0"
                    aria-label="How much you had"
                    value={qty}
                    disabled={!logToday}
                    onChange={(event) => {
                      const next = decimalInput(event.target.value);
                      if (next !== null) setQty(next);
                    }}
                  />
                  <button
                    type="button"
                    className="mc-uu"
                    title="Switch unit"
                    aria-label={`Unit: ${unitLabel(qtyUnit)}. Switch.`}
                    disabled={!logToday}
                    onClick={() => setQtyUnit((current) => toggleUnit(current, type))}
                  >
                    {unitLabel(qtyUnit)}
                  </button>
                </div>
              </div>

              {error !== "" && (
                <p className="hint" role="alert">
                  {error}
                </p>
              )}

              {source === "label" && rawText.trim() !== "" && (
                <details className="scan-raw">
                  <summary>What the scan read</summary>
                  <pre>{rawText}</pre>
                  <p className="modal-note">
                    Numbers wrong here rather than above means the photo was the problem, not
                    the parsing — usually too far away, so the decimal commas are lost. Fill
                    more of the frame with the table, or drag a box around it.
                  </p>
                </details>
              )}
            </>
          )}
        </div>

        {stage === "review" && (
          <div className="day-modal-foot">
            <button className="btn" onClick={() => setStage(photo === null ? "capture" : "framing")}>
              Back
            </button>
            <button className="btn btn-primary" onClick={save}>
              Add to pantry
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
