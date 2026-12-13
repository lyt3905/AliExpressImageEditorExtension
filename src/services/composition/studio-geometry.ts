import { createAlphaProfile, type AlphaProfile } from './alpha';
import {
  contentRect,
  coveredFraction,
  occlusionRatio,
  visibleAlphaArea,
  type ContentPlacement,
} from './coverage';
import type { StudioDefinition, StudioSlot } from './studio-schema';
import type { StudioMaterial } from './studio-selection';
import type { PlacedImage, PlacedPlate } from './planner';
import type { Point, Rect } from './types';
import { DEFAULT_IMAGE_EFFECTS } from '../../shared/constants';
import { warning, type CompositionWarning } from './warnings';

/** Match occupied variant fields to the visible package labels in declaration order. */
export function activeVariantZones(zones: StudioDefinition['text_zones'], labelCount: number) {
  const variants = zones.filter(zone => zone.role === 'variant_codes');
  return variants.every(zone => zone.max_lines === 1) ? variants.slice(0, labelCount) : variants;
}

const OFFSETS: Point[] = [
  [0, 0],
  [0, -40],
  [0, -80],
  [0, -120],
  [0, 40],
  [0, 80],
  [0, 120],
  [-40, 0],
  [40, 0],
  [-80, -40],
  [80, -40],
  [-80, 40],
  [80, 40],
  [-120, -80],
  [120, -80],
  [-160, 0],
  [160, 0],
  [0, -160],
  [0, 160],
  [-200, -120],
  [200, -120],
  [-200, 120],
  [200, 120],
];
const SCALES = [1, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6];
const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));
type Crop = NonNullable<PlacedImage['crop']>;
export class Unplaceable extends Error {
  constructor(readonly slotId: string) {
    super('图位 ' + slotId + ' 在素材、保留区及可见度约束下没有可用位置');
  }
}

function cropFor(asset: StudioMaterial, s: StudioSlot, tight: boolean): Crop {
  const p = asset.profile,
    t = p.trim;
  if (s.source_crop) {
    const [l, top, r, b] = s.source_crop;
    const x = Math.min(t.width - 1, Math.floor(l * t.width)),
      y = Math.min(t.height - 1, Math.floor(top * t.height));
    return {
      x: t.left + x,
      y: t.top + y,
      width: Math.max(1, Math.round(r * t.width) - x),
      height: Math.max(1, Math.round(b * t.height) - y),
    };
  }
  return tight || s.closeup
    ? { x: t.left, y: t.top, width: t.width, height: t.height }
    : { x: 0, y: 0, width: p.sourceWidth, height: p.sourceHeight };
}

/** Express the source's actual alpha samples in the cropped and stretched footprint. */
function footprint(p: AlphaProfile, c: Crop, stretch: { x: number; y: number }): AlphaProfile {
  const n = Math.min(p.maskSize, 32),
    mask: number[] = [];
  const left = ((c.x - p.trim.left) * p.maskSize) / p.trim.width;
  const top = ((c.y - p.trim.top) * p.maskSize) / p.trim.height;
  const stepX = (c.width * p.maskSize) / (p.trim.width * n),
    stepY = (c.height * p.maskSize) / (p.trim.height * n);
  for (let y = 0; y < n; y++) {
    const t = top + y * stepY,
      b = t + stepY;
    for (let x = 0; x < n; x++) {
      const l = left + x * stepX,
        r = l + stepX;
      let sum = 0;
      for (let j = Math.max(0, Math.floor(t)); j < Math.min(p.maskSize, Math.ceil(b)); j++) {
        const h = Math.min(b, j + 1) - Math.max(t, j);
        for (let i = Math.max(0, Math.floor(l)); i < Math.min(p.maskSize, Math.ceil(r)); i++)
          sum += p.mask[j * p.maskSize + i] * h * (Math.min(r, i + 1) - Math.max(l, i));
      }
      mask.push(sum / (stepX * stepY));
    }
  }
  return createAlphaProfile({
    sourceWidth: c.width * stretch.x,
    sourceHeight: c.height * stretch.y,
    maskSize: n,
    mask,
  });
}

