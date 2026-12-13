/** Domain types shared by content script, service worker and editor. */

// ---------------------------------------------------------------- page scanning

export interface ScannedImage {
  /** Stable id derived from the normalised URL. */
  id: string;
  /** 0-based order on the page. */
  index: number;
  /** URL as read from the DOM (`currentSrc || src`). */
  url: string;
  /** URL normalised for dedupe (size/quality suffixes stripped). */
  normalizedUrl: string;
  width: number;
  height: number;
  alt?: string;
  /** Page-provided slot label, e.g. 商品正面图 / 商品背面图. */
  label?: string;
  /**
   * The seller console's own slot number (`data-index` on `.sell-o-image-item`).
   * Scanned slots are sorted by it, so it is the only stable identity a slot
   * has — needed to offer a composed PNG back to the slot it came from.
   */
  slotIndex?: number;
  sourceType: 'main';
}

export interface PageImageAdapter {
  isSupportedPage(): boolean;
  scanMainImages(): ScannedImage[];
}

// ---------------------------------------------------------------- session

export type CutoutStatus = 'idle' | 'queued' | 'uploading' | 'processing' | 'success' | 'failed';

export interface SessionImage {
  id: string;
  index: number;
  /** Id of the original image blob in IndexedDB. */
  blobId: string;
  url: string;
  width: number;
  height: number;
  /**
   * Byte size of the original blob.
   *
   * Only the compose cache reads it: a page-scanned image is identified by its
   * url, but a locally uploaded file has none, so its size is what distinguishes
   * "the same file picked again" from a different photo of the same dimensions.
   */
  bytes?: number;
  /**
   * SHA-256 (hex) of the original bytes — local uploads only.
   *
   * `bytes` alone cannot identify a file: two different pictures can carry the
   * same name, the same byte count and the same pixel size, and then the compose
   * cache would hand one product the other's cut-out. Absent for page-scanned
   * images (their url is already a content address) and for sessions created
   * before 10.22.1.
   */
  digest?: string;
  /** Page-provided slot label, e.g. 商品正面图 / 商品背面图. */
  label?: string;
  /** Seller-console slot number this image was scanned from (see ScannedImage). */
  slotIndex?: number;
  selected: boolean;
  cutoutStatus: CutoutStatus;
  cutoutBlobId?: string;
  cutoutWidth?: number;
  cutoutHeight?: number;
  /**
   * Digest of the ORIGINAL image this cut-out was made from (10.22.3+).
   *
   * A blob id proves the blob exists, not who it belongs to: sessions written before
   * the identity rules were fixed can point at another product's cut-out. Restoring a
   * `success` cut-out therefore requires this to match `digest`; records without it
   * (everything before 10.22.3) are re-cut once instead of reusing a stranger's image.
   */
  cutoutDigest?: string;
  cutoutError?: string;
}

/** Lightweight session metadata kept in `chrome.storage.session`. */
export interface EditorSessionMeta {
  id: string;
  createdAt: number;
  sourceTabId: number;
  sourceUrl: string;
  imageIds: string[];
  /**
   * Product code extracted from the product edit page (URL `productId` or the
   * 「商品编号」 text). Absent when the page carried none — everything reading
   * it must tolerate `undefined`.
   */
  productCode?: string;
  /** Product title from the 标题 input, used for brand keyword matching. */
  productTitle?: string;
  /**
   * The 标题 advertised a kit (`kit` / `kits` as a whole word).
   *
   * Independent of `productCode` on purpose: a title without any code must still
   * carry the flag, because the flag is what makes the editor create the
   * 「Only Kits」 text layer. Absent means "not a kit" — everything reading it
   * must tolerate `undefined`.
   */
  onlyKits?: boolean;
}

/** Full session payload persisted in IndexedDB. */
export interface EditorSessionRecord extends EditorSessionMeta {
  images: SessionImage[];
}

// ---------------------------------------------------------------- editor document

