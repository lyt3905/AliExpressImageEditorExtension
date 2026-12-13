/**
 * Compose a full composition plan from a template and the bound materials.
 *
 * This is where the two rules meet: `hero_dominance` says how big the subject
 * should be, `package_readability` says how much of the box must survive. They
 * pull in opposite directions, so the plan is produced in two passes —
 *
 *   1. pick the hero zoom that satisfies dominance (see `solve-hero.ts`);
 *   2. if the box ends up too hidden, back the zoom off step by step, re-scoring
 *      every variant at each step, until the box is visible enough.
 *
 * Pass 2 only ever REDUCES the zoom, and never below 1. So the composed result
 * can violate dominance but never silently crops the subject harder to rescue a
 * layout — and every compromise lands in `warnings`.
 *
 * The output is data only: no Konva, no blobs, no DOM. Turning it into layers is
 * the editor's job (`editor/state/compose-emit.ts`), which keeps `services/` free
 * of editor imports.
 */

import type { AlphaProfile } from './alpha';
import { buildStudioPlan } from './studio-plan';
import { nearDuplicate } from './studio-selection';
import { DEFAULT_IMAGE_EFFECTS } from '../../shared/constants';
import type { CloseupSpec } from './types';
import {
  canvasOccupancy,
  coveredFraction,
  occlusionRatio,
  toLayerPlacement,
  zoneIntrusion,
  type CanvasSize,
  type ContentPlacement,
} from './coverage';
import { heroPlacement, solveHero } from './solve-hero';
import { solveBox, type BoxSolution } from './solve-box';
import { FILL_MIN_ZOOM_FACTOR, solveSupportFill } from './solve-fill';
import { arrangeCascade } from './arrange-cascade';
import { fitCanvasFill } from './fit-canvas-fill';
import { measureLayout } from './measure-layout';
import { fitPublicField, fitTextToBox, parseFontStyleSpec, textLayerGeometry, type MeasureText } from './text-fit';
import { round, warning, type CompositionWarning } from './warnings';
import type { HeroDominanceRule, LayoutTemplate, Rect, SlotRole, TemplateSlot, TextZone } from './types';
import type { ImageEffects } from '../../shared/types';

export type MaterialKind = 'cutout' | 'original' | 'brand';

export interface PlannerMaterial {
  sourceId?:string;
  duplicateGroup?:string;
  materialId: string;
  blobId: string;
  kind: MaterialKind;
  profile: AlphaProfile;
  label?: string;
}

export interface PlacedImage {
  crop?: { x:number; y:number; width:number; height:number };
  stretch?: { x:number; y:number };
  blurRadius?: number;
  sceneLighting?: true;
  slotId: string;
  role: SlotRole;
  zIndex: number;
  materialId: string;
  blobId: string;
  kind: MaterialKind;
  sourceWidth: number;
  sourceHeight: number;
  /** Konva node centre. */
  x: number;
  y: number;
  scale: number;
  /** How much of this material stays visible under the layers above it. */
  visibleRatio: number;
  /**
   * Picture effects the template asked for (描边 / 灰度 / 透明度 …).
   *
   * Absent means「默认效果」. The emit step copies this into the layer, so the
   * result is an ordinary editable layer — the template does not own it afterwards.
   */
  effects?: ImageEffects;
  /** `true` = 装饰背景层：画上去，但不当商品算（见 `SlotPurpose`）。 */
  decorative?: boolean;
}

export interface PlacedText {
  zoneId: string;
  role: string;
  zIndex: number;
  text: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
  fontFamily: string;
  fontStyle: 'normal' | 'bold';
  align: 'left' | 'center' | 'right';
  fill: string;
}

/** A filled rounded rect — the "衬板" used when no package photo exists. */
export interface PlacedPlate {
  canvasBorder?: true;
  stroke?: string;
  strokeWidth?: number;
  slotId: string;
  zIndex: number;
  /** Centre, like every other layer. */
  x: number;
  y: number;
  width: number;
  height: number;
  fill: string;
  cornerRadius: number;
}

export interface CompositionPlan {
  postProcessing?: { randomNoise: boolean; randomNoisePercent?: [number,number] };
  templateId: string;
  templateVersion: string;
  canvas: { width: number; height: number; background: string };
  images: PlacedImage[];
  plates: PlacedPlate[];
  texts: PlacedText[];
  warnings: CompositionWarning[];
  diagnostics: {
    branchId?: string;
    variant?: number;
    occupancyMeasure?: 'geometry' | 'alpha';
    heroZoom: number;
    heroNominalZoom: number;
    heroOccupancy: number;
    boxVisibleRatio: number | null;
    boxVariantIndex: number | null;
    boxFallback: 'none' | 'secondary_view' | 'plate' | 'drop';
    /**
     * Occupancy the model asked for vs. what the geometry could deliver, per slot.
     *
     * Only the slots the model sized: a template that carries no `fill` hints keeps
     * its authored zoom and shows up nowhere here.
     */
    fills?: Record<string, { target: number; achieved: number }>;
    /** 整页占位：`union` 是可见内容并集 ÷ 画布，`scaledBy` 是整体缩放的累计系数。 */
    canvasFill?: { union: number; scaledBy: number };
    /**
     * 拼完之后的六个观感数字（`measure-layout.ts`）。只测量、不判断：它存在的意义
     * 是让"这页为什么看着挤"可以被截图对照，而不是让管线自己给自己打分。
     */
    aesthetic?: {
      union: number;
      hierarchy: number;
      margins: { left: number; right: number; top: number; bottom: number };
      minMargin: number;
      occlusion: number;
      cropped: number;
      centroid: { x: number; y: number };
    };
  };
}