function geometry(
  s: StudioSlot,
  index: number,
  count: number,
  variant: number,
  def: StudioDefinition,
  releasePanel: boolean,
) {
  const m = s.matrix;
  if (m) {
    const [l, t, r, b] = m.area;
    const rows = s.panel?.adaptive_rows ? count : m.rows;
    const width = (r - l) / m.columns,
      height = (b - t) / rows,
      col = index % m.columns,
      row = Math.floor(index / m.columns);
    const gap = s.panel?.gap ?? 0;
    const panelBox: Rect = [
      l + col * width,
      t + row * height + (row ? gap / 2 : 0),
      l + (col + 1) * width,
      t + (row + 1) * height - (row + 1 < rows ? gap / 2 : 0),
    ];
    return {
      centers: [[l + (col + 0.5) * width, t + (row + 0.5) * height] as Point],
      size: [
        Math.min(m.max_item_size[0], width - 2 * m.cell_padding),
        Math.min(m.max_item_size[1], height - 2 * m.cell_padding - gap),
      ] as Point,
      panelBox,
    };
  }
  const v = s.variants![variant - 1];
  const pref = v.preferred_centers ?? [v.center!];
  let centers =
    s.placement === 'overlapping_stack'
      ? pref.slice(index, index + 1)
      : [
          ...pref.slice(index % pref.length),
          ...pref.slice(0, index % pref.length),
          ...(s.fallback_centers?.middle_first ?? []),
          ...(s.fallback_centers?.edge_last ?? []),
        ];
  let size = v.max_size;
  if (releasePanel && s.role === 'hero') {
    centers = centers.map((c) => [def.canvas.width / 2, c[1]]);
    size = [def.canvas.width - 2 * def.canvas.safe_margin, size[1]];
  }
  return { centers, size, panelBox: undefined };
}
interface Placement {
  profile: AlphaProfile;
  placement: ContentPlacement;
  asset: StudioMaterial;
  slot: StudioSlot;
  crop: Crop;
  panelBox?: Rect;
  area: number;
}

function boundsArea(r: Rect) {
  return Math.max(0, r[2] - r[0]) * Math.max(0, r[3] - r[1]);
}
function overlap(a: Rect, b: Rect) {
  return a[0] < b[2] && b[0] < a[2] && a[1] < b[3] && b[1] < a[3];
}
function inset(r: Rect, amount: number): Rect {
  return [r[0] + amount, r[1] + amount, r[2] - amount, r[3] - amount];
}