/**
 * Fields every canvas node shares. `x` / `y` are always the node's CENTRE in
 * the 800x800 logical space.
 */
export interface BaseLayer {
  id: string;
  x: number;
  y: number;
  /** Degrees. */
  rotation: number;
  /**
   * Mirror along the vertical axis (left ↔ right).
   *
   * Optional so every document written before mirroring existed stays valid:
   * `undefined` reads as false. A flag beside `scale` rather than a negative
   * `scale` on purpose — Konva's transformer decomposes a resize back into a
   * signed scale, so a negative magnitude there would silently invert every
   * readout in the layer panel.
   */
  flipX?: boolean;
  /** Mirror along the horizontal axis (top ↔ bottom). See `flipX`. */
  flipY?: boolean;
}

/** Payload only picture layers and the watermark frame carry. */
export interface ImagePayload {
  materialId: string;
  blobId: string;
  sourceWidth: number;
  sourceHeight: number;
}

/**
 * Per-picture visual effects (10.22.0).
 *
 * Every field is required: `undefined` would force every reader to re-invent the
 * default, and there are three readers (stage, panel, exporter). A picture layer
 * without `effects` simply behaves like `DEFAULT_IMAGE_EFFECTS`, so documents
 * written before this feature existed stay valid.
 *
 * Units are logical px on the 800x800 canvas (same as every other length in the
 * document) and plain 0–1 factors for the alpha-ish fields.
 */
export interface ImageEffects {
  /** 0–1. 1 = fully opaque. */
  opacity: number;
  /** −1–1. 0 = untouched; +1 = white, −1 = black (Konva `Filters.Brightness`). */
  brightness: number;
  grayscale: boolean;
  shadowColor: string;
  /** Blur radius in logical px; 0 with both offsets at 0 means "no shadow". */
  shadowBlur: number;
  /** 0–1. Folded into the shadow colour's alpha — Konva has no shadow opacity. */
  shadowOpacity: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  glowColor: string;
  /**
   * Hard rim in logical px. Konva cannot dilate an alpha channel, so the rim is
   * approximated by the glow copy's own shadow — see `image-effects.ts`.
   */
  glowRadius: number;
  /** Soft falloff in logical px. */
  glowBlur: number;
  glowOpacity: number;
  /**
   * Alpha outline (`alpha-outline.ts`, 10.23.0): a real band *outside* the
   * subject's silhouette, plus an optional soft halo beyond it.
   *
   * Deliberately separate from `glow*`: the glow is "the picture again with a big
   * shadow", whose hard edge is the silhouette itself. A poster rim has to sit
   * outside that silhouette, which needs a dilation pass — so changing the glow
   * fields must never silently change how an existing document looks.
   */
  outlineColor: string;
  /** Rim thickness in logical px; 0 = no outline (and the old glow stays as it was). */
  outlineWidth: number;
  /** Soft halo beyond the rim, logical px; requires `outlineWidth > 0`. */
  outlineGlow: number;
  /** 0–1, multiplies rim and halo together. */
  outlineOpacity: number;
}

/** A picture on the canvas: an original scan, a cutout result, or a brand logo. */
export interface ImageLayer extends BaseLayer, ImagePayload {
  /** Source-image crop in original pixels. Display dimensions include template stretch. */
  crop?: { x: number; y: number; width: number; height: number };
  stretch?: { x: number; y: number };
  blurRadius?: number;
  sceneLighting?: true;
  kind: 'original' | 'cutout' | 'brand';
  scale: number;
  /** Effects applied to this picture only; absent = `DEFAULT_IMAGE_EFFECTS`. */
  effects?: ImageEffects;
  /**
   * Layer cannot be grabbed, selected or transformed on the canvas.
   *
   * Brand logos arrive locked (a stamp that sits on top of everything and must
   * not be dragged by accident while arranging products); the layer panel offers
   * the unlock. Persisted with the document, so an unlocked logo stays unlocked
   * across a refresh.
   */
  locked?: boolean;
}