export interface PlanRequest {
  variant?: number;
  studioMaterials?: readonly import('./studio-selection').StudioMaterial[];
  slotBindings?: Readonly<Record<string, string>>;
  sceneOriginal?: PlannerMaterial;

  template: LayoutTemplate;
  hero: PlannerMaterial;
  /** The package material, when the binder found one. */
  box?: PlannerMaterial | null;
  /** Extra material for the `secondary_view` fallback rung. */
  secondary?: PlannerMaterial | null;
  /**
   * Materials for the template's remaining picture slots (`secondary` / `accent`
   * slots that declare their own `closeup`).
   *
   * A three-photo collage needs three photos, and which one goes where is a
   * decision the geometry layer cannot make — the binder (or the vision model)
   * hands the answers over as data. A slot with no entry here is simply left
   * empty; that is a warning, never a broken layout.
   */
  supports?: ReadonlyArray<{ slotId: string; material: PlannerMaterial }>;
  /**
   * Target occupancy per picture slot, as a fraction of the canvas (0-1).
   *
   * This is the one part of the layout the vision model is allowed to influence:
   * picking the photos is judgement, and so is "the action pose should read bigger
   * than the back view". Everything else — where the content sits, how it is
   * anchored, what gets clipped — stays the template's call, so the same answer
   * always produces the same picture. Slots missing here keep their authored zoom.
   */
  fills?: Readonly<Record<string, number>>;
  /** Model code for `model_code` text zones; absent = leave the zone empty. */
  modelCode?: string | null;
  /** Injected glyph measurement; required only when a text zone is filled. */
  measure?: MeasureText;
  /** Deterministic variant tie-break, by convention the product code. */
  seed?: string;
  /** Steps used when the box forces the hero zoom down. */
  boxSearchSteps?: number;
}

const DEFAULT_BOX_SEARCH_STEPS = 24;

/** Text sits above the photographs: the code must never be buried under them. */
export const TEXT_Z_INDEX = 1000;

/**
 * Spacing used when `render_order` renumbers the picture layers.
 *
 * Room to spare between neighbours on purpose: a later pass that wants to slip a
 * layer in between (a plate, a shadow copy) still has a number to use instead of
 * renumbering everything.
 */
const Z_INDEX_STEP = 10;

/** Gap between what the model asked for and what was delivered that earns a warning. */
const FILL_REPORT_TOLERANCE = 0.04;

/**
 * How much of a reserved zone a picture may touch before it is called out.
 *
 * Not zero: anti-aliased edges and a one-pixel rounding at the zone border are not
 * "the hero is standing in the footer strip", and a warning that fires on every
 * layout stops being read.
 */
const RESERVED_ZONE_TOLERANCE = 0.02;

/**
 * 只有真"切进去"这么深才算压进保留区（逻辑 px，画布 800 的坐标系）。
 *
 * 6px 的依据：抗锯齿边缘与取整误差在 1–2px 量级，而"主体压到底栏"通常是几十 px。
 * 用深度当第二道判据，是因为面积分数会被细长主体骗过去（20px 宽穿过 88px 高只占 1.45%）。
 */
const RESERVED_ZONE_MIN_INTRUSION_PX = 6;

/** Padding inside a plate before its caption is fitted. */
const PLATE_TEXT_PADDING_RATIO = 0.08;
const PLATE_TEXT_PADDING_MAX = 28;

/**
 * Band the hero solver aims at when the model suggested an occupancy.
 *
 * The template's floor stays a floor: it encodes "below this the product is not
 * recognisable", which is a readability rule, not a composition opinion. Only the
 * preferred band moves — one notch either side of the suggestion — so a model answer
 * nudges the hero size instead of overriding the template's own trade-off.
 */
function dominanceForFill(base: HeroDominanceRule, fill: number): HeroDominanceRule {
  const target = Math.min(0.8, Math.max(base.minCanvasOccupancy, fill));
  return {
    minCanvasOccupancy: base.minCanvasOccupancy,
    targetCanvasOccupancy: [target * 0.95, target * 1.05],
  };
}
const PLATE_TEXT_MIN_FONT = 12;
const PLATE_TEXT_MAX_FONT = 120;
const PLATE_TEXT_MAX_LINES = 3;

/**
 * The plate occupies the variant the hero covers least.
 *
 * A plate is a backdrop, so "which variant" is not about the plate's own
 * proportions (it has none) but about not being buried: with the hero leaning left,
 * picking the left-most variant would hide most of the plate — and its caption
 * along with it. Ties fall back to the first variant, keeping regenerations
 * identical.
 */
