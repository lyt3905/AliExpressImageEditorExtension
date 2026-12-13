import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import Konva from 'konva';
import { studioBitmap, studioImageSignature } from '../../services/studio-image';
import { Image as KonvaImage, Layer, Rect, Stage, Text as KonvaText, Transformer } from 'react-konva';
import {
  CANVAS_SIZE,
  MAX_TEXT_WIDTH,
  MIN_TEXT_WIDTH,
  WATERMARK_LAYER_ID,
} from '../../shared/constants';
import type { EditorLayer, ImageLayer, LayerPatch, WatermarkLayer } from '../../shared/types';
import {
  colorChannels,
  glowCacheSignature,
  imageFilterNames,
  konvaBrightness,
  needsFilterPass,
  normalizeImageEffects,
  pictureCacheSignature,
  shadowColorWithOpacity,
} from '../../services/image-effects';
import {
  buildOutlineBitmap,
  outlineCacheKey,
  outlineSpecOf,
  OUTLINE_WORK_MAX,
} from '../../services/alpha-outline';
import { decideDragOwner, pointInsideBox } from '../state/drag-owner';
import { estimateTextHeight } from '../state/editor-reducer';
import { axisScale, splitSignedScale } from '../state/transform';

/** Largest visual size of the canvas preview. The logical canvas stays 800x800. */
export const MAX_PREVIEW_SIZE = 640;
const MIN_PREVIEW_SIZE = 240;
const MIN_LAYER_SIDE = 8;

/** Marks the planner's backdrop plate — scenery, not a subject (see `drag-owner.ts`). */
const PLATE_NAME = 'backdrop-plate';

export interface EditorStageHandle {
  getStage(): Konva.Stage | null;
  /**
   * Visual scale of the preview (`stageSize / 800`).
   *
   * Do NOT feed this into the export as `1 / scale`: that double rounding loses a
   * ulp for a third of the preview sizes and silently produces 799x799 PNGs. The
   * exporter derives its ratio from the stage's own pixel width instead — see
   * `services/exporter.ts`.
   */
  getPreviewScale(): number;
  setChromeVisible(visible: boolean): void;
  /**
   * Paint a rotation onto one layer without dispatching anything.
   *
   * Used by the rotation knob while it is dragged. The preview has to bypass
   * React state: routing it through UPDATE_LAYER would leave the previewed
   * document as `history.present`, and the commit that follows would then push
   * *that* onto the past stack — so undo would restore the angle the user just
   * dialled in and appear to do nothing. This is the same trade the transformer
   * already makes: Konva moves the node live, one COMMIT lands at the end.
   *
   * The selection box needs no extra nudge: Konva's rotation setter fires
   * `rotationChange`, and Konva subscribes the Transformer to that event, so it
   * re-measures on its own.
   */
  setLayerRotation(layerId: string, rotation: number): void;
}

/**
 * One rasterised outline bitmap plus the geometry needed to place it.
 *
 * `workScale` converts the bitmap's padding (in working-bitmap px) into logical
 * canvas px, so a 512px preview bitmap and a full-size export agree on where the
 * rim ends.
 */
interface OutlineBuild {
  canvas: HTMLCanvasElement;
  pad: number;
  workScale: number;
}

export interface EditorStageProps {
  layers: EditorLayer[];
  /**
   * 文档背景色（`#rrggbb`）。预览与导出都用它 —— 导出走的是同一个舞台，
   * 单独再铺一层背景色迟早会和屏幕上不一样。
   */
  background: string;
  /** Only picture layers resolve to images — text never enters this map. */
  imageForLayer: (layer: ImageLayer) => HTMLImageElement | undefined;
  /** Locked watermark frame drawn above every user layer (null = none). */
  watermark: WatermarkLayer | null;
  watermarkImage: HTMLImageElement | undefined;
  /**
   * Layer drawn ABOVE the watermark frame (the auto-added product code).
   *
   * The watermark is a locked frame the seller wants on the composition, but
   * the product code must stay readable on top of it, so this one layer is
   * painted after the watermark instead of with the rest of the stack.
   */
  foregroundLayerId?: string | null;
  selectedLayerId: string | null;
  /**
   * Whether that selection was made by the user (`true`) or by an automatic step
   * such as the planner selecting the hero (`false`) — see `state/drag-owner.ts`.
   */
  selectionIsExplicit: boolean;
  onSelect: (layerId: string | null) => void;
  onEditStart?: () => void;
  onDragEnd: (layerId: string, x: number, y: number) => void;
  onTransformEnd: (layerId: string, patch: LayerPatch) => void;
  handleRef: React.MutableRefObject<EditorStageHandle | null>;
}