export function placeStudio(input: {
  def: StudioDefinition;
  slots: StudioSlot[];
  picked: Map<string, StudioMaterial[]>;
  variant: number;
  heroScale: number;
  allowOmission: boolean;
  modelCode?: string | null;
  warnings: CompositionWarning[];
}) {
  const { def, slots, picked, variant, warnings } = input;
  const canvas = def.canvas,
    rules = def.rules,
    dominance = rules.hero_dominance;
  const total = canvas.width * canvas.height;
  const overflow = rules.layering?.allow_canvas_overflow === true;
  const gap = rules.collision?.min_gap_px ?? 0;
  const prevent =
    rules.layering?.allow_alpha_overlap === false ||
    rules.package_stack?.allow_overlap === false ||
    (rules.collision?.prevent_alpha_overlap ?? !rules.layering?.allow_alpha_overlap);
  const hasDetails = slots.some((s) => s.panel && picked.get(s.id)?.length);
  const releasePanel = !hasDetails && slots.some((s) => s.panel);
  const matrixZones = slots
    .filter((s) => s.matrix && (!s.panel || picked.get(s.id)?.length))
    .map((s) => s.matrix!.area);
  const boxes = slots.filter(s => s.role === 'box').flatMap(s => picked.get(s.id) ?? []);
  const labelCount = boxes.filter(box => box.variantLabel?.trim()).length;
  const variantZones = boxes.length ? activeVariantZones(def.text_zones, labelCount) : [];
  const textZones = def.text_zones
    .filter((z) => (z.role === 'model_code' ? input.modelCode : variantZones.includes(z)))
    .map((z) => z.box);
  const placed: Placement[] = [];
  let heroArea = 0;
  for (const slot of slots) {
    const assets = slot.reuse_asset_from_slot
      ? placed.filter((p) => p.slot.id === slot.reuse_asset_from_slot).map((p) => p.asset)
      : (picked.get(slot.id) ?? []);
    if (slot.reuse_asset_from_slot && slot.required && !assets.length) throw new Unplaceable(slot.id);
    for (const [index, asset] of assets.entries()) {
      if (slot.photo_panel) {
        const original = asset.original ?? asset;
        const v = slot.variants![variant - 1];
        const candidates = v.preferred_centers ?? [v.center!];
        const [w, h] = v.max_size;
        const { sourceWidth: sw, sourceHeight: sh } = original.profile;
        const scale = (slot.photo_panel.fit === 'contain' ? Math.min : Math.max)(w / sw, h / sh);
        const contain = slot.photo_panel.fit === 'contain';
        const cw = contain ? sw : Math.min(sw, w / scale), ch = contain ? sh : Math.min(sh, h / scale);
        const zones = [...textZones, ...matrixZones, ...canvas.reserved_zones.filter(z => z.avoid_for.includes(slot.role)).map(z => z.box)];
        const center = candidates.find(([x,y]) => {
          const rect: Rect = [x-w/2, y-h/2, x+w/2, y+h/2];
          if (zones.some(zone => overlap(zone, rect))) return false;
          return !placed.some(back => {
            const avoid = prevent || (back.slot.role === 'hero' && rules.collision?.support_must_avoid_hero)
              || (back.slot.role === 'support' && rules.collision?.support_must_avoid_support);
            if (!avoid) return false;
            return back.slot.photo_panel && back.panelBox ? overlap(inset(rect,-gap), back.panelBox)
              : coveredFraction(back.profile, back.placement, inset(rect,-gap), canvas) > 0;
          });
        });
        if (!center) {
          if (slot.required || !input.allowOmission) throw new Unplaceable(slot.id);
          warnings.push(warning('studio_layout', '完整照片区 ' + slot.id + ' 与其他区域冲突，已省略', {slotId:slot.id}));
          continue;
        }
        const [cx,cy] = center;
        const crop = { x: (sw - cw) / 2, y: (sh - ch) / 2, width: cw, height: ch };
        placed.push({
          asset: { ...asset, ...original }, slot, crop,
          profile: footprint(original.profile, crop, { x: 1, y: 1 }),
          placement: { centerX: cx, centerY: cy, scale },
          panelBox: [cx - w/2, cy - h/2, cx + w/2, cy + h/2], area: cw * ch * scale * scale,
        });
        continue;
      }
      const stretch = slot.stretch ?? { x: 1, y: 1 };
      let crop = cropFor(asset, slot, rules.background_removal?.use_tight_alpha_bounds !== false);
      let profile = footprint(asset.profile, crop, stretch);
      let centers: Point[], size: Point, panelBox: Rect | undefined;
      let chosen: Placement | undefined;
      const close = slot.closeup;
      if (close) {
        const [l, t, r, b] = close.viewport;
        const zoom =
          close.zoom +
          (boxes.length === 0 && slots.some((s) => s.role === 'box')
            ? (close.zoom >= 1.5 ? -0.06 : 0.06) * (variant - 1)
            : 0);
        const k =
          (close.fit === 'height'
            ? (b - t) / profile.sourceHeight
            : Math.min((r - l) / profile.sourceWidth, (b - t) / profile.sourceHeight)) * zoom;
        const left = (close.center_x ?? (r + l) / 2) - (profile.sourceWidth * k) / 2;
        const clip = close.clip_to_viewport ? close.viewport : [0, 0, canvas.width, canvas.height];
        const x = Math.max(left, clip[0]),
          y = Math.max(t, clip[1]);
        const w = Math.min(left + profile.sourceWidth * k, clip[2]) - x,
          h = Math.min(t + profile.sourceHeight * k, clip[3]) - y;
        if (w <= 0 || h <= 0) throw new Unplaceable(slot.id);
        crop = {
          x: crop.x + (x - left) / (k * stretch.x),
          y: crop.y + (y - t) / (k * stretch.y),
          width: w / (k * stretch.x),
          height: h / (k * stretch.y),
        };
        profile = footprint(asset.profile, crop, stretch);
        centers = [[x + w / 2, y + h / 2]];
        size = [w, h];
      } else {
        ({ centers, size, panelBox } = geometry(slot, index, assets.length, variant, def, releasePanel));
        if (slot.role === 'hero')
          size = [
            size[0] * input.heroScale,
            Math.min(
              size[1] * input.heroScale,
              canvas.height * (dominance?.target_height_ratio?.[1] ?? Infinity),
            ),
          ];
      }
      const forbidden: Rect[] = [
        ...(close && !close.clip_to_viewport
          ? []
          : [
              ...textZones,
              ...canvas.reserved_zones.filter((z) => z.avoid_for.includes(slot.role)).map((z) => z.box),
            ]),
        ...(slot.matrix ? [] : matrixZones),
      ];
      const smaller =
        slot.role !== 'hero' &&
        (dominance?.prefer_larger_than?.includes(slot.role) ||
          (slot.role === 'box' && rules.package_readability?.keep_smaller_than_hero));
      const cap =
        slot.role === 'support' &&
        (dominance?.max_support_visual_competition === 'medium' ||
          rules.mode_balance?.support_can_be_large === false)
          ? 0.5
          : 1;
      const attempts =
        close || slot.matrix
          ? [1]
          : slot.role === 'support'
            ? (rules.support_scaling?.attempt_scales ?? SCALES)
            : SCALES;
      search: for (const s of attempts) {
        const limit = overflow || close ? Infinity : canvas.width - 2 * canvas.safe_margin;
        const k = Math.min(
          Math.min(limit, size[0] * s) / profile.sourceWidth,
          Math.min(limit, size[1] * s) / profile.sourceHeight,
        );
        const w = profile.sourceWidth * k,
          h = profile.sourceHeight * k;
        if ((smaller || cap < 1) && heroArea && w * h >= heroArea * cap) continue;
        for (const [cx, cy] of centers)
          for (const [dx, dy] of slot.matrix || close || overflow ? [[0, 0]] : OFFSETS) {
            const fixed = overflow || Boolean(close);
            const placement = {
              centerX: fixed
                ? cx
                : clamp(cx + dx, canvas.safe_margin + w / 2, canvas.width - canvas.safe_margin - w / 2),
              centerY: fixed
                ? cy
                : clamp(cy + dy, canvas.safe_margin + h / 2, canvas.height - canvas.safe_margin - h / 2),
              scale: k,
            };
            const rect = contentRect(profile, placement);
            const alpha = visibleAlphaArea(profile, placement, canvas);
            const area = dominance?.measure ? alpha : boundsArea(rect);
            if (!alpha || (slot.role === 'hero' && area / total < (dominance?.min_canvas_occupancy ?? 0)))
              continue;
            if (forbidden.some((z) => overlap(z, rect) && coveredFraction(profile, placement, z, canvas) > 0))
              continue;
            const front = { profile, placement };
            const collides = placed.some((back) => {
              const b = contentRect(back.profile, back.placement);
              if (back.slot.role === 'box' && rules.package_stack?.preserve_front_panels) {
                const dx = (b[2] - b[0]) * 0.3,
                  dy = (b[3] - b[1]) * 0.3;
                const zone: Rect = [b[0] + dx, b[1] + dy, b[2] - dx, b[3] - dy];
                if (coveredFraction(profile, placement, zone, canvas) > 0) return true;
              }
              if (
                !(
                  prevent ||
                  (slot.role === 'support' &&
                    ((back.slot.role === 'hero' && rules.collision?.support_must_avoid_hero) ||
                      (back.slot.role === 'support' && rules.collision?.support_must_avoid_support)))
                )
              )
                return false;
              if (!overlap(rect, inset(b, -gap))) return false;
              if (occlusionRatio(front, back, canvas) > 0) return true;
              if (gap === 0) return false;
              return [
                [-gap, 0],
                [gap, 0],
                [0, -gap],
                [0, gap],
                [-gap, -gap],
                [gap, gap],
                [-gap, gap],
                [gap, -gap],
              ].some(
                ([dx, dy]) =>
                  occlusionRatio(
                    {
                      profile,
                      placement: {
                        ...placement,
                        centerX: placement.centerX + dx,
                        centerY: placement.centerY + dy,
                      },
                    },
                    back,
                    canvas,
                  ) > 0,
              );
            });
            if (collides) continue;
            chosen = { profile, placement, asset, slot, crop, panelBox, area };
            break search;
          }
      }
      if (!chosen) {
        if (
          input.allowOmission &&
          !def.asset_fallbacks &&
          !def.fallback_resolution &&
          (!slot.required || placed.some((p) => p.slot === slot))
        ) {
          warnings.push(
            warning('studio_layout', '图位 ' + slot.id + ' 空间不足，省略 ' + asset.materialId, {
              slotId: slot.id,
              materialId: asset.materialId,
            }),
          );
          continue;
        }
        throw new Unplaceable(slot.id);
      }
      placed.push(chosen);
      if (slot.role === 'hero' && !slot.reuse_asset_from_slot) heroArea = chosen.area;
    }
  }
  if (!placed.length) throw new Error(def.id + ' 没有可绘制素材');
  if (boxes.length && rules.package_readability?.required && !placed.some((p) => p.slot.role === 'box'))
    throw new Unplaceable('package');
  return placed;
}

