/**
 * Turn a `CompositionPlan` into ordinary editor layers.
 *
 * This is the seam that keeps the whole feature cheap: once a plan becomes
 * `EditorLayer[]`, everything downstream already exists — Konva rendering, the
 * transformer, undo/redo, the exporter, 回填到商品页. Nothing in the editor has to
 * learn what a "template" is.
 *
 * It lives under `editor/` rather than `services/composition/` because building a
 * document is editor business; `services/` must not import from `editor/`.
 */

import { ONLY_KITS_TEXT, TEXT_LAYER_DEFAULTS } from '../../shared/constants';
import type { EditorLayer, ImageLayer, PlateLayer, TextLayer } from '../../shared/types';
import { buildText, type CompositionPlan } from '../../services/composition/planner';
import type { LayoutTemplate } from '../../services/composition/types';
import { singleLineValue, type MeasureText } from '../../services/composition/text-fit';
import { createLayerId, createOnlyKitsTextLayer, createPlateLayer, createProductCodeTextLayer } from './editor-reducer';

function toImageLayer(image: CompositionPlan['images'][number]): ImageLayer {
  return {
    id: createLayerId(),
    kind: image.kind,
    materialId: image.materialId,
    blobId: image.blobId,
    sourceWidth: image.sourceWidth * (image.stretch?.x ?? 1),
    sourceHeight: image.sourceHeight * (image.stretch?.y ?? 1),
    ...(image.crop ? { crop: image.crop } : {}),
    ...(image.stretch ? { stretch: image.stretch } : {}),
    ...(image.blurRadius ? { blurRadius: image.blurRadius } : {}),
    ...(image.sceneLighting ? { sceneLighting: true } : {}),
    // The plan already carries centre coordinates (`toLayerPlacement` folded the
    // alpha-trim offset in), which is exactly the layer model's convention.
    x: image.x,
    y: image.y,
    scale: image.scale,
    rotation: 0,
    flipX: false,
    flipY: false,
    // 模板烘焙的效果（描边 / 灰度 / 透明度）在这里落成普通图层属性：应用之后就属于
    // 用户，可以再调、再撤销，模板不再拥有它。不带就是把默认效果，与旧模板一致。
    ...(image.effects ? { effects: image.effects } : {}),
  };
}

function toTextLayer(text: CompositionPlan['texts'][number]): TextLayer {
  return {
    id: createLayerId(),
    kind: 'text',
    text: text.text,
    x: text.x,
    y: text.y,
    width: text.width,
    fontSize: text.fontSize,
    fontFamily: text.fontFamily,
    fill: text.fill,
    fontStyle: text.fontStyle,
    align: text.align,
    scale: 1,
    rotation: 0,
    flipX: false,
    flipY: false,
    // Outline and shadow stay off: the template's `text` rule only speaks about
    // colour and clearance, and inventing an outline would be a design decision
    // taken by the wrong layer of the stack.
    stroke: TEXT_LAYER_DEFAULTS.stroke,
    strokeWidth: TEXT_LAYER_DEFAULTS.strokeWidth,
    shadowColor: TEXT_LAYER_DEFAULTS.shadowColor,
    shadowBlur: TEXT_LAYER_DEFAULTS.shadowBlur,
    shadowOffsetX: TEXT_LAYER_DEFAULTS.shadowOffsetX,
    shadowOffsetY: TEXT_LAYER_DEFAULTS.shadowOffsetY,
    shadowOpacity: TEXT_LAYER_DEFAULTS.shadowOpacity,
  };
}

/** With no available model field, add the editable product code independently of any layout. */
export function templateCodeLayer(code: string, measure: MeasureText, template: LayoutTemplate | null): TextLayer {
  const zone = template?.textZones.find(field => field.role === 'model_code');
  if (!template || !zone) return createProductCodeTextLayer(code);
  const {text} = buildText(zone, code, measure, template.publicSingleLineText);
  if (!text) throw Error('无法生成型号文字');
  return toTextLayer(text);
}