export function EditorStage(props: EditorStageProps): JSX.Element {
  const {
    layers,
    background,
    imageForLayer: sourceImageForLayer,
    watermark,
    watermarkImage,
    foregroundLayerId,
    selectedLayerId,
    selectionIsExplicit,
    onSelect,
    onDragEnd,
    onTransformEnd,
    handleRef,
  } = props;

  const processedImages = useRef(new Map<string, { source: HTMLImageElement; key: string; image: HTMLCanvasElement }>());
  function imageForLayer(layer: ImageLayer) {
    const source = sourceImageForLayer(layer);
    const signature = studioImageSignature(layer);
    if (!source || !signature) return source;
    const key = signature + (layer.blurRadius ? `@${layer.scale}` : '');
    const cached = processedImages.current.get(layer.id);
    if (cached?.source === source && cached.key === key) return cached.image;
    const image = studioBitmap(layer, source);
    processedImages.current.set(layer.id, { source, key, image });
    return image;
  }
  useEffect(() => {
    const active = new Set(layers.map(layer => layer.id));
    for (const id of processedImages.current.keys()) if (!active.has(id)) processedImages.current.delete(id);
  }, [layers]);

  const shellRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<Konva.Stage>(null);
  const transformerRef = useRef<Konva.Transformer>(null);
  const [stageSize, setStageSize] = useState(MIN_PREVIEW_SIZE);

  /**
   * Text nodes are measured after paint so their `offsetY` can centre them.
   * Konva.Text height depends on line wrapping, which is only known once the
   * node has been laid out — the first frame uses `estimateTextHeight` instead.
   */
  const textNodesRef = useRef<Map<string, Konva.Text>>(new Map());
  const [textHeights, setTextHeights] = useState<Record<string, number>>({});

  /*
    Picture nodes, by layer id (`glow:<id>` for the glow copy).

    Kept for one reason: Konva only applies pixel filters to a CACHED node, and
    `cache()` is imperative. Everything else about a picture is declarative, so
    this map exists purely to call `cache()` / `clearCache()` at the right time —
    once per change of image or filter settings, not once per render.
  */
  const pictureNodesRef = useRef<Map<string, Konva.Image>>(new Map());
  const pictureCacheRef = useRef<
    Map<string, { image: unknown; filter: string; wants: boolean }>
  >(new Map());

  const registerPicture = useCallback((key: string, node: Konva.Image | null) => {
    if (node) pictureNodesRef.current.set(key, node);
    else pictureNodesRef.current.delete(key);
  }, []);

  /*
    Keep the glow copy glued to its picture **during** a gesture.

    React re-renders on dragend / transformend, and until then the two nodes are
    just two independent Konva nodes: the main picture moves with the pointer and
    the glow stays behind (review 2026-11-03: after `dragmove` the picture sat at
    [400,300] while its glow was still at [300,300]; a live 45° rotation left the
    glow at 0°). Whatever the committed document says afterwards, seeing the halo
    slide off the product mid-drag is a bug.
  */
  const syncGlowWith = useCallback((layerId: string, node: Konva.Image) => {
    const glow = pictureNodesRef.current.get(`glow:${layerId}`);
    if (!glow) return;
    glow.x(node.x());
    glow.y(node.y());
    glow.rotation(node.rotation());
    glow.scaleX(node.scaleX());
    glow.scaleY(node.scaleY());
    glow.offsetX(node.offsetX());
    glow.offsetY(node.offsetY());
    glow.getLayer()?.batchDraw();
  }, []);

  useEffect(() => {
    const nodes = pictureNodesRef.current;
    const caches = pictureCacheRef.current;
    const touched = new Set<string>();
    const sync = (
      key: string,
      node: Konva.Image | undefined,
      image: HTMLImageElement | HTMLCanvasElement | undefined,
      wants: boolean,
      filter: string,
    ) => {
      if (!node || !image) return;
      touched.add(key);
      const previous = caches.get(key);
      if (previous && previous.image === image && previous.filter === filter && previous.wants === wants) {
        return;
      }
      if (wants) node.cache({ pixelRatio: 1 });
      else node.clearCache();
      caches.set(key, { image, filter, wants });
      node.getLayer()?.batchDraw();
    };
    for (const layer of layers) {
      if (layer.kind === 'text' || layer.kind === 'plate') continue;
      const image = imageForLayer(layer);
      const effects = normalizeImageEffects(layer.effects);
      sync(
        layer.id,
        nodes.get(layer.id),
        image,
        needsFilterPass(effects),
        pictureCacheSignature(effects),
      );
      const glowOn = effects.glowOpacity > 0 && (effects.glowRadius > 0 || effects.glowBlur > 0);
      sync(`glow:${layer.id}`, nodes.get(`glow:${layer.id}`), image, glowOn, glowCacheSignature(effects));
    }
    // A deleted layer (or a glow that was switched off) must not keep a cache
    // alive: the node is gone, so the entry would only leak pixel buffers.
    for (const key of [...caches.keys()]) if (!touched.has(key)) caches.delete(key);
  });

  /*
    Alpha outlines (`alpha-outline.ts`) are rasterised, not declarative: they are a
    dilation of the picture's own alpha, which Konva cannot express as attributes.
    So they live in a cache keyed by picture + parameters, built once and reused
    until something that changes pixels changes.

    Building is synchronous (a 512px pass is ~1ms for the distance transform, and
    the canvas readback dominates) and only runs for pictures that ask for a rim, so
    a slider drag re-rasterises one small bitmap per commit rather than per frame.
  */
  const outlineCacheRef = useRef<Map<string, OutlineBuild>>(new Map());
  const [, setOutlineRevision] = useState(0);

  useEffect(() => {
    const cache = outlineCacheRef.current;
    const wanted = new Set<string>();
    let built = false;
    for (const layer of layers) {
      if (layer.kind === 'text' || layer.kind === 'plate') continue;
      const effects = normalizeImageEffects(layer.effects);
      const spec = outlineSpecOf(effects);
      const image = imageForLayer(layer);
      if (!spec || !image) continue;
      const key = outlineCacheKey(`${layer.blobId}|${layer.sourceWidth}x${layer.sourceHeight}|${studioImageSignature(layer)}`, spec);
      wanted.add(key);
      if (cache.has(key)) continue;
      const built2 = buildOutlineBitmap(image, spec, OUTLINE_WORK_MAX);
      if (!built2) continue;
      cache.set(key, {
        canvas: built2.canvas,
        pad: built2.pad,
        workScale: built2.scale * layer.sourceWidth / image.width,
      });
      built = true;
    }
    // Drop entries nobody asks for any more (layer deleted, outline switched off).
    for (const key of [...cache.keys()]) if (!wanted.has(key)) cache.delete(key);
    if (built) setOutlineRevision((value) => value + 1);
  });

  const previewScale = stageSize / CANVAS_SIZE;
  const previewScaleRef = useRef(previewScale);
  previewScaleRef.current = previewScale;

  // Keep the preview square and inside the available space (window resize included).
  useEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const parent = shell.parentElement;

    const measure = () => {
      const box = parent ?? shell;
      const available = Math.min(box.clientWidth - 24, box.clientHeight - 24, MAX_PREVIEW_SIZE);
      const size = Math.max(MIN_PREVIEW_SIZE, Math.floor(available / 2) * 2);
      setStageSize(size);
    };

    measure();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    if (parent) observer.observe(parent);
    return () => observer.disconnect();
  }, []);

  // Keep the measured text heights in sync with what is actually drawn.
  useEffect(() => {
    let changed = false;
    const measured: Record<string, number> = {};
    for (const [id, node] of textNodesRef.current) {
      if (!node) continue;
      const height = node.height();
      if (height <= 0) continue;
      measured[id] = height;
      if (textHeights[id] !== height) changed = true;
    }
    // Re-running with identical measurements must not loop forever.
    if (changed) setTextHeights(measured);
  }, [layers, textHeights]);

  // Attach the transformer imperatively: it needs the Konva node instance.
  useEffect(() => {
    const transformer = transformerRef.current;
    const stage = stageRef.current;
    if (!transformer || !stage) return;
    if (!selectedLayerId) {
      transformer.nodes([]);
      return;
    }
    const node = stage.findOne<Konva.Node>(`#${selectedLayerId}`);
    /*
      Belt and braces, two reasons a node never gets handles: the watermark is
      structurally locked, and a locked picture layer (a brand logo the seller has
      not unlocked yet) may still be selected from the layer panel.
    */
    const selectedLayer = layers.find((layer) => layer.id === selectedLayerId);
    const lockedSelection = Boolean(
      selectedLayer && selectedLayer.kind !== 'text' && selectedLayer.kind !== 'plate'
        ? selectedLayer.locked
        : false,
    );
    const selectable = node && node.name() !== WATERMARK_LAYER_ID && !lockedSelection ? node : null;
    if (selectable) {
      /*
        Text layers get SIDE anchors only: dragging them is a wrap-width change
        (`width`), never a font-size change — so the letters are not stretched,
        the box just gets wider and the text re-wraps. Corner handles stay for
        pictures. `width` is a remembered style field, so the box you drag out
        here is the box the next text layer comes with.
      */
      const isText = selectable.getAttr('text') !== undefined && selectable instanceof Konva.Text;
      transformer.enabledAnchors(
        isText
          ? ['middle-left', 'middle-right']
          : ['top-left', 'top-right', 'bottom-left', 'bottom-right'],
      );
    }
    transformer.nodes(selectable ? [selectable] : []);
    transformer.getLayer()?.batchDraw();
  }, [selectedLayerId, layers, previewScale, watermark]);

  const chromeVisibleRef = useRef(true);

  useEffect(() => {
    handleRef.current = {
      getStage: () => stageRef.current,
      getPreviewScale: () => previewScaleRef.current,
      setChromeVisible: (visible: boolean) => {
        chromeVisibleRef.current = visible;
        const transformer = transformerRef.current;
        if (transformer) transformer.visible(visible);
        const background = stageRef.current?.findOne<Konva.Rect>('.export-background');
        if (background) background.visible(!visible);
        stageRef.current?.batchDraw();
      },
      setLayerRotation: (layerId: string, rotation: number) => {
        const node = stageRef.current?.findOne<Konva.Node>(`#${layerId}`);
        if (!node) return;
        node.rotation(rotation);
        /* 旋钮拖动是实时的，发光副本不能等松手才跟（2026-11-03 复核 R5）。 */
        if (node instanceof Konva.Image) syncGlowWith(layerId, node);
        node.getLayer()?.batchDraw();
      },
    };
    return () => {
      handleRef.current = null;
    };
  }, [handleRef, syncGlowWith]);

  const handleStageMouseDown = useCallback(
    (event: Konva.KonvaEventObject<MouseEvent | TouchEvent>) => {
      if (event.target === event.target.getStage()) onSelect(null);
    },
    [onSelect],
  );

  /** Layer whose drag was taken over by the selection; its dragend is ignored. */
  const suppressDragEndRef = useRef<string | null>(null);

  /**
   * Decide the drag owner for a gesture that just started, and select what is
   * being dragged.
   *
   * Two jobs in one place, because they must not disagree: the transformer and
   * the layer panel have to follow the layer that is actually moving. Dragging a
   * layer without selecting it left the handles on a different layer, which
   * looks like the drag hit the wrong node.
   *
   * The decision itself is pure and lives in `state/drag-owner.ts`; this only
   * gathers the facts Konva knows. Notes on the mechanics, all of them read off
   * `node_modules/konva/lib`:
   *
   * - `node.stopDrag()` flips the element to `stopped` **and then runs the global
   *   `DD._endDragBefore` / `_endDragAfter`**, which fire `dragend` on every
   *   stopped element and drop every element that is not `dragging`. So the taken
   *   over node needs `suppressDragEndRef`, and the selection must be started
   *   *after* `stopDrag()` — otherwise the global end pass would kill it too.
   * - `startDrag()` without an event is fine: `_createDragElement` falls back to
   *   `stage._changedPointerPositions[0]`, and the next `mousemove` fills in the
   *   `pointerId` before `_setDragPosition` needs it.
   * - the containment test is a bounding box, not `intersects()`: `intersects`
   *   repaints the shape into `stage.bufferHitCanvas` and reads a pixel back,
   *   once per gesture start. Konva already skips hit redraws mid-drag
   *   (`Konva.hitOnDragEnabled: false`), so this is the only place it would cost.
   */
  const beginLayerDrag = useCallback(
    (layerId: string, event: Konva.KonvaEventObject<DragEvent>, isBackdrop = false) => {
      const node = event.target;
      const stage = node.getStage();
      const pointer = stage?.getPointerPosition();
      const selected =
        selectedLayerId && selectedLayerId !== layerId
          ? stage?.findOne<Konva.Node>(`#${selectedLayerId}`)
          : undefined;
      const owner = decideDragOwner({
        pressedId: layerId,
        pressedIsBackdrop: isBackdrop,
        selectedId: selectedLayerId,
        pointerInsideSelection: Boolean(
          pointer && selected && pointInsideBox(selected.getClientRect(), pointer),
        ),
        forceSelection: Boolean((event.evt as MouseEvent | undefined)?.altKey),
        selectionIsExplicit,
      });

      if (owner === 'selection' && selected instanceof Konva.Shape) {
        suppressDragEndRef.current = layerId;
        node.stopDrag();
        selected.startDrag();
        return;
      }

      onSelect(layerId);
    },
    [onSelect, selectedLayerId, selectionIsExplicit],
  );

  /**
   * Paint order, front to back: the whole user stack, then the locked
   * watermark, then the foreground layer (product code), then brand logos.
   *
   * Brand logos are painted last on purpose — a logo is a stamp the seller wants
   * on top of everything (product, watermark, code), which is what "和一样水印"
   * asked for. They are still document layers (a locked one can be unlocked and
   * moved), so they are re-ordered here rather than given a separate draw slot.
   */
  type DrawItem = EditorLayer | { watermark: true };
  const watermarkItem: DrawItem = { watermark: true };
  const brandLayers = layers.filter((layer) => layer.kind === 'brand');
  const drawItems: DrawItem[] = [
    ...layers.filter((layer) => layer.id !== foregroundLayerId && layer.kind !== 'brand' && !(layer.kind === 'plate' && layer.canvasBorder)),
    ...(watermark && watermarkImage ? [watermarkItem] : []),
    ...layers.filter((layer) => layer.id === foregroundLayerId),
    ...brandLayers,
    ...layers.filter(layer => layer.kind === 'plate' && layer.canvasBorder),
  ];

  return (
    <div ref={shellRef} className="stage-shell">
      <Stage
        ref={stageRef}
        width={stageSize}
        height={stageSize}
        onMouseDown={handleStageMouseDown}
        onTouchStart={handleStageMouseDown}
        onDragStart={props.onEditStart}
      >
        <Layer scaleX={previewScale} scaleY={previewScale}>
          {/* Switched on only while exporting: the export is always white-background. */}
          {/*
            文档背景：预览时就在最底层铺一块，导出时那层 `export-background` 只是
            把它"提到最上面重画一遍"（导出会隐藏其它非内容节点）。两块用同一个颜色，
            所以屏幕与 PNG 不会有色差。
          */}
          <Rect
            name="document-background"
            x={0}
            y={0}
            width={CANVAS_SIZE}
            height={CANVAS_SIZE}
            fill={background}
            listening={false}
          />
          <Rect
            name="export-background"
            x={0}
            y={0}
            width={CANVAS_SIZE}
            height={CANVAS_SIZE}
            fill={background}
            listening={false}
            visible={false}
          />

          {drawItems.map((item) => {
            /*
              The watermark frame is a draw-order sentinel rather than a layer
              document entry: it is locked (never clickable, never in the undo
              stack) but must sit ABOVE the pictures and BELOW the product code.
            */
            if ('watermark' in item) {
              const frame = watermark;
              if (!frame || !watermarkImage) return null;
              return (
                <KonvaImage
                  key={frame.id}
                  id={frame.id}
                  name={WATERMARK_LAYER_ID}
                  image={watermarkImage}
                  x={frame.x}
                  y={frame.y}
                  offsetX={frame.sourceWidth / 2}
                  offsetY={frame.sourceHeight / 2}
                  scaleX={frame.scale}
                  scaleY={frame.scale}
                  rotation={frame.rotation}
                  listening={false}
                />
              );
            }

            const layer = item;
            if (layer.kind === 'text') {
              /*
                Outline and shadow are drawn in the node's own coordinate space,
                so they scale with the layer exactly like the glyphs do: an
                outline of 4px stays visually proportional when the text is
                blown up to 200%.

                `fillAfterStrokeEnabled` matters — Konva centres the stroke on
                the glyph path, so without it half of the outline paints over
                the fill and the text looks thinner than it did before the
                outline was added.

                `shadowEnabled` is gated on blur/offsets because Konva counts a
                set `shadowColor` alone as "has shadow", which would allocate a
                buffer canvas to draw a completely invisible shadow.

                The transformer box is unaffected: Konva hardcodes
                `skipShadow: true` and honours our `ignoreStroke` when measuring
                the attached node, so neither option inflates the handles.
              */
              const hasShadow =
                layer.shadowBlur > 0 || layer.shadowOffsetX !== 0 || layer.shadowOffsetY !== 0;
              return (
                <KonvaText
                  key={layer.id}
                  id={layer.id}
                  ref={(node) => {
                    if (node) textNodesRef.current.set(layer.id, node);
                    else textNodesRef.current.delete(layer.id);
                  }}
                  text={layer.text}
                  x={layer.x}
                  y={layer.y}
                  width={layer.width}
                  // Offset by half the box so (x, y) stays the centre, exactly like pictures.
                  offsetX={layer.width / 2}
                  offsetY={(textHeights[layer.id] ?? estimateTextHeight(layer)) / 2}
                  fontSize={layer.fontSize}
                  fontFamily={layer.fontFamily}
                  fontStyle={layer.fontStyle}
                  fill={layer.fill}
                  align={layer.align}
                  stroke={layer.stroke}
                  strokeWidth={layer.strokeWidth}
                  fillAfterStrokeEnabled
                  shadowEnabled={hasShadow}
                  shadowColor={layer.shadowColor}
                  shadowBlur={layer.shadowBlur}
                  shadowOffsetX={layer.shadowOffsetX}
                  shadowOffsetY={layer.shadowOffsetY}
                  shadowOpacity={layer.shadowOpacity}
                  scaleX={axisScale(layer, 'x')}
                  scaleY={axisScale(layer, 'y')}
                  rotation={layer.rotation}
                  draggable
                  /*
                    Hit detection for text is only the glyph box, not the whole
                    wrap-width rectangle: a 400px-wide one-line label would
                    otherwise sit on top of the picture below and swallow every
                    click meant for it. `fontSize` approximates one line's
                    height (Konva's default lineHeight = 1).
                  */
                  hitFunc={(context, shape) => {
                    const height = textHeights[layer.id] ?? estimateTextHeight(layer);
                    context.beginPath();
                    context.rect(0, 0, layer.width, height);
                    context.fillStrokeShape(shape);
                  }}
                  onClick={() => onSelect(layer.id)}
                  onTap={() => onSelect(layer.id)}
                  /*
                    WYSIWYG drag: a label is a real object you can grab, so it
                    takes its own drag. It used to hand the gesture to the
                    selected layer whenever the press landed inside that layer —
                    which, after the auto-layout selects the hero, made the whole
                    product-code label impossible to move (the hero slid
                    instead). Alt still gives the gesture to the selection.
                  */
                  onDragStart={(event) => beginLayerDrag(layer.id, event)}
                  onDragEnd={(event) => onDragEnd(layer.id, event.target.x(), event.target.y())}
                  onTransformEnd={(event) => {
                    const node = event.target as Konva.Text;
                    const signedX = node.scaleX();
                    const signedY = node.scaleY();
                    /*
                      Text layers only expose the middle-left / middle-right
                      anchors, so a drag is a WRAP-WIDTH change, not a resize:
                      fold scaleX back into `width` and keep `fontSize` alone.
                      The vertical scale is reset with the horizontal one —
                      a text layer's height follows its wrap, never a drag.

                      Clamped to MIN/MAX_TEXT_WIDTH: the committed patch carries
                      `width`, and `width` is a remembered style field, so an
                      unbounded drag would poison every later text layer.
                    */
                    const newWidth = Math.min(
                      MAX_TEXT_WIDTH,
                      Math.max(MIN_TEXT_WIDTH, Math.round(layer.width * Math.abs(signedX))),
                    );
                    node.width(newWidth);
                    node.scaleX(1);
                    node.scaleY(1);
                    // Keep (x, y) the centre: offsetX tracks half the new width.
                    node.offsetX(newWidth / 2);
                    const { flipX, flipY } = splitSignedScale(signedX, signedY);
                    onTransformEnd(layer.id, {
                      x: node.x(),
                      y: node.y(),
                      width: newWidth,
                      rotation: node.rotation(),
                      flipX,
                      flipY,
                    });
                  }}
                />
              );
            }

            if (layer.kind === 'plate') {
              /*
                A plain filled rectangle: no image, no hit trick. Unlike a cut-out it
                is fully opaque, so the default rectangle hit area is exactly right —
                and it must NOT fall through to `imageForLayer`, which would look up a
                material that does not exist.

                It stays clickable even though it sits behind the product. Making it
                listen only while selected looked like a fix for "拖不动", but it also
                made the plate impossible to pick on the canvas: clicks on the hero's
                transparent margin fell through to the STAGE, which deselects — so the
                canvas selection and the layer panel disagreed.

                `name` marks it as scenery for `beginLayerDrag`: a press on the plate
                that lands inside the selected layer's box moves the selection
                instead. That is the one layer allowed to yield automatically — see
                `state/drag-owner.ts` for why nothing else does.
              */
              return (
                <Rect
                  key={layer.id}
                  id={layer.id}
                  name={PLATE_NAME}
                  listening={!layer.canvasBorder}
                  x={layer.x}
                  y={layer.y}
                  width={layer.width}
                  height={layer.height}
                  // Centre-anchored like every other layer.
                  offsetX={layer.width / 2}
                  offsetY={layer.height / 2}
                  fill={layer.fill}
                  cornerRadius={layer.cornerRadius}
                  stroke={layer.stroke}
                  strokeWidth={layer.strokeWidth}
                  scaleX={axisScale(layer, 'x')}
                  scaleY={axisScale(layer, 'y')}
                  rotation={layer.rotation}
                  draggable
                  onClick={() => onSelect(layer.id)}
                  onTap={() => onSelect(layer.id)}
                  onDragStart={(event) => beginLayerDrag(layer.id, event, true)}
                  onDragEnd={(event) => {
                    if (suppressDragEndRef.current === layer.id) {
                      suppressDragEndRef.current = null;
                      return;
                    }
                    onDragEnd(layer.id, event.target.x(), event.target.y());
                  }}
                  onTransformEnd={(event) => {
                    const node = event.target as Konva.Rect;
                    const signedX = node.scaleX();
                    const signedY = node.scaleY();
                    // Same normalisation as pictures: `scale` stays the source of truth.
                    node.scaleX(1);
                    node.scaleY(1);
                    onTransformEnd(layer.id, {
                      x: node.x(),
                      y: node.y(),
                      ...splitSignedScale(signedX, signedY),
                      rotation: node.rotation(),
                    });
                  }}
                />
              );
            }

            const image = imageForLayer(layer);
            if (!image) return null;
            /*
              A locked picture (a brand logo before it is unlocked) must not react
              to the pointer at all: it is a stamp, and every click on it should go
              to whatever sits under it instead of selecting the logo. The layer
              panel still lists it, which is where the unlock lives.
            */
            const locked = Boolean(layer.locked);
            const effects = normalizeImageEffects(layer.effects);
            const shadowOn =
              effects.shadowOpacity > 0 &&
              (effects.shadowBlur > 0 || effects.shadowOffsetX !== 0 || effects.shadowOffsetY !== 0);
            const glowOn =
              effects.glowOpacity > 0 && (effects.glowRadius > 0 || effects.glowBlur > 0);
            const outlineSpec = outlineSpecOf(effects);
            const outlineBuild =
              outlineSpec
                ? outlineCacheRef.current.get(
                    outlineCacheKey(
                      `${layer.blobId}|${layer.sourceWidth}x${layer.sourceHeight}|${studioImageSignature(layer)}`,
                      outlineSpec,
                    ),
                  )
                : undefined;
            const outlineOn = Boolean(outlineBuild);
            /*
              The filter list is built from what the user actually asked for:
              both Konva filters are unconditional functions, so adding
              Grayscale "just in case" greys out a picture that only wanted to be
              brighter. `imageFilterNames()` is the single place that decides.
            */
            const filterList = imageFilterNames(effects).map((name) =>
              name === 'grayscale' ? Konva.Filters.Grayscale : Konva.Filters.Brighten,
            );
            const tint = colorChannels(effects.glowColor);
            return (
              <Fragment key={layer.id}>
                {/*
                  Glow is a SECOND copy of the same picture, painted underneath:
                  Konva cannot dilate an alpha channel, so the hard rim comes from
                  the copy's own shadow and the soft falloff from its blur. The
                  copy is tinted to one flat colour (Konva's RGB filter multiplies
                  the channels, which keeps the alpha shape and drops the detail) —
                  that is exactly what a glow is: the silhouette, not the photo.
                  It never listens to the pointer; the picture on top still owns
                  every click and drag.
                */}
                {/*
                  真实 Alpha 扩张描边：一张"只画环带 + 外晕"的位图垫在下面。
                  它不是滤镜，所以不走 cache；位图已经包含四周 padding，节点用
                  `width/height + offset` 把内容区对上主体，翻转与旋转靠同一组
                  `scaleX/scaleY/rotation` 表达。
                */}
                {outlineOn && outlineBuild ? (
                  <KonvaImage
                    image={outlineBuild.canvas}
                    x={layer.x}
                    y={layer.y}
                    width={layer.sourceWidth + 2 * outlineBuild.pad * outlineBuild.workScale}
                    height={layer.sourceHeight + 2 * outlineBuild.pad * outlineBuild.workScale}
                    offsetX={layer.sourceWidth / 2 + outlineBuild.pad * outlineBuild.workScale}
                    offsetY={layer.sourceHeight / 2 + outlineBuild.pad * outlineBuild.workScale}
                    scaleX={axisScale(layer, 'x')}
                    scaleY={axisScale(layer, 'y')}
                    rotation={layer.rotation}
                    listening={false}
                  />
                ) : null}
                {glowOn ? (
                  <KonvaImage
                    ref={(node) => registerPicture(`glow:${layer.id}`, node)}
                    image={image}
                    width={layer.sourceWidth}
                    height={layer.sourceHeight}
                    x={layer.x}
                    y={layer.y}
                    offsetX={layer.sourceWidth / 2}
                    offsetY={layer.sourceHeight / 2}
                    scaleX={axisScale(layer, 'x')}
                    scaleY={axisScale(layer, 'y')}
                    rotation={layer.rotation}
                    listening={false}
                    opacity={effects.glowOpacity}
                    filters={[Konva.Filters.RGB]}
                    red={tint.red}
                    green={tint.green}
                    blue={tint.blue}
                    shadowColor={shadowColorWithOpacity(effects.glowColor, effects.glowOpacity)}
                    shadowBlur={effects.glowBlur + effects.glowRadius}
                    shadowOffsetX={0}
                    shadowOffsetY={0}
                    shadowForStrokeEnabled={false}
                  />
                ) : null}
                <KonvaImage
                  ref={(node) => registerPicture(layer.id, node)}
                  id={layer.id}
                  image={image}
                  width={layer.sourceWidth}
                  height={layer.sourceHeight}
                  x={layer.x}
                  y={layer.y}
                  offsetX={layer.sourceWidth / 2}
                  offsetY={layer.sourceHeight / 2}
                  scaleX={axisScale(layer, 'x')}
                  scaleY={axisScale(layer, 'y')}
                  rotation={layer.rotation}
                  opacity={effects.opacity}
                  /*
                    Pixel filters need a cache, and a cache is only valid for the
                    pixels it was built from — the `registerPicture` + effect pair
                    below re-caches when the image or the filter settings change,
                    instead of on every render (a 640px preview re-filtering six
                    pictures per frame is what makes a slider feel broken).
                  */
                  filters={filterList.length > 0 ? filterList : undefined}
                  grayscale={effects.grayscale}
                  /*
                    Konva 9's `Brighten` is an OFFSET: `rgb += brightness * 255`,
                    with 0 as neutral — the same units as our document field, so
                    the value passes straight through. Treating it as a multiplier
                    (0 → 1) blew every picture out to white.
                  */
                  brightness={konvaBrightness(effects)}
                  shadowColor={
                    shadowOn ? shadowColorWithOpacity(effects.shadowColor, effects.shadowOpacity) : undefined
                  }
                  shadowBlur={shadowOn ? effects.shadowBlur : 0}
                  shadowOffsetX={shadowOn ? effects.shadowOffsetX : 0}
                  shadowOffsetY={shadowOn ? effects.shadowOffsetY : 0}
                  shadowForStrokeEnabled={false}
                  listening={!locked}
                  draggable={!locked}
                  /*
                    No `hitFunc`: a picture is grabbable over its whole box, exactly
                    like a plain photo. An alpha-accurate hit area (only the opaque
                    pixels count) sounds nicer and was shipped in 10.3.5 — but for a
                    cut-out with wide transparent margins every grab became a search
                    for a solid pixel, which is why cut-out material felt stuck while
                    ordinary photos dragged fine. One path for both is worth more
                    than the corner case it fixes; to move a layer that is covered by
                    something opaque, select it in the layer panel or hold Alt.
                  */
                  onClick={() => onSelect(layer.id)}
                  onTap={() => onSelect(layer.id)}
                  /*
                    The picture the pointer went down on is the picture that moves.
                    Handing every drag inside the selection to the selection is what
                    made a stack of overlapping pictures untouchable: the top one
                    never moved, the selected one did. Alt is the explicit way to say
                    "the selection, not what I hit".
                  */
                  onDragStart={(event) => beginLayerDrag(layer.id, event)}
                  onDragMove={(event) => syncGlowWith(layer.id, event.target as Konva.Image)}
                  onDragEnd={(event) => {
                    // A drag this layer merely grabbed on behalf of the selection
                    // must not move it or commit a history step.
                    if (suppressDragEndRef.current === layer.id) {
                      suppressDragEndRef.current = null;
                      return;
                    }
                    onDragEnd(layer.id, event.target.x(), event.target.y());
                  }}
                  /* Live rotate/scale from the transformer: same reason as drag. */
                  onTransform={(event) => syncGlowWith(layer.id, event.target as Konva.Image)}
                  onTransformEnd={(event) => {
                    const node = event.target as Konva.Image;
                    const signedX = node.scaleX();
                    const signedY = node.scaleY();
                    // Normalise the node back to scale 1 so `scale` stays the single source of truth.
                    node.scaleX(1);
                    node.scaleY(1);
                    onTransformEnd(layer.id, {
                      x: node.x(),
                      y: node.y(),
                      // The transformer reports a SIGNED scale for a mirrored
                      // layer; the document keeps magnitude and mirror apart.
                      ...splitSignedScale(signedX, signedY),
                      rotation: node.rotation(),
                    });
                  }}
                />
              </Fragment>
            );
          })}

          <Transformer
            onTransformStart={props.onEditStart}
            ref={transformerRef}
            rotateEnabled
            keepRatio
            flipEnabled={false}
            ignoreStroke
            enabledAnchors={['top-left', 'top-right', 'bottom-left', 'bottom-right']}
            anchorSize={10 / previewScale}
            anchorStroke="#1a73e8"
            anchorFill="#ffffff"
            borderStroke="#1a73e8"
            borderStrokeWidth={1.5 / previewScale}
            rotateAnchorOffset={28 / previewScale}
            boundBoxFunc={(oldBox, newBox) => {
              const minimum = MIN_LAYER_SIDE * previewScale;
              if (Math.abs(newBox.width) < minimum || Math.abs(newBox.height) < minimum) return oldBox;
              if (newBox.width < 0 || newBox.height < 0) return oldBox;
              return newBox;
            }}
          />
        </Layer>
      </Stage>
    </div>
  );
}