export function emitStudioGeometry(
  def: StudioDefinition,
  placed: Placement[],
  warnings: CompositionWarning[],
) {
  const factor = 800 / def.canvas.width;
  const images: PlacedImage[] = [],
    plates: PlacedPlate[] = [];
  const shadow = def.rules.shadow;
  const order = def.rules.layering?.render_order;
  const dominance = def.rules.hero_dominance;
  for (const [i, p] of placed.entries()) {
    const { slot, asset, placement, crop } = p;
    const z = order ? order.indexOf(slot.id) : slot.z_index;
    const higher = placed.filter(
      (b, j) =>
        (order ? order.indexOf(b.slot.id) : b.slot.z_index) > z ||
        ((order ? order.indexOf(b.slot.id) : b.slot.z_index) === z && j > i),
    );
    const visible =
      1 -
      Math.min(
        1,
        higher.reduce((sum, front) => sum + occlusionRatio(front, p, def.canvas), 0),
      );
    const image: PlacedImage = {
      slotId: slot.id,
      role: slot.role,
      materialId: asset.materialId,
      blobId: asset.blobId,
      kind: asset.kind,
      ...(slot.purpose === "decorative_background" || slot.photo_panel ? {decorative:true} : {}),
      sourceWidth: crop.width,
      sourceHeight: crop.height,
      x: placement.centerX * factor,
      y: placement.centerY * factor,
      scale: placement.scale * factor,
      zIndex: z,
      visibleRatio: visible,
      ...(slot.stretch ? { stretch: slot.stretch } : {}),
      ...(slot.blur_radius ? { blurRadius: slot.blur_radius * factor } : {}),
      ...(crop.x ||
      crop.y ||
      crop.width !== asset.profile.sourceWidth ||
      crop.height !== asset.profile.sourceHeight
        ? { crop }
        : {}),
    };
    if (shadow?.enabled && !slot.photo_panel)
      image.effects = {
        ...DEFAULT_IMAGE_EFFECTS,
        shadowOpacity: (shadow.opacity ?? 62) / 255,
        shadowBlur: (shadow.blur ?? 7) * factor,
        shadowOffsetX: (shadow.offset?.[0] ?? 8) * factor,
        shadowOffsetY: (shadow.offset?.[1] ?? 12) * factor,
      };
    if (slot.effects) image.effects = { ...(image.effects ?? DEFAULT_IMAGE_EFFECTS), ...slot.effects };
    images.push(image);
    if ((slot.panel || slot.photo_panel) && p.panelBox) {
      const [l, t, r, b] = p.panelBox;
      plates.push({
        slotId: slot.id,
        zIndex: z - 0.01,
        x: ((l + r) / 2) * factor,
        y: ((t + b) / 2) * factor,
        width: (r - l) * factor,
        height: (b - t) * factor,
        fill: slot.panel?.background ?? (def.background ? '#FFFFFF' : def.canvas.background),
        cornerRadius: (slot.panel?.radius ?? 0) * factor,
        ...(slot.panel ? {stroke: slot.panel.border_color, strokeWidth: slot.panel.border_width * factor} : {}),
      });
    }
    if (slot.role === 'hero') {
      const occupancy = p.area / (def.canvas.width * def.canvas.height);
      if (
        dominance?.target_canvas_occupancy &&
        (occupancy < dominance.target_canvas_occupancy[0] || occupancy > dominance.target_canvas_occupancy[1])
      )
        warnings.push(
          warning('hero_occupancy_outside_target', '主体在可用空间内未达到建议占比', { occupancy }),
        );
      if (
        dominance?.target_height_ratio &&
        (p.profile.sourceHeight * placement.scale) / def.canvas.height < dominance.target_height_ratio[0]
      )
        warnings.push(warning('studio_layout', '主体在可用空间内未达到建议高度'));
      if (
        p.profile.sourceWidth / p.profile.sourceHeight <
        (def.rules.shape_fit?.hero_prefer_aspect_ratio_min ?? 0)
      )
        warnings.push(warning('studio_layout', '当前主体的宽高比低于模板偏好'));
    }
  }
  return { images, plates };
}
