import type { CompositionPlan, PlanRequest, PlacedText } from './planner';
import { allocateStudio } from './studio-selection';
import { activeVariantZones, emitStudioGeometry, placeStudio, Unplaceable } from './studio-geometry';
import type { StudioDefinition } from './studio-schema';
import { fitPublicField, fitTextToBox, parseFontStyleSpec, textLayerGeometry } from './text-fit';
import { warning, type CompositionWarning } from './warnings';
import type { Rect } from './types';
import { coveredFraction } from './coverage';

function textLayers(
  def: StudioDefinition,
  request: PlanRequest,
  labels: string[],
  factor: number,
): PlacedText[] {
  const variants = activeVariantZones(def.text_zones, labels.length);
  const zones = def.text_zones.filter(zone => zone.role !== 'variant_codes' || variants.includes(zone));
  const capacity = zones.filter((z) => z.role === 'variant_codes').reduce((n, z) => n + z.max_lines, 0);
  if (capacity && labels.length > capacity) throw new Error(def.id + ' 可见包装的型号数超出文字区容量');
  const texts: PlacedText[] = [];
  let cursor = 0;
  for (const [i, z] of zones.entries()) {
    let text = request.modelCode?.trim() ?? '';
    if (z.role === 'variant_codes') {
      const reserved = zones.slice(i + 1).filter((next) => next.role === 'variant_codes').length;
      const count = Math.min(z.max_lines, Math.max(0, labels.length - cursor - reserved));
      text = labels.slice(cursor, cursor + count).join('\n');
      cursor += count;
    }
    if (!text) continue;
    if (!request.measure) throw new Error(def.id + ' 需要字体测量才能排入文字区 ' + z.id);
    const style = parseFontStyleSpec(z.font_style);
    const box = z.box.map((n) => n * factor) as Rect;
    const fitField = request.template.publicSingleLineText ? fitPublicField : fitTextToBox;
    const fit = fitField({
      text,
      maxWidth: box[2] - box[0],
      maxHeight: box[3] - box[1],
      fontFamily: style.family,
      weight: style.weight,
      maxLines: z.max_lines,
      minFontSize: 8,
      maxFontSize: Math.min(256, box[3] - box[1]),
      measure: request.measure,
    });
    if (!fit.fits) throw new Error(def.id + ' 文字超出 ' + z.id);
    texts.push({
      zoneId: z.id,
      role: z.role,
      zIndex: 1000,
      text: fit.lines.join('\n'),
      fontStyle: style.weight,
      fontFamily: style.family,
      fill: style.fill,
      ...textLayerGeometry({ box, align: z.align }, fit),
    });
  }
  return texts;
}