function buildPlate(
  slot: TemplateSlot,
  fill: string,
  cornerRadius: number,
  canvas: CanvasSize,
  avoidance: { profile: AlphaProfile; placement: ContentPlacement } | null,
): PlacedPlate | null {
  const variants = slot.variants ?? [];
  if (variants.length === 0) return null;

  let bestIndex = 0;
  let bestCoverage = Number.POSITIVE_INFINITY;
  variants.forEach((variant, index) => {
    const rect: Rect = [
      variant.center[0] - variant.maxSize[0] / 2,
      variant.center[1] - variant.maxSize[1] / 2,
      variant.center[0] + variant.maxSize[0] / 2,
      variant.center[1] + variant.maxSize[1] / 2,
    ];
    const coverage = avoidance
      ? coveredFraction(avoidance.profile, avoidance.placement, rect, canvas)
      : 0;
    // Strictly less: a tie keeps the earlier (authored) variant.
    if (coverage < bestCoverage) {
      bestCoverage = coverage;
      bestIndex = index;
    }
  });

  const variant = variants[bestIndex]!;
  return {
    slotId: slot.id,
    zIndex: slot.zIndex,
    x: variant.center[0],
    y: variant.center[1],
    width: variant.maxSize[0],
    height: variant.maxSize[1],
    fill,
    cornerRadius,
  };
}

/**
 * Caption for a plate that `carries: model_code`.
 *
 * Sits just above its plate (`z + 0.5`) rather than at `TEXT_Z_INDEX`: the code is
 * part of the backdrop, so it must stay where the plate is — floating it above the
 * hero would print a model number on top of the product.
 */
function buildPlateText(
  plate: PlacedPlate,
  modelCode: string,
  template: LayoutTemplate,
  measure: MeasureText | undefined,
): PlacedText | null {
  if (!measure) return null;
  const zone = modelCodeZone(template);
  const style = zone
    ? parseFontStyleSpec(zone.fontStyle)
    : { family: 'serif', weight: 'bold' as const, fill: '#000000' };

  const padding = Math.min(
    PLATE_TEXT_PADDING_MAX,
    Math.min(plate.width, plate.height) * PLATE_TEXT_PADDING_RATIO,
  );
  const width = Math.max(16, plate.width - padding * 2);
  const height = Math.max(16, plate.height - padding * 2);

  const fitCaption = template.publicSingleLineText ? fitPublicField : fitTextToBox;
  const fit = fitCaption({
    text: modelCode,
    maxWidth: width,
    maxHeight: height,
    fontFamily: style.family,
    weight: style.weight,
    maxLines: PLATE_TEXT_MAX_LINES,
    minFontSize: PLATE_TEXT_MIN_FONT,
    maxFontSize: PLATE_TEXT_MAX_FONT,
    measure,
  });

  return {
    zoneId: `${plate.slotId}:plate`,
    role: 'model_code',
    zIndex: plate.zIndex + 0.5,
    text: fit.lines.join('\n'),
    // Centred on the plate, in both axes.
    x: plate.x,
    y: plate.y,
    width,
    fontSize: fit.fontSize,
    fontFamily: style.family,
    fontStyle: style.weight,
    align: 'center',
    fill: style.fill,
  };
}

function findSlot(template: LayoutTemplate, role: SlotRole): TemplateSlot | null {
  return template.slots.find((slot) => slot.role === role) ?? null;
}

function modelCodeZone(template: LayoutTemplate): TextZone | null {
  return template.textZones.find((zone) => zone.role === 'model_code') ?? null;
}

function placedFromMaterial(
  material: PlannerMaterial,
  placement: ContentPlacement,
  slot: TemplateSlot,
): PlacedImage {
  const layer = toLayerPlacement(material.profile, placement);
  return {
    slotId: slot.id,
    role: slot.role,
    zIndex: slot.zIndex,
    materialId: material.materialId,
    blobId: material.blobId,
    kind: material.kind,
    sourceWidth: material.profile.sourceWidth,
    sourceHeight: material.profile.sourceHeight,
    x: layer.x,
    y: layer.y,
    scale: layer.scale,
    visibleRatio: 1,
    ...(slot.effects ? { effects: slot.effects } : {}),
    ...(slot.purpose === 'decorative_background' ? { decorative: true } : {}),
  };
}

/**
 * `fit: cover` —— 把素材铺满视口，多出来的部分由画布裁掉。
 *
 * 与 `heroPlacement` 的差别只有一行：那里按视口的一个维度**装下**整张图
 * （`contain` 语义，特写靠 `zoom` 越界），这里按较大的那个比例**填满**方框 ——
 * 装饰背景要的是一整块颜色/纹理，不是"一张图缩在框里"。
 */
function coverPlacement(profile: AlphaProfile, closeup: CloseupSpec, zoom: number): ContentPlacement {
  const viewportWidth = closeup.viewport[2] - closeup.viewport[0];
  const viewportHeight = closeup.viewport[3] - closeup.viewport[1];
  const fillScale = Math.max(
    viewportWidth / Math.max(1, profile.trim.width),
    viewportHeight / Math.max(1, profile.trim.height),
  );
  const scale = fillScale * zoom;
  return {
    centerX: closeup.centerX,
    // 铺满时纵向居中，裁掉的部分上下均摊；锚在顶部会把内容整个顶到画布外。
    centerY: closeup.viewport[1] + viewportHeight / 2,
    scale,
  };
}