function toPlateLayer(plate: CompositionPlan['plates'][number]): PlateLayer {
  return createPlateLayer({
    width: plate.width,
    height: plate.height,
    fill: plate.fill,
    canvasBorder: plate.canvasBorder,
    cornerRadius: plate.cornerRadius,
    stroke: plate.stroke,
    strokeWidth: plate.strokeWidth,
    x: plate.x,
    y: plate.y,
    scale: 1,
  });
}

/**
 * Paint order comes from `zIndex`, NOT from array order.
 *
 * `layers[0]` is the bottom of the stack, so the array must be sorted ascending.
 * Array.sort is stable, so equal z keeps the push order below: pictures, then
 * plates, then text — which is what makes a plate's own caption land above it even
 * though the caption uses `plateZ + 0.5` rather than a full step.
 */
export function planToLayers(plan: CompositionPlan): EditorLayer[] {
  const entries: Array<{ z: number; layer: EditorLayer }> = [
    ...plan.images.map((image) => ({ z: image.zIndex, layer: toImageLayer(image) as EditorLayer })),
    ...plan.plates.map((plate) => ({ z: plate.zIndex, layer: toPlateLayer(plate) as EditorLayer })),
    ...plan.texts.map((text) => ({ z: text.zIndex, layer: toTextLayer(text) as EditorLayer })),
  ];
  entries.sort((a, b) => a.z - b.z);
  return entries.map((entry) => entry.layer);
}

/**
 * Layers that survive a compose: brand logos, the product-code text and the
 * 「Only Kits」 label.
 *
 * All three are **document layers the seller owns**, not part of the layout: a logo
 * they placed (and possibly unlocked and moved) must not vanish because they
 * pressed 生成主图, and the code text is the same story — it came from the listing
 * title, not from the template. The 「Only Kits」 label is created from that same
 * title by the editor, so 自动排版 losing it would read as "it stopped matching the
 * title".
 *
 * The code is only carried when the plan does not already place it: 「主图 + 包装盒」
 * has a `text_zone`, so its code comes from the plan (position decided by the
 * template). The collage template deliberately has no text zone, and that is
 * exactly the case this function exists for — without it, switching templates
 * makes the code disappear, which reads as "it stopped extracting from the title".
 * The label follows the identical rule, matched by trimmed text, so a template that
 * does place `ONLY_KITS_TEXT` is not duplicated.
 *
 * Order: carried code sits above the plan (it used to be the top-most text), the
 * label directly under it, and both below brand logos, matching `EditorStage`,
 * which paints brand layers last.
 */
export function carriedLayers(
  plan: CompositionPlan,
  existing: readonly EditorLayer[],
  productCode: string | null | undefined,
  measure?: MeasureText,
): EditorLayer[] {
  const code = (productCode ?? '').trim();
  const plannedCode = code ? plan.texts.find(text => text.text.trim() === code ||
    (text.role === 'model_code' && text.text === singleLineValue(code))) : undefined;
  const planHasOnlyKits = plan.texts.some((text) => text.text.trim() === ONLY_KITS_TEXT);
  const logos = existing.filter((layer) => layer.kind === 'brand');
  const codeLayers =
    code === '' || plannedCode
      ? []
      : existing.filter((layer) => layer.kind === 'text' && singleLineValue(layer.text) === singleLineValue(code));
  const plannedCodeLayer = plannedCode ? toTextLayer(plannedCode) : undefined;
  const onlyKitsLayers = planHasOnlyKits
    ? []
    : existing
        .filter((layer): layer is TextLayer => layer.kind === 'text' && layer.text.trim() === ONLY_KITS_TEXT)
        .map((layer) =>
          plannedCodeLayer
            ? { ...createOnlyKitsTextLayer(plannedCodeLayer, undefined, undefined, measure), id: layer.id }
            : layer,
        );
  return [...codeLayers, ...onlyKitsLayers, ...logos];
}