export function buildStudioPlan(request: PlanRequest, def: StudioDefinition): CompositionPlan {
  const warnings: CompositionWarning[] = [];
  const { slots, picked, branchId, fallbacks } = allocateStudio(request, def, warnings);
  const factor = 800 / def.canvas.width;
  const variant = request.variant ?? 1;
  if (!Number.isInteger(variant) || variant < 1 || variant > 4)
    throw new Error(def.id + ' 候选编号需要为 1–4');
  let placed: ReturnType<typeof placeStudio> | undefined;
  // Each unsuccessful adaptive panel pass removes an actual rejected asset.
  for (;;) {
    for (const heroScale of [1, 0.85, 0.7, 0.6]) {
      const attemptWarnings: CompositionWarning[] = [];
      try {
        placed = placeStudio({
          def,
          slots,
          picked,
          heroScale,
          variant,
          modelCode: request.modelCode,
          allowOmission: heroScale === 0.6,
          warnings: attemptWarnings,
        });
        warnings.push(...attemptWarnings);
        break;
      } catch (error) {
        if (!(error instanceof Unplaceable) || heroScale === 0.6) throw error;
      }
    }
    if (!placed) throw new Error(def.id + ' 没有可行的布局');
    let compact = false;
    for (const s of slots.filter((slot) => slot.panel?.adaptive_rows)) {
      const kept = placed.filter((p) => p.slot.id === s.id).map((p) => p.asset);
      if (kept.length < (picked.get(s.id)?.length ?? 0)) {
        picked.set(s.id, kept);
        compact = true;
      }
    }
    if (!compact) break;
  }
  const { images, plates } = emitStudioGeometry(def, placed, warnings);
  const labels = placed
    .filter((p) => p.slot.role === 'box')
    .map((p) => p.asset.variantLabel?.trim())
    .filter((s): s is string => Boolean(s));
  const plateTexts: PlacedText[] = [];
  for (const s of slots) {
    const rung = fallbacks.get(s.id);
    if (rung?.kind !== 'plate') continue;
    const variants = s.variants!;
    const boxes = [...variants.slice(variant - 1), ...variants.slice(0, variant - 1)]
      .map((v) => {
        const [cx, cy] = v.center ?? v.preferred_centers![0];
        const [w, h] = v.max_size;
        const x = Math.max(0, Math.min(def.canvas.width - w, cx - w / 2)),
          y = Math.max(0, Math.min(def.canvas.height - h, cy - h / 2));
        return [x, y, x + w, y + h] as Rect;
      })
      .filter(
        ([l, t, r, b]) =>
          !def.canvas.reserved_zones.some(
            (z) =>
              z.avoid_for.includes('box') && l < z.box[2] && z.box[0] < r && t < z.box[3] && z.box[1] < b,
          ),
      );
    const hero = placed.find((p) => p.slot.role === 'hero' && !p.slot.reuse_asset_from_slot);
    if (hero)
      boxes.sort(
        (a, b) =>
          coveredFraction(hero.profile, hero.placement, a, def.canvas) -
          coveredFraction(hero.profile, hero.placement, b, def.canvas),
      );
    if (!boxes.length) throw new Error(def.id + ' 衬板 ' + s.id + ' 没有合法位置');
    const [l, t, r, b] = boxes[0],
      w = r - l,
      h = b - t;
    const z = def.rules.layering?.render_order?.indexOf(s.id) ?? s.z_index;
    plates.push({
      slotId: s.id,
      zIndex: z,
      fill: rung.fill,
      cornerRadius: rung.corner_radius * factor,
      width: w * factor,
      height: h * factor,
      x: ((l + r) / 2) * factor,
      y: ((t + b) / 2) * factor,
    });
    if (rung.carries && request.modelCode) {
      const pad = Math.min(w, h) * 0.08;
      const caption = textLayers(
        {
          ...def,
          text_zones: [
            {
              id: s.id + ':plate',
              role: 'model_code',
              align: 'center',
              font_style:
                def.text_zones.find((t) => t.role === 'model_code')?.font_style ?? 'black_bold_serif',
              max_lines: 1,
              box: [l + pad, t + pad, r - pad, b - pad],
            },
          ],
        },
        request,
        [],
        factor,
      )[0];
      plateTexts.push({ ...caption, zIndex: z + 0.5, y: ((t + b) / 2) * factor });
    }
  }
  const texts = [
    ...textLayers(
      plateTexts.length ? { ...def, text_zones: def.text_zones.filter((t) => t.role !== 'model_code') } : def,
      request,
      labels,
      factor,
    ),
    ...plateTexts,
  ];
  if (def.background) {
    const scene = request.sceneOriginal;
    if (scene) {
      const side = Math.min(scene.profile.sourceWidth, scene.profile.sourceHeight);
      const crop = {
        x: (scene.profile.sourceWidth - side) / 2,
        y: (scene.profile.sourceHeight - side) / 2,
        width: side,
        height: side,
      };
      images.unshift({
        slotId: 'scene',
        role: 'support',
        materialId: scene.materialId,
        blobId: scene.blobId,
        kind: 'original',
        decorative: true,
        zIndex: Math.min(...images.map((i) => i.zIndex)) - 1,
        crop,
        sourceWidth: side,
        sourceHeight: side,
        scale: 800 / side,
        x: 400,
        y: 400,
        sceneLighting: true,
        blurRadius: (def.background.blur_radius ?? def.canvas.width * 0.004) * factor,
        visibleRatio: 1,
      });
    } else warnings.push(warning('studio_layout', '缺少主体的原始场景照片，使用白底'));
  }
  const hero = placed.find((p) => p.slot.role === 'hero' && !p.slot.reuse_asset_from_slot);
  return {
    templateId: def.id,
    templateVersion: def.version,
    canvas: { width: 800, height: 800, background: def.background ? '#FFFFFF' : def.canvas.background },
    images,
    plates,
    texts,
    warnings,
    ...(def.post_processing
      ? {
          postProcessing: {
            randomNoise: def.post_processing.random_noise ?? false,
            randomNoisePercent: def.post_processing.random_noise_percent,
          },
        }
      : {}),
    diagnostics: {
      variant,
      branchId,
      occupancyMeasure: def.rules.hero_dominance?.measure ? 'alpha' : 'geometry',
      heroZoom: hero?.placement.scale ?? 0,
      heroNominalZoom: hero?.slot.closeup?.zoom ?? 1,
      heroOccupancy: (hero?.area ?? 0) / (def.canvas.width * def.canvas.height),
      boxVisibleRatio: images.find((i) => i.role === 'box')?.visibleRatio ?? null,
      boxVariantIndex: variant - 1,
      boxFallback: [...fallbacks.values()][0]?.kind ?? 'none',
    },
  };
}