export function buildText(
  zone: TextZone,
  modelCode: string,
  measure: MeasureText | undefined,
  publicSingleLineText: boolean | undefined,
): { text: PlacedText | null; warning: CompositionWarning | null } {
  if (!measure) {
    return { text: null, warning: warning('text_does_not_fit', `文字区 ${zone.id} 需要字形测量，但调用方没有提供，已跳过`) };
  }
  const width = zone.box[2] - zone.box[0];
  const height = zone.box[3] - zone.box[1];
  const style = parseFontStyleSpec(zone.fontStyle);
  const fitField = publicSingleLineText ? fitPublicField : fitTextToBox;
  const fit = fitField({
    text: modelCode,
    maxWidth: width,
    maxHeight: height,
    fontFamily: style.family,
    weight: style.weight,
    maxLines: zone.maxLines,
    minFontSize: 12,
    maxFontSize: 200,
    measure,
  });
  const geometry = textLayerGeometry(zone, fit);
  const placed: PlacedText = {
    zoneId: zone.id,
    role: zone.role,
    zIndex: TEXT_Z_INDEX,
    text: fit.lines.join('\n'),
    x: geometry.x,
    y: geometry.y,
    width: geometry.width,
    fontSize: geometry.fontSize,
    fontFamily: style.family,
    fontStyle: style.weight,
    align: geometry.align,
    fill: style.fill,
  };
  if (!fit.fits) {
    return {
      text: placed,
      warning: warning(
        'text_does_not_fit',
        `「${modelCode}」在 ${zone.id} 里最小字号也放不下，已截断显示`,
        { zoneId: zone.id, minFontSize: fit.fontSize, maxLines: zone.maxLines },
      ),
    };
  }
  return { text: placed, warning: null };
}

export function buildCompositionPlan(request: PlanRequest): CompositionPlan {
  const template = request.template;
  const plan = template.studio ? buildStudioPlan(request, template.studio) : buildEditorPlan(request);
  if (template.canvas.border) {
    const {width, height} = plan.canvas;
    const borderWidth = template.canvas.border.width * width / template.canvas.width;
    plan.plates.push({
      slotId: 'canvas:border', canvasBorder: true, zIndex: Number.MAX_SAFE_INTEGER,
      x: width / 2, y: height / 2, width: width - borderWidth, height: height - borderWidth,
      fill: 'transparent', cornerRadius: 0, stroke: template.canvas.border.color, strokeWidth: borderWidth,
    });
  }
  return plan;
}