/**
 * A text node.
 *
 * It carries no material / blob / source size — it is plain JSON data rendered
 * directly by Konva, so it must never be routed through `imageForLayer`.
 */
export interface TextLayer extends BaseLayer {
  kind: 'text';
  text: string;
  /** Wrap width in logical px. The box grows downwards as lines wrap. */
  width: number;
  fontSize: number;
  fontFamily: string;
  /** CSS colour, e.g. `#000000`. */
  fill: string;
  fontStyle: 'normal' | 'bold';
  align: 'left' | 'center' | 'right';
  scale: number;
  /** Outline colour — only read while `strokeWidth > 0`. */
  stroke: string;
  /** Outline width in logical px; 0 disables the outline entirely. */
  strokeWidth: number;
  shadowColor: string;
  /** Shadow blur in logical px. No shadow is drawn while blur and both offsets are 0. */
  shadowBlur: number;
  shadowOffsetX: number;
  shadowOffsetY: number;
  /** 0–1 (Konva's unit), not 0–100 — the panel shows it as a percentage. */
  shadowOpacity: number;
}

/**
 * The locked watermark frame.
 *
 * NOTE: it is NOT part of `EditorDocument.layers` — it lives in `useWatermark`
 * state instead, so UNDO / REDO / CLEAR structurally cannot remove it. It only
 * reuses the image payload shape so `EditorStage` can draw it like a picture.
 */
export interface WatermarkLayer extends BaseLayer, ImagePayload {
  kind: 'watermark';
  scale: number;
}

/**
 * A filled rounded rectangle — the "衬板" a template falls back to when no package
 * photo exists.
 *
 * It is a real layer (not a painted background) so it can be moved, resized,
 * recoloured or deleted like anything else, and so UNDO works on it. It carries no
 * material and no image, which is why it must never reach `imageForLayer`.
 */
export interface PlateLayer extends BaseLayer {
  canvasBorder?: true;
  stroke?: string;
  strokeWidth?: number;
  kind: 'plate';
  /** Logical px before `scale`. */
  width: number;
  height: number;
  /** CSS colour. */
  fill: string;
  /** Corner radius in logical px; 0 = sharp corners. */
  cornerRadius: number;
  scale: number;
}

export type EditorLayer = ImageLayer | TextLayer | PlateLayer;

/**
 * The fields a layer edit may touch. Identity (`id`), `kind` and the image
 * payload are deliberately absent — they are immutable for a layer's lifetime.
 * The mirror flags ARE patchable: 镜像 flips them in place, exactly like a
 * 90° turn only changes `rotation`.
 */
export interface LayerPatch {
  x?: number;
  y?: number;
  scale?: number;
  rotation?: number;
  flipX?: boolean;
  flipY?: boolean;
  /** Picture layers only: lock / unlock the layer from the layer panel. */
  locked?: boolean;
  /**
   * Picture layers only. Replaced as a whole (never merged field by field) so a
   * panel slider can reset a group to its defaults without sending every field.
   */
  effects?: ImageEffects;
  text?: string;
  width?: number;
  fontSize?: number;
  fontFamily?: string;
  fill?: string;
  fontStyle?: 'normal' | 'bold';
  align?: 'left' | 'center' | 'right';
  stroke?: string;
  strokeWidth?: number;
  shadowColor?: string;
  shadowBlur?: number;
  shadowOffsetX?: number;
  shadowOffsetY?: number;
  shadowOpacity?: number;
}

export interface EditorDocument {
  postProcessing?: import('../services/studio-pixels').PostProcessing;
  layers: EditorLayer[];
  /**
   * Canvas background colour (`#rrggbb`). Absent = white, which is what every
   * document written before 10.23.0 means.
   *
   * A document property rather than an editor setting: it is part of what the
   * user sees and exports, it has to survive undo/redo and a reload, and a poster
   * template must be able to set it. `EditorState.showWhiteBackground` only
   * toggles the on-screen checkerboard.
   */
  background?: string;
}