function buildEditorPlan(request: PlanRequest): CompositionPlan {
  const {
    template,
    hero,
    box = null,
    secondary = null,
    fills,
    modelCode = null,
    measure,
    seed = '',
    boxSearchSteps = DEFAULT_BOX_SEARCH_STEPS,
  } = request;

  const canvas: CanvasSize = { width: template.canvas.width, height: template.canvas.height };
  const warnings: CompositionWarning[] = [];
  const images: PlacedImage[] = [];
  const plates: PlacedPlate[] = [];
  const texts: PlacedText[] = [];
  /** Model-requested vs. delivered occupancy, per sized slot. */
  const fillReport: Record<string, { target: number; achieved: number }> = {};
  /** Set when the code ended up on a plate instead of in the text zone. */
  let plateCarriesCode = false;

  const heroSlot = findSlot(template, 'hero');
  if (!heroSlot?.closeup) {
    throw new Error(`模板 ${template.id}@${template.version} 缺少 hero 槽位或 closeup 规则`);
  }
  const variant = request.variant ?? 1;
  if (!Number.isInteger(variant) || variant < 1 || variant > 4) throw new Error(template.id+' 候选编号需要为 1–4');
  const authored=heroSlot.closeup;
  const index=variant-1;
  const center=authored.centerX+[0,-.016,.016,.032][index]*canvas.width;
  const closeup = index===0?authored:{...authored,centerX:Math.min(authored.viewport[2],Math.max(authored.viewport[0],center)),zoom:Math.max(1,authored.zoom*(1-.012*index))};
  const heroFill = fills?.[heroSlot.id];

  // ---- pass 1: dominance -------------------------------------------------
  const heroSolution = solveHero({
    profile: hero.profile,
    closeup,
    canvas,
    dominance:
      heroFill === undefined
        ? template.rules.heroDominance
        : dominanceForFill(template.rules.heroDominance, heroFill),
    /*
      A size hint widens the search downward so "the subject should read smaller"
      is reachable at all: `solveHero` otherwise starts at the fitted size and can
      only ever grow. The ceiling stays the template's nominal zoom — raising it
      would cut the product away to satisfy a percentage, which is the trade the
      solver's own comment rejects.
    */
    ...(heroFill === undefined ? {} : { minZoom: Math.min(1, closeup.zoom * FILL_MIN_ZOOM_FACTOR) }),
  });
  warnings.push(...heroSolution.warnings);

  let zoom = heroSolution.zoom;
  let placement = heroSolution.placement;
  let occupancy = heroSolution.occupancy;

  // ---- pass 2: package readability ---------------------------------------
  const boxSlot = findSlot(template, 'box');
  const minVisibleRatio = template.rules.packageReadability.minVisibleRatio;
  const boxMaterial = box ?? null;
  let boxSolution: BoxSolution | null = null;
  let boxFallback: CompositionPlan['diagnostics']['boxFallback'] = 'none';
  let boxSource: PlannerMaterial | null = null;

  const scoreBox = (candidate: PlannerMaterial, heroPlacementNow: ContentPlacement): BoxSolution | null =>
    boxSlot
      ? solveBox({
          profile: candidate.profile,
          variants: boxSlot.variants ?? [],
          canvas,
          minVisibleRatio,
          preferredVariant:request.variant!==undefined?index:undefined,
          hero: { profile: hero.profile, placement: heroPlacementNow },
          seed,
        })
      : null;

  if (boxSlot && boxMaterial) {
    boxSource = boxMaterial;
    boxSolution = scoreBox(boxMaterial, placement);

    // Only now does the hero give ground: step the zoom down and re-score every
    // variant at each step. The top edge stays pinned throughout, so shrinking
    // can never push the subject up into the text zone.
    if (boxSolution && boxSolution.visibleRatio < minVisibleRatio) {
      const steps = Math.max(1, boxSearchSteps);
      let rescued: { zoom: number; placement: ContentPlacement; occupancy: number; box: BoxSolution } | null = null;
      for (let step = 1; step <= steps; step += 1) {
        const candidateZoom = zoom - (zoom - 1) * (step / steps);
        if (candidateZoom < 1) break;
        const candidatePlacement = heroPlacement(hero.profile, closeup, candidateZoom);
        const candidateBox = scoreBox(boxMaterial, candidatePlacement);
        if (!candidateBox) continue;
        if (candidateBox.visibleRatio >= minVisibleRatio) {
          rescued = {
            zoom: candidateZoom,
            placement: candidatePlacement,
            occupancy: canvasOccupancy(hero.profile, candidatePlacement, canvas),
            box: candidateBox,
          };
          break;
        }
      }

      if (rescued) {
        warnings.push(
          warning(
            'hero_zoom_reduced',
            `包装盒可读性要求主体让位：zoom ${round(zoom, 2)} → ${round(rescued.zoom, 2)}，主体占比降到 ${round(rescued.occupancy * 100, 1)}%`,
            {
              from: round(zoom, 2),
              to: round(rescued.zoom, 2),
              occupancy: round(rescued.occupancy),
              visibleRatio: round(rescued.box.visibleRatio),
            },
          ),
        );
        zoom = rescued.zoom;
        placement = rescued.placement;
        occupancy = rescued.occupancy;
        boxSolution = rescued.box;
      }
    }

    if (boxSolution) {
      warnings.push(...boxSolution.warnings);
      const alreadySaid = boxSolution.warnings.some(
        (entry) => entry.code === 'box_visibility_below_min',
      );
      // Already reported by solveBox; this line exists so the plan itself states
      // that the layout is knowingly off-spec rather than looking clean. Skipped when
      // the solver already said it — two identical red lines read like two problems.
      if (boxSolution.visibleRatio < minVisibleRatio && !alreadySaid) {
        warnings.push(
          warning('box_visibility_below_min', `包装盒最终可见 ${round(boxSolution.visibleRatio * 100, 1)}%，低于模板要求`, {
            visibleRatio: round(boxSolution.visibleRatio),
            threshold: minVisibleRatio,
          }),
        );
      }
    }
  } else if (boxSlot) {
    // No package material. Walk the template's fallback ladder; the first rung the
    // caller supplied material for wins.
    for (const fallback of boxSlot.fallbacks ?? []) {
      if (fallback.kind === 'secondary_view') {
        const surrogate = secondary ?? null;
        if (!surrogate || nearDuplicate(surrogate,hero)) continue;
        boxSource = surrogate;
        boxFallback = 'secondary_view';
        boxSolution = scoreBox(surrogate, placement);
        warnings.push(
          warning('box_material_missing', `没有识别到包装盒，已用另一张素材「${surrogate.label ?? surrogate.materialId}」填位`),
        );
        break;
      }
      if (fallback.kind === 'plate') {
        const historicalPlate=template.id==='hero_closeup_package_backdrop' && template.version==='1.4';
        if(fallback.carries==='model_code' && !modelCode && !historicalPlate && boxSlot.fallbacks?.slice(boxSlot.fallbacks.indexOf(fallback)+1).some(r=>r.kind==='drop')) continue;
        boxFallback = 'plate';
        const plate = buildPlate(boxSlot, fallback.fill, fallback.cornerRadius, canvas, {
          profile: hero.profile,
          placement,
        });
        if (!plate) {
          warnings.push(
            warning('box_no_variant', '没有识别到包装盒，模板要求衬板补位但槽位没有坐标，本次右侧留空'),
          );
          break;
        }
        plates.push(plate);
        if (fallback.carries === 'model_code' && modelCode) {
          const caption = buildPlateText(plate, modelCode, template, measure);
          if (caption) {
            texts.push(caption);
            plateCarriesCode = true;
          }
        }
        warnings.push(
          warning(
            'box_material_missing',
            `没有识别到包装盒，已用衬板补位${
              fallback.carries === 'model_code' && modelCode ? '（型号写在衬板上）' : ''
            }`,
          ),
        );
        break;
      }
      if (fallback.kind === 'drop') {
        boxFallback = 'drop';
        warnings.push(warning('box_material_missing', '没有识别到包装盒，按模板兜底规则留空'));
        break;
      }
      // `mirrored_copy` needs layer opacity; skipping it must not look like success.
      warnings.push(warning('box_material_missing', '兜底规则 mirrored_copy 需要图层透明度，暂不支持，已跳过'));
    }
    if (boxFallback === 'none') {
      warnings.push(warning('box_material_missing', '没有识别到包装盒，模板也没有可用的兜底规则'));
    }
  }

  // ---- pass 3: the remaining picture slots --------------------------------
  //
  // These are positioned literally: each slot's own `closeup` says where the
  // photo goes, and there is no solver between the template and the canvas. That
  // is the whole difference between a collage and the hero/package layout — a
  // collage's value is the composition the designer drew, so "solving" it would
  // only invent a different one.
  const renderOrder = template.rules.renderOrder;
  const pictureRank = (slotId: string): number => {
    if (renderOrder) {
      const index = renderOrder.indexOf(slotId);
      return index === -1 ? renderOrder.length : index;
    }
    return template.slots.find((slot) => slot.id === slotId)?.zIndex ?? 0;
  };
  const slotById = new Map(template.slots.map((slot) => [slot.id, slot]));
  /** 装饰背景：画上去，但不算商品（不去重、不参与观感与保留区判定）。 */
  const isDecorative = (slotId: string): boolean =>
    slotById.get(slotId)?.purpose === 'decorative_background';

  const supportSlots = [...template.slots]
    .filter((slot) => slot.role !== 'hero' && slot.role !== 'box' && slot.closeup !== undefined)
    .sort((left, right) => pictureRank(left.id) - pictureRank(right.id));

  /*
    Every picture that made it onto the canvas, together with the material and the
    placement that produced it. Collected first, emitted second: `rules.cascade`
    may still move them (see arrange-cascade.ts), and a plan that emits before
    arranging would have to un-emit.
  */
  const pictures: Array<{
    slotId: string;
    material: PlannerMaterial;
    placement: ContentPlacement;
    rank: number;
    /** Only the collage's support slots carry it: the zoom that produced `placement`. */
    zoom?: number;
  }> = [{ slotId: heroSlot.id, material: hero, placement, rank: pictureRank(heroSlot.id) }];
  if (boxSource && boxSolution && boxSlot) {
    pictures.push({
      slotId: boxSlot.id,
      material: boxSource,
      placement: boxSolution.placement,
      rank: pictureRank(boxSlot.id),
    });
  }

  const usedMaterialIds = new Set([hero.materialId, boxSource?.materialId ?? '']);

  /*
    Hero occupancy is only final now: the box pass above may have stepped the zoom
    down to keep the package readable, and reporting the pre-negotiation number
    would tell the caller the model's request was honoured when it was not.
  */
  if (heroFill !== undefined) {
    fillReport[heroSlot.id] = { target: round(heroFill, 4), achieved: round(occupancy, 4) };
    if (Math.abs(occupancy - heroFill) > FILL_REPORT_TOLERANCE) {
      warnings.push(
        warning(
          'hero_fill_unmet',
          `模型希望主体占画布 ${round(heroFill * 100, 1)}%，实际 ${round(occupancy * 100, 1)}%（受模板的下限与包装盒可读性约束）`,
          { slotId: heroSlot.id, target: round(heroFill, 4), achieved: round(occupancy, 4) },
        ),
      );
    }
  }

  for (const slot of supportSlots) {
    const assignment = request.supports?.find((entry) => entry.slotId === slot.id) ??
      (slot.allowSourceReuse && slot.purpose==='decorative_background'?{slotId:slot.id,material:hero}:undefined);
    if (!assignment) {
      if (slot.required) {
        warnings.push(
          warning('support_slot_empty', `槽位 ${slot.id} 需要一张素材，但没有分到，本次留空`, {
            slotId: slot.id,
          }),
        );
      }
      continue;
    }
    const duplicate = usedMaterialIds.has(assignment.material.materialId) ||
      (template.rules.deduplicateNearImages && pictures.some(p=>!isDecorative(p.slotId) && nearDuplicate(p.material,assignment.material)));
    if (duplicate && !slot.allowSourceReuse) {
      /*
        The same photo twice in one collage reads as a bug, not as a layout —
        unless the slot itself is allowed to reuse it (装饰背景 explicitly asks
        for「实在没有第二张图就用主体自己的」).
      */
      warnings.push(
        warning('support_slot_empty', `槽位 ${slot.id} 分到的素材与其它槽位重复，本次留空`, {
          slotId: slot.id,
          materialId: assignment.material.materialId,
        }),
      );
      continue;
    }
    usedMaterialIds.add(assignment.material.materialId);
    /*
      With a `fill` hint the template's authored zoom becomes a starting point
      instead of the answer: the solver moves the zoom until the content covers the
      requested share of the canvas. Without one, nothing changes — a template that
      never asks the model for sizes stays exactly as authored.
    */
    const fill = fills?.[slot.id];
    const supportPlacement =
      fill === undefined
        ? slot.materialFit === 'cover'
          ? coverPlacement(assignment.material.profile, slot.closeup!, slot.closeup!.zoom)
          : heroPlacement(assignment.material.profile, slot.closeup!, slot.closeup!.zoom)
        : null;
    if (supportPlacement) {
      pictures.push({
        slotId: slot.id,
        material: assignment.material,
        placement: supportPlacement,
        rank: pictureRank(slot.id),
        zoom: slot.closeup!.zoom,
      });
      continue;
    }

    const solved = solveSupportFill({
      profile: assignment.material.profile,
      closeup: slot.closeup!,
      canvas,
      target: fill!,
    });
    fillReport[slot.id] = { target: round(fill!, 4), achieved: round(solved.occupancy, 4) };
    if (solved.clamped) {
      warnings.push(
        warning(
          'support_fill_clamped',
          `图位 ${slot.id} 想要占画布 ${round(fill! * 100, 1)}%，缩放上限只允许到 ${round(solved.occupancy * 100, 1)}%`,
          { slotId: slot.id, target: round(fill!, 4), achieved: round(solved.occupancy, 4) },
        ),
      );
    }
    pictures.push({
      slotId: slot.id,
      material: assignment.material,
      placement: solved.placement,
      rank: pictureRank(slot.id),
      zoom: solved.zoom,
    });
  }

  // ---- pass 3.5: 整体观感（占位区间 + 层级差） ------------------------------
  //
  // Optional and collage-only (`rules.collage.canvas_fill`). Every pass above solves
  // one slot against its own viewport; none of them can see that the page ends up
  // three-quarters full of near-equal shapes. This pass scales ONLY the support
  // slots — the hero's zoom already answered to `hero_dominance` and the package
  // readability rule, and moving it would re-open a negotiation that is finished.
  const canvasFillRule = template.rules.canvasFill;
  let canvasFillReport: { union: number; scaledBy: number } | null = null;
  if (canvasFillRule) {
    const scalable = pictures.filter(
      (picture) => picture.zoom !== undefined && !isDecorative(picture.slotId),
    );
    if (scalable.length > 0) {
      const filled = fitCanvasFill({
        items: scalable.map((picture) => {
          const slot = template.slots.find((candidate) => candidate.id === picture.slotId)!;
          return {
            slotId: picture.slotId,
            profile: picture.material.profile,
            closeup: slot.closeup!,
            zoom: picture.zoom!,
          };
        }),
        fixed: pictures
          .filter((picture) => picture.zoom === undefined)
          .map((picture) => ({
            slotId: picture.slotId,
            profile: picture.material.profile,
            placement: picture.placement,
          })),
        canvas,
        rule: canvasFillRule,
      });
      warnings.push(...filled.warnings);
      for (const result of filled.items) {
        const picture = pictures.find((candidate) => candidate.slotId === result.slotId);
        if (!picture) continue;
        picture.placement = result.placement;
        picture.zoom = result.zoom;
        // The model asked for a size; if this pass moved it, report what actually landed.
        const reported = fillReport[result.slotId];
        if (reported) reported.achieved = round(result.occupancy, 4);
      }
      canvasFillReport = { union: filled.metrics.union, scaledBy: filled.scaledBy };
    }
  }

  // ---- pass 4: 叠图秩序 ---------------------------------------------------
  //
  // Optional, and only the collage template asks for it: 后画的图不许压住先画的图的脸、
  // 最大的那张站中间、四边留白对齐。全部靠平移实现，`maxShift` 之内，绝不缩放。
  const cascade = template.rules.cascade;
  if (cascade) {
    const arranged = arrangeCascade({
      // 装饰背景铺满画布，让它参与"躲脸/居中"只会把整页推歪。
      items: pictures.filter((picture) => !isDecorative(picture.slotId)).map((picture) => ({
        slotId: picture.slotId,
        profile: picture.material.profile,
        placement: picture.placement,
        rank: picture.rank,
      })),
      canvas,
      rule: cascade,
    });
    warnings.push(...arranged.warnings);
    for (const picture of pictures) {
      const moved = arranged.placements.get(picture.slotId);
      if (moved) picture.placement = moved;
    }
  }

  // ---- pass 5: 保留区复查 --------------------------------------------------
  /*
    `reserved_zones` 里写了「hero 不许进底栏」，但校验期只看 `closeup.viewport`，
    而 hero 真正占的宽度/高度由 zoom 决定 —— 放大后的 alpha 完全可能越过画布底边那条
    store footer（10.22.1，审查 P2-7：1000×2000 的主体在 zoom 1.816 时底边到 1142）。
    这里拿最终 placement 与实际 alpha 复查一次，越界就报出来，而不是让字段名不副实。

    判据是"进去了多深"，不是"占了保留区多少面积"（10.22.2）：一根 20px 宽的主体垂直
    穿过 88px 高的底栏只占 1.45% 面积，按面积算会静默放过，而它已经把底栏切断了。
  */
  for (const zone of template.canvas.reservedZones ?? []) {
    for (const picture of pictures) {
      const slot = slotById.get(picture.slotId);
      if (!slot || !zone.avoidFor.includes(slot.role)) continue;
      // 装饰背景是"底布"：底栏与水印本来就叠在它上面，不需要它避开。
      if (isDecorative(slot.id)) continue;
      const { depth, covered } = zoneIntrusion(
        picture.material.profile,
        picture.placement,
        zone.box,
        canvas,
      );
      if (covered <= RESERVED_ZONE_TOLERANCE && depth < RESERVED_ZONE_MIN_INTRUSION_PX) continue;
      warnings.push(
        warning(
          'reserved_zone_overlap',
          `图位 ${slot.id} 压进了保留区「${zone.id}」${round(depth, 1)}px（占该区 ${round(
            covered * 100,
            1,
          )}%），模板要求它避开这里`,
          { slotId: slot.id, zoneId: zone.id, covered: round(covered, 4), depth: round(depth, 2) },
        ),
      );
    }
  }

  // ---- pass 4.5: 叠图之后重新算包装盒可见率 --------------------------------
  /*
    包装盒的可见率是 pass 2 在"还没平移"的几何上算的，而 `cascade` 会把图层整体挪几十 px。
    沿用旧值会让 diagnostics 与画布不符（2026-11-03 复核 R3 的补充意见），所以这里用最终
    placement 与真实 alpha 再算一次。只有数字真的变了（>2%）才覆盖，否则同一次输入会因为
    亚像素差异给出不同的 diagnostics。
  */
  const boxPicture = boxSlot
    ? pictures.find((picture) => picture.slotId === boxSlot.id)
    : undefined;
  const heroPicture = pictures.find((picture) => picture.slotId === heroSlot.id);
  if (boxPicture && heroPicture && boxSolution) {
    const hidden = occlusionRatio(
      { profile: heroPicture.material.profile, placement: heroPicture.placement },
      { profile: boxPicture.material.profile, placement: boxPicture.placement },
      canvas,
    );
    const visibleAfterCascade = round(1 - Math.min(1, Math.max(0, hidden)), 4);
    if (Math.abs(visibleAfterCascade - boxSolution.visibleRatio) > 0.02) {
      boxSolution = { ...boxSolution, visibleRatio: visibleAfterCascade };
      if (visibleAfterCascade < minVisibleRatio) {
        warnings.push(
          warning(
            'box_visibility_below_min',
            `叠图之后包装盒只剩 ${round(visibleAfterCascade * 100, 1)}% 可见，低于模板要求`,
            { visibleRatio: visibleAfterCascade, threshold: minVisibleRatio },
          ),
        );
      }
    }
  }

  // ---- assemble ----------------------------------------------------------
  /*
    底线：`rules.collage.min_pictures`（默认 1）。素材只够一张时，硬拼出来的"独苗"
    比不出图更糟 —— 卖家会把它当成品上架。这里把图清空并把话说清楚，由调用方决定
    是否回退到别的模板。
  */
  const minPictures = template.rules.minPictures ?? 1;
  const productPictures = pictures.filter((picture) => !isDecorative(picture.slotId)).length;
  if (productPictures < minPictures) {
    warnings.push(
      warning(
        'not_enough_pictures',
        `这个版面至少要 ${minPictures} 张商品图，当前只凑到 ${productPictures} 张，本次不出图`,
        { required: minPictures, available: productPictures },
      ),
    );
    pictures.length = 0;
  }

  for (const picture of pictures) {
    const slot = template.slots.find((candidate) => candidate.id === picture.slotId);
    if (!slot) continue;
    const placed = placedFromMaterial(picture.material, picture.placement, slot);
    const shadow=template.rules.shadow;
    if(shadow.enabled) placed.effects={...DEFAULT_IMAGE_EFFECTS,...placed.effects,shadowBlur:shadow.blur,shadowOpacity:shadow.opacity/100,shadowOffsetX:shadow.offset[0],shadowOffsetY:shadow.offset[1]};
    if (boxSolution && boxSlot && picture.slotId === boxSlot.id) placed.visibleRatio = boxSolution.visibleRatio;
    images.push(placed);
  }

  /*
    `rules.collage.render_order` wins over `z_index` for the picture layers.

    The list is the designer's own paint order ("先背面、再正面、最后动作特写"), and
    honouring it here — by renumbering the emitted z-index — means the canvas, the
    layer panel and the template all say the same thing. Slots the list forgets
    keep their `z_index` and land in front, so a half-written list degrades instead
    of scrambling the collage.
  */
  if (renderOrder) {
    images.sort((a, b) => pictureRank(a.slotId) - pictureRank(b.slotId) || a.zIndex - b.zIndex);
    images.forEach((image, index) => {
      image.zIndex = (index + 1) * Z_INDEX_STEP;
    });
  } else {
    images.sort((a, b) => a.zIndex - b.zIndex);
  }

  const zone = modelCodeZone(template);
  /*
    最终观感的六个数字，只测量、不判断（`measure-layout.ts`）。放在叠图秩序之后，
    因为"脸被挡了多少、留白齐不齐"是移动完才算数的。它是给人看的账本，不是门槛。
  */
  const aesthetic =
    pictures.length === 0
      ? null
      : measureLayout({
          canvas,
          // 背景铺满画布：并集、层级、留白、重心都会被它定义成"满"，测了没有意义。
          pictures: pictures
            .filter((picture) => !isDecorative(picture.slotId))
            .map((picture) => ({
              slotId: picture.slotId,
              profile: picture.material.profile,
              placement: picture.placement,
            })),
        });
  // Skipped when the code already sits on a plate: printing it twice on one 主图
  // looks like a mistake, and the plate caption is the more intentional of the two.
  if (zone && modelCode && !plateCarriesCode) {
    const built = buildText(zone, modelCode, measure, template.publicSingleLineText);
    if (built.text) texts.push(built.text);
    if (built.warning) warnings.push(built.warning);
  }

  return {
    templateId: template.id,
    templateVersion: template.version,
    ...(template.postProcessing?{postProcessing:template.postProcessing}:{}),
    canvas: { width: template.canvas.width, height: template.canvas.height, background: template.canvas.background },
    images,
    plates,
    texts,
    warnings,
    diagnostics: {
      variant,
      occupancyMeasure:'alpha',
      heroZoom: round(zoom, 3),
      heroNominalZoom: closeup.zoom,
      heroOccupancy: round(occupancy, 4),
      boxVisibleRatio: boxSolution ? round(boxSolution.visibleRatio, 4) : null,
      boxVariantIndex: boxSolution ? boxSolution.variantIndex : null,
      boxFallback,
      ...(Object.keys(fillReport).length > 0 ? { fills: fillReport } : {}),
      ...(canvasFillReport ? { canvasFill: canvasFillReport } : {}),
      ...(aesthetic ? { aesthetic } : {}),
    },
  };
}