export type MaterialKind = 'original' | 'cutout' | 'brand';

export interface EditorMaterial {
  id: string;
  imageId: string;
  blobId: string;
  kind: MaterialKind;
  width: number;
  height: number;
  /** Object URL for rendering. */
  url: string;
  label: string;
}

// ---------------------------------------------------------------- watermark

/**
 * A user-configured watermark frame.
 *
 * Several may exist; at most one carries `isDefault`, and that one is applied
 * automatically the next time the editor opens.
 */
export interface WatermarkMeta {
  id: string;
  name: string;
  /** Id of the image blob in IndexedDB (same store as product images). */
  blobId: string;
  width: number;
  height: number;
  isDefault: boolean;
  createdAt: number;
}

// ---------------------------------------------------------------- brand logo

/**
 * A brand in the registry.
 *
 * Two fields, two jobs, no overlap:
 *
 * - `name` is how the brand is *told apart* from the others — the Options page
 *   list, the editor's brand dropdown, the layer name. It never takes part in
 *   title matching. A brand called「魔方」must not be claimed just because a
 *   title happens to contain those two characters.
 * - `keywords` are the only strings matched (case-insensitive, substring)
 *   against the product title to auto-detect the brand. Empty means "never
 *   auto-detected" — the seller picks the brand by hand.
 *
 * There is deliberately no `aliases` field any more: two matching lists for one
 * job made the seller maintain the same word twice. Old entries that still carry
 * `aliases` are read back as extra keywords (see `brand-store.ts`).
 */
export interface BrandMeta {
  id: string;
  /** Display name — distinguishes brands, never used for title matching. */
  name: string;
  /** The only strings matched against the product title. */
  keywords: string[];
  /** Id of the logo image blob in IndexedDB (same store as product images). */
  logoBlobId: string;
  width: number;
  height: number;
  createdAt: number;
  /**
   * Where this entry came from. Missing means `local` — the seller uploaded the
   * logo on the Options page, or the entry predates the catalog.
   *
   * 10.21.0 起这只是一个**来源标注**，不再是一种特权：目录同步会整条覆盖同 id 的条目，
   * 也会删掉与目录品牌同名的本机条目。想长期保留本机改动 → 改进目录。
   */
  source?: 'local' | 'remote';
  /** Slug in `catalog/brands.json` (remote entries only). Stable across syncs. */
  slug?: string;
  /**
   * Content fingerprint of that brand in the catalog. A sync re-downloads only
   * when this differs, which is what keeps the 24h background sync free.
   */
  remoteRev?: string;
}

// ---------------------------------------------------------------- cutout

export interface CutoutResult {
  blob: Blob;
  mimeType: string;
}

export interface CutoutClient {
  cutout(input: Blob): Promise<CutoutResult>;
}

// ---------------------------------------------------------------- messaging payloads

export interface SessionInput {
  sourceTabId: number;
  sourceUrl: string;
  images: SessionImage[];
}

export interface ExportInput {
  /** PNG as a data URL (Blobs are not structured-cloneable over chrome messaging). */
  dataUrl: string;
  filename: string;
}

// ---------------------------------------------------------------- page fill

/**
 * How the composed PNG is put back on the product page.
 *
 * `append` only ever ADDS a slot image. `replace-first` additionally deletes the
 * current first image first, which frees a slot when the product already has all
 * six in use — and, because AliExpress shifts the later images forward, the new
 * image then lands in the last slot rather than at position 1.
 *
 * Either way the composed PNG is never offered as a replacement for a specific
 * existing slot: nothing is swapped in place.
 */
export type PageFillMode = 'append' | 'replace-first';

/** Editor -> service worker. */
export interface PageFillInput {
  sessionId: string;
  /** A user click in a workflow canvas after taking over. */
  manualFill?: boolean;
  /** 800x800 PNG as a data URL, same shape as `ExportInput`. */
  dataUrl: string;
  filename: string;
  /**
   * Delete the product's current FIRST image before uploading, freeing a slot on
   * a product that already uses all six. Destructive: the deleted image is only
   * recoverable by hand, and it is applied without a confirmation step of its own
   * (the editor's checkbox is the confirmation). Off by default at the type level
   * so a caller that forgets it never deletes anything.
   */
  removeFirstImage?: boolean;
}

/** One recorded step of the in-page flow. Mirrors the injected bridge's stages. */
export interface PageFillStageRecord {
  stage: string;
  stageLabel: string;
  status: 'ok' | 'notice' | 'failed';
  message: string;
  /**
   * Milliseconds from the start of the run to this stage being recorded.
   *
   * Without it the only timing available is the run's total, which cannot tell
   * "the upload was slow" apart from "we waited on the confirm button" — the
   * exact ambiguity that makes a slow fill impossible to diagnose.
   * Subtract two adjacent values to get that step's own duration.
   */
  elapsedMs?: number;
  diagnostics?: unknown;
}

/**
 * Service worker -> injected bridge.
 *
 * `openPanel` is false on a cross-frame retry: the upload panel is already open
 * (it just lives in another frame), so clicking the upload button again would
 * close it.
 */
export interface PageFillRequest {
  workflow?: { productId: string; channelId: string; before: string[]; documentId?: string; leaseId?: string };
  dataUrl: string;
  fileMeta: { name: string; type: string; size: number };
  openPanel: boolean;
  /**
   * Delete the first image before doing anything else.
   *
   * Only ever true on the FIRST attempt: a cross-frame retry would delete the
   * second image, since the first one is already gone by then. The orchestrator
   * forces it to false on every retry.
   */
  removeFirstImage: boolean;
  /** Whether the bridge may click the panel's own 「确认上传」. Never the product-level save. */
  confirmUploadClick: boolean;
  panelTimeout: number;
  uploadTimeout: number;
  confirmTimeout: number;
  /** How long to wait for the delete icon, and then for the image to disappear. */
  deleteTimeout: number;
}

/** What the injected bridge answers with. */
export interface PageFillBridgeResult {
  ok: boolean;
  status: 'success' | 'unconfirmed' | 'failed';
  stage: string | null;
  code: string | null;
  message: string;
  stages: PageFillStageRecord[];
  elapsedMs: number;
  frameUrl: string;
  upload: { status: string; confirmed: boolean; strategy: string; criteria: string | null } | null;
  confirmUpload: {
    skipped: boolean;
    clicked: boolean;
    found: boolean;
    panelGone?: boolean;
    panelClosed?: boolean;
    buttonText: string | null;
    /** How long we waited for the button to become clickable. */
    waitedMs?: number;
    /** How long we waited for the panel to close after clicking. */
    panelCloseWaitedMs?: number;
  } | null;
  /**
   * Where the time actually went. Kept separate from `elapsedMs` (which is the
   * whole run) so a slow fill can be attributed to a specific wait.
   */
  timings?: {
    totalMs: number;
    waitUploadMs: number | null;
    waitConfirmButtonMs: number | null;
    waitPanelCloseMs: number | null;
  };
}

/** Service worker -> editor: the bridge result plus which frame it ran in. */
export interface PageFillResult {
  status: PageFillBridgeResult['status'];
  stage: string | null;
  code: string | null;
  message: string;
  stages: PageFillStageRecord[];
  /**
   * Warnings the bridge recorded while still reporting success, e.g. "no empty
   * slot was found, so this may have overwritten an existing image".
   *
   * Kept separate from `message` so the editor can still style a successful run
   * as a success and put the caveat where it will actually be read; folding it
   * into the message risks the user skimming past it.
   */
  warnings: string[];
  elapsedMs: number;
  /** Where the time actually went, forwarded from the bridge. */
  timings?: PageFillBridgeResult['timings'];
  frameId: number;
  frameUrl: string;
  strategy: 'input' | 'drop-zone' | null;
  confirmed: boolean;
}
