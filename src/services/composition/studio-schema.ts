import type { LayoutTemplate, Point, Rect } from './types';
import type { TemplateParseResult } from './template-schema';
import { imageEffectOverrides } from './template-effects';

class Invalid extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}
function fail(path: string, reason: string): never {
  throw new Invalid(path, reason);
}
type Read<T> = (raw: unknown, path: string) => T;
type Fields = Record<string, Read<unknown>>;
function object<F extends Fields>(fields: F): Read<{ [K in keyof F]: ReturnType<F[K]> }> {
  return (raw, path) => {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(path, '需要对象');
    const data = raw as Record<string, unknown>;
    const at = (key: string) => (path ? path + '.' + key : key);
    for (const key of Object.keys(data)) if (!Object.hasOwn(fields, key)) fail(at(key), '不支持的模板字段');
    return Object.fromEntries(Object.entries(fields).map(([k, fn]) => [k, fn(data[k], at(k))])) as {
      [K in keyof F]: ReturnType<F[K]>;
    };
  };
}
const str: Read<string> = (v, p) =>
  typeof v === 'string' && v.trim().length > 0 ? v : fail(p, '需要非空字符串');
function num(min = -Infinity, max = Infinity, integer = false): Read<number> {
  return (v, p) =>
    typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max && (!integer || Number.isInteger(v))
      ? v
      : fail(p, '无效的数值');
}
function list<T>(r: Read<T>, min = 0, max = 64): Read<T[]> {
  return (v, p) =>
    Array.isArray(v) && v.length >= min && v.length <= max
      ? v.map((x, i) => r(x, p + '[' + i + ']'))
      : fail(p, '无效的数组长度');
}
function optional<T>(r: Read<T>): Read<T | undefined> {
  return (v, p) => (v === undefined ? undefined : r(v, p));
}
function fallback<T>(r: Read<T>, defaultValue: T): Read<T> {
  return (v, p) => (v === undefined ? defaultValue : r(v, p));
}
function one<const T extends string>(...allowed: T[]): Read<T> {
  return (v, p) => (allowed.includes(v as T) ? (v as T) : fail(p, '不支持的取值 ' + String(v)));
}
const bool: Read<boolean> = (v, p) => (typeof v === 'boolean' ? v : fail(p, '需要布尔值'));
const color: Read<string> = (v, p) =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v : fail(p, '需要 #RRGGBB 颜色');
const point: Read<Point> = (v, p) => list(num(), 2, 2)(v, p) as Point;
const size: Read<Point> = (v, p) => list(num(0.001, 16384), 2, 2)(v, p) as Point;
const rect: Read<Rect> = (v, p) => {
  const a = list(num(), 4, 4)(v, p) as Rect;
  return a[0] < a[2] && a[1] < a[3] ? a : fail(p, '需要 [左,上,右,下] 矩形');
};
const fraction = num(0, 1);
const range: Read<Point> = (v, p) => {
  const a = list(fraction, 2, 2)(v, p) as Point;
  return a[0] <= a[1] ? a : fail(p, '区间上下限颠倒');
};
const strings = list(str);
const flag = optional(bool);
const variants = list(
  object({ center: optional(point), preferred_centers: optional(list(point, 1)), max_size: size }),
  4,
  4,
);
const fallbackRung = (v: unknown, p: string) => {
  const kind = typeof v === 'object' && v !== null && 'kind' in v ? v.kind : null;
  if (kind === 'plate')
    return object({
      kind: one('plate'),
      fill: color,
      corner_radius: fallback(num(0, 4096), 0),
      carries: (val) => (val == null ? undefined : one('model_code')(val, p + '.carries')),
    })(v, p);
  return object({ kind: one('secondary_view', 'drop') })(v, p);
};
const slot = object({
  purpose: optional(one('product', 'decorative_background')),
  id: str,
  role: one('hero', 'support', 'box'),
  required: bool,
  max_items: num(1, 16, true),
  z_index: num(),
  placement: optional(
    one(
      'matrix',
      'ring_candidates',
      'ordered_candidates',
      'pose_cluster',
      'overlapping_stack',
      'large_secondary_mode',
      'side_and_upper_whitespace',
      'small_trust_accents',
      'right_or_lower_whitespace',
      'avoid_occupied',
      'bottom_row',
    ),
  ),
  photo_panel: optional(object({ fit: one('contain', 'cover') })),
  variants: optional(variants),
  fallback_centers: optional(
    object({ middle_first: optional(list(point)), edge_last: optional(list(point)) }),
  ),
  matrix: optional(
    object({
      area: rect,
      columns: num(1, 16, true),
      rows: num(1, 16, true),
      cell_padding: num(0, 4096),
      max_item_size: size,
    }),
  ),
  panel: optional(
    object({
      adaptive_rows: bool,
      border_color: color,
      background: color,
      border_width: num(1, 16),
      radius: num(0, 64),
      gap: num(0, 64),
    }),
  ),
  effects: (v, p) => imageEffectOverrides(v, p, fail),
  fallbacks: optional(list(fallbackRung, 1, 16)),
  allow_source_reuse: flag,
  source_crop: optional(rect),
  stretch: optional(object({ x: fallback(num(0.8, 1.2), 1), y: fallback(num(0.8, 1.2), 1) })),
  blur_radius: optional(num(0, 64)),
  asset_ids: optional(list(str, 0, 16)),
  reuse_asset_from_slot: optional(str),
  closeup: optional(
    object({
      viewport: rect,
      zoom: num(1, 3),
      anchor: one('top_center'),
      fit: fallback(one('height', 'contain'), 'contain'),
      center_x: optional(num()),
      clip_to_viewport: fallback(bool, true),
    }),
  ),
  source_selection: optional(
    object({
      same_product_required: flag,
      product_match: optional(one('same_product')),
      expected_class: optional(one('figure', 'package')),
      view_type: optional(strings),
      framing: optional(strings),
      prefer: optional(strings),
      exclude: optional(strings),
      preferred_view_types: optional(strings),
      preferred_framing: optional(strings),
      selection_priority: optional(strings),
    }),
  ),
});
export type StudioSlot = ReturnType<typeof slot>;
const rule = object({
  hero_dominance: optional(
    object({
      prefer_larger_than: optional(list(one('box', 'support'))),
      package_as_trust_cue: flag,
      allow_box_strong_secondary: flag,
      min_canvas_occupancy: optional(fraction),
      target_canvas_occupancy: optional(range),
      target_height_ratio: optional(range),
      max_support_visual_competition: optional(one('medium')),
      measure: optional(one('visible_alpha_pixels_after_canvas_clip')),
    }),
  ),
  collision: optional(
    object({
      prevent_alpha_overlap: flag,
      min_gap_px: optional(num(0, 100)),
      support_must_avoid_hero: flag,
      support_must_avoid_support: flag,
    }),
  ),
  shadow: optional(
    object({
      enabled: flag,
      opacity: optional(num(0, 255)),
      blur: optional(num(0, 100)),
      offset: optional(point),
    }),
  ),
  text: optional(
    object({
      keep_clear_of_hero: flag,
      prefer_black_on_white: flag,
      overlay_font_style: optional(one('black_bold_serif')),
      keep_clear_of_faces: flag,
      variant_codes_should_match_visible_products: flag,
    }),
  ),
  matrix: optional(
    object({ preserve_grid_readability: flag, prefer_small_parts_over_duplicate_poses: flag }),
  ),
  package_stack: optional(object({ allow_overlap: flag, preserve_front_panels: flag })),
  set_display: optional(object({ support_can_show_alternate_colors_or_poses: flag })),
  mode_balance: optional(
    object({
      hero_role: optional(one('robot')),
      support_role: optional(one('vehicle')),
      support_can_be_large: flag,
    }),
  ),
  shape_fit: optional(object({ hero_prefer_aspect_ratio_min: optional(num(0.01)) })),
  marketplace: optional(object({ white_background: flag, store_overlay_default: flag })),
  package_readability: optional(object({ required: flag, keep_smaller_than_hero: flag })),
  support_scaling: optional(object({ attempt_scales: list(num(0.01, 4), 1, 16) })),
  source_selection: optional(
    object({
      same_product_required: flag,
      distinct_source_images_required: flag,
      allow_same_product_multiple_views: flag,
      prefer_pose_diversity: flag,
      deduplicate_near_identical_images: flag,
      never_duplicate_same_source_to_fill_slot: flag,
      fallback_to_two_pose_layout: flag,
    }),
  ),
  background_removal: optional(
    object({
      enabled: flag,
      preserve_original_product_pixels: flag,
      preserve_original_colors: flag,
      preserve_translucent_product_parts: flag,
      remove_scene_background: flag,
      remove_speech_bubbles: flag,
      remove_display_base: flag,
      remove_support_stand: flag,
      remove_legal_disclaimer: flag,
      remove_source_watermarks: flag,
      use_tight_alpha_bounds: flag,
    }),
  ),
  layering: optional(
    object({
      render_order: optional(strings),
      allow_alpha_overlap: flag,
      allow_canvas_overflow: flag,
      clip_to_canvas: flag,
      preserve_original_aspect_ratio: flag,
    }),
  ),
  figure_integrity: optional(
    object({
      preserve_original_geometry: flag,
      no_ai_redrawing: flag,
      no_nonuniform_scaling: flag,
      allow_partial_canvas_crop: flag,
    }),
  ),
});
const schema = object({
  id: str,
  version: str,
  status: one('draft', 'active', 'retired'),
  canvas: object({
    width: num(64, 4096, true),
    height: num(64, 4096, true),
    background: fallback((v, p) => (v === 'full_bleed_scene' ? v : color(v, p)), '#FFFFFF'),
    border: optional(object({ color, width: num(1, 64, true) })),
    safe_margin: fallback(num(0), 0),
    reserved_zones: fallback(
      list(object({ id: str, box: rect, avoid_for: list(one('hero', 'support', 'box', 'text')) })),
      [],
    ),
  }),
  text_zones: fallback(
    list(
      object({
        id: str,
        role: one('model_code', 'variant_codes'),
        box: rect,
        font_style: one('bold_serif_or_heavy_sans', 'black_bold_serif', 'white_bold_serif'),
        align: one('left', 'center', 'right'),
        max_lines: num(1, 8, true),
      }),
    ),
    [],
  ),
  slots: list(slot, 1, 16),
  rules: (v, p) => rule(v ?? {}, p),
  background: optional(
    object({
      type: one('scene'),
      treatment: one('slightly_defocused_environment'),
      lighting: one('dramatic_but_product_readable'),
      blur_radius: optional(num(0, 64)),
    }),
  ),
  asset_fallbacks: optional(
    object({
      required_slots: strings,
      tracked_slots: strings,
      branches: list(
        object({
          id: str,
          missing_slots: strings,
          omit_slots: strings,
          slots: list(object({ id: str, variants })),
        }),
      ),
    }),
  ),
  fallback_resolution: optional(
    object({
      branch_id: str,
      missing_slots: strings,
      required_slots: strings,
      slot_fallbacks: optional((v, p) => {
        if (!v || typeof v !== 'object' || Array.isArray(v)) return fail(p, '需要按图位索引的备用来源');
        const rung = object({ rung_index: num(0, 15, true), asset_id: optional(str) });
        return Object.fromEntries(Object.entries(v).map(([id, value]) => [id, rung(value, p + '.' + id)]));
      }),
    }),
  ),
  post_processing: optional(object({ random_noise: flag, random_noise_percent: optional(point) })),
});
export type StudioDefinition = ReturnType<typeof schema>;

function validate(def: StudioDefinition): void {
  const slots = new Map(def.slots.map((s) => [s.id, s]));
  if (slots.size !== def.slots.length) fail('slots', '图位 ID 重复');
  if (def.slots.filter((s) => s.role === 'hero' && !s.reuse_asset_from_slot).length !== 1)
    fail('slots', '需要一个独立主体位');
  if (def.canvas.width !== def.canvas.height) fail('canvas.height', '编辑器需要方形逻辑画布');
  if (def.canvas.border && def.canvas.border.width * 2 > def.canvas.width) fail('canvas.border.width', '边框超出画布');
  if (def.canvas.safe_margin * 2 >= def.canvas.width) fail('canvas.safe_margin', '边距超出画布');
  if ((def.canvas.background === 'full_bleed_scene') !== Boolean(def.background))
    fail('background', '场景背景定义不完整');
  const within = (box: Rect, p: string) => {
    if (box[0] < 0 || box[1] < 0 || box[2] > def.canvas.width || box[3] > def.canvas.height)
      fail(p, '超出画布');
  };
  const unique = (ids: string[], p: string, allowed?: Iterable<string>) => {
    const pool = new Set(allowed ?? slots.keys());
    if (ids.some((id) => !pool.has(id)) || new Set(ids).size !== ids.length) fail(p, '未知或重复的图位');
  };
  const order = def.rules.layering?.render_order;
  if (order) {
    unique(order, 'rules.layering.render_order');
    if (order.length !== slots.size) fail('rules.layering.render_order', '缺少图位');
  }
  def.canvas.reserved_zones.forEach((z, i) => within(z.box, 'canvas.reserved_zones[' + i + '].box'));
  def.text_zones.forEach((z, i) => within(z.box, 'text_zones[' + i + '].box'));
  def.slots.forEach((s, i) => {
    const p = 'slots[' + i + ']';
    if (s.photo_panel && (s.role !== 'support' || !s.variants || s.max_items !== 1 ||
        s.placement || s.source_crop || s.stretch || s.reuse_asset_from_slot || s.allow_source_reuse !== undefined ||
        s.purpose === 'decorative_background'))
      fail(p + '.photo_panel', '原图照片区需要独立的单张 support variants 图位');
    if (s.fallbacks && (s.role !== 'box' || !s.variants || s.reuse_asset_from_slot))
      fail(p + '.fallbacks', '备用来源需要独立的包装 variants 图位');
    if (s.allow_source_reuse !== undefined && s.role !== 'support')
      fail(p + '.allow_source_reuse', '仅支持辅助图位');
    if (Number(Boolean(s.matrix)) + Number(Boolean(s.variants)) + Number(Boolean(s.closeup)) !== 1)
      fail(p, '图位需要唯一几何来源');
    if ((s.placement === 'matrix') !== Boolean(s.matrix)) fail(p + '.matrix', '矩阵位需要矩阵定义');
    if (s.panel && (!s.matrix || s.role !== 'support' || s.matrix.columns !== 1))
      fail(p + '.panel', '面板需要单列细节矩阵');
    if (s.matrix) {
      const m = s.matrix;
      within(m.area, p + '.matrix.area');
      if (
        m.columns * m.rows < s.max_items ||
        Math.min((m.area[2] - m.area[0]) / m.columns, (m.area[3] - m.area[1]) / m.rows) <=
          2 * m.cell_padding + (s.panel?.gap ?? 0)
      )
        fail(p + '.matrix', '单元格容量或间距无效');
    }
    if (s.source_crop && (s.source_crop.some((n) => n < 0 || n > 1) || s.role !== 'hero'))
      fail(p + '.source_crop', '需要归一化主体裁切框');
    if (s.closeup) within(s.closeup.viewport, p + '.closeup.viewport');
    if (s.variants?.some((v) => Boolean(v.center) === Boolean(v.preferred_centers)))
      fail(p + '.variants', '需要中心或候选中心序列');
    const limit = def.rules.layering?.allow_canvas_overflow ? 4 : 1;
    if (
      s.variants?.some(
        (v) =>
          v.max_size[0] > Math.min(4096, def.canvas.width * limit) ||
          v.max_size[1] > Math.min(4096, def.canvas.height * limit),
      )
    )
      fail(p + '.variants', '几何尺寸超出画布能力');
    let current = s;
    const seen = new Set([s.id]);
    while (current.reuse_asset_from_slot) {
      const target = slots.get(current.reuse_asset_from_slot);
      if (
        !target ||
        target.role !== s.role ||
        seen.has(target.id) ||
        target.max_items !== 1 ||
        s.max_items !== 1 ||
        s.asset_ids ||
        s.source_selection
      )
        fail(p + '.reuse_asset_from_slot', '无效或循环的复用来源');
      seen.add(target.id);
      current = target;
    }
  });
  const frozen = def.fallback_resolution;
  if (frozen) {
    unique(frozen.required_slots, 'fallback_resolution.required_slots');
    const local = frozen.slot_fallbacks ?? {};
    const secondaryIds = new Set<string>();
    for (const [key, decision] of Object.entries(local)) {
      const s = slots.get(key);
      const rung = s?.fallbacks?.[decision.rung_index];
      if (
        !s ||
        !rung ||
        s.asset_ids ||
        s.reuse_asset_from_slot ||
        (rung.kind === 'secondary_view') !== Boolean(decision.asset_id)
      )
        fail('fallback_resolution.slot_fallbacks.' + key, '冻结备用来源与图位不符');
      if (decision.asset_id) {
        if (
          secondaryIds.has(decision.asset_id) ||
          def.slots.some((slot) => slot.asset_ids?.includes(decision.asset_id!))
        )
          fail('fallback_resolution.slot_fallbacks.' + key, '冻结副视角素材重复');
        secondaryIds.add(decision.asset_id);
      }
    }
    if (
      def.asset_fallbacks ||
      frozen.required_slots.length !== slots.size ||
      def.slots.some(
        (s) =>
          !s.required || (!s.reuse_asset_from_slot && !s.asset_ids?.length && !Object.hasOwn(local, s.id)),
      )
    )
      fail('fallback_resolution', '冻结分支需要保留并绑定全部图位');
  }
  const assigned = new Set<string>();
  for (const [i, s] of def.slots.entries()) {
    if (!s.asset_ids) continue;
    if (s.asset_ids.length > s.max_items || (s.required && !s.asset_ids.length))
      fail('slots[' + i + '].asset_ids', '显式绑定项数无效');
    for (const id of s.asset_ids) {
      if (assigned.has(id)) fail('slots[' + i + '].asset_ids', '显式绑定重复');
      assigned.add(id);
    }
  }
  const branches = def.asset_fallbacks;
  if (branches) {
    unique(branches.required_slots, 'asset_fallbacks.required_slots');
    unique(branches.tracked_slots, 'asset_fallbacks.tracked_slots');
    if (
      branches.required_slots.some((id) => branches.tracked_slots.includes(id)) ||
      [...branches.required_slots, ...branches.tracked_slots].some(
        (id) => slots.get(id)?.reuse_asset_from_slot,
      )
    )
      fail('asset_fallbacks', '缺图条件必须使用独立且不重叠的图位');
    const branchIds = new Set(['default']);
    const conditions = new Set<string>();
    for (const [i, b] of branches.branches.entries()) {
      const p = 'asset_fallbacks.branches[' + i + ']';
      if (branchIds.has(b.id)) fail(p + '.id', '分支名称重复');
      branchIds.add(b.id);
      if (
        def.slots.some(
          (s) =>
            !b.omit_slots.includes(s.id) &&
            s.reuse_asset_from_slot &&
            b.omit_slots.includes(s.reuse_asset_from_slot),
        )
      )
        fail(p + '.omit_slots', '复用图位的来源不能被省略');
      unique(b.missing_slots, p + '.missing_slots', branches.tracked_slots);
      unique(b.omit_slots, p + '.omit_slots');
      unique(
        b.slots.map((s) => s.id),
        p + '.slots',
      );
      if (
        !b.missing_slots.length ||
        b.missing_slots.some((id) => !b.omit_slots.includes(id)) ||
        branches.required_slots.some((id) => b.omit_slots.includes(id))
      )
        fail(p, '缺图条件无效');
      for (const patch of b.slots)
        if (
          !slots.get(patch.id)?.variants ||
          b.omit_slots.includes(patch.id) ||
          patch.variants.some((v) => Boolean(v.center) === Boolean(v.preferred_centers))
        )
          fail(p + '.slots', '无效的分支几何');
      conditions.add([...b.missing_slots].sort().join('\0'));
    }
    if (
      branches.tracked_slots.length > 3 ||
      conditions.size !== 2 ** branches.tracked_slots.length - 1 ||
      conditions.size !== branches.branches.length
    )
      fail('asset_fallbacks.branches', '缺图分支没有覆盖每种组合');
  }
  const bounds = def.post_processing?.random_noise_percent;
  if (bounds && (bounds[0] < 0 || bounds[0] > bounds[1] || bounds[1] > 100))
    fail('post_processing.random_noise_percent', '范围应为 0..100');
}

export function parseStudio(raw: Record<string, unknown>): TemplateParseResult {
  try {
    const def = schema(raw, '');
    validate(def);
    const c = def.canvas;
    const template: LayoutTemplate = {
      id: def.id,
      version: def.version,
      status: def.status,
      studio: def,
      source: raw,
      canvas: {
        width: c.width,
        height: c.height,
        background: def.background ? '#FFFFFF' : c.background,
        ...(c.border ? {border:c.border} : {}),
        safeMargin: c.safe_margin,
        reservedZones: c.reserved_zones.map((z) => ({
          id: z.id,
          box: z.box,
          avoidFor: z.avoid_for.filter((r) => r !== 'text'),
        })),
      },
      textZones: def.text_zones.map((z) => ({
        id: z.id,
        role: z.role,
        box: z.box,
        fontStyle: z.font_style,
        align: z.align,
        maxLines: z.max_lines,
      })),
      slots: def.slots.map((s) => ({
        id: s.id,
        role: s.role,
        required: s.required,
        maxItems: s.max_items,
        zIndex: s.z_index,
        allowSourceReuse: Boolean(s.reuse_asset_from_slot || s.allow_source_reuse),
        sourceSelection: s.source_selection
          ? {
              productMatch: s.source_selection.product_match,
              expectedClass: s.source_selection.expected_class,
              viewTypes: s.source_selection.view_type ?? s.source_selection.preferred_view_types ?? [],
              framing: s.source_selection.framing ?? s.source_selection.preferred_framing ?? [],
              prefer: [
                ...(s.source_selection.prefer ?? []),
                ...(s.source_selection.selection_priority ?? []),
              ],
              exclude: s.source_selection.exclude ?? [],
            }
          : undefined,
      })),
      rules: {
        heroDominance: {
          minCanvasOccupancy: def.rules.hero_dominance?.min_canvas_occupancy ?? 0,
          targetCanvasOccupancy: def.rules.hero_dominance?.target_canvas_occupancy ?? [0, 1],
        },
        collision: {
          preventAlphaOverlap: def.rules.collision?.prevent_alpha_overlap ?? true,
          minGapPx: def.rules.collision?.min_gap_px ?? 0,
        },
        shadow: {
          enabled: def.rules.shadow?.enabled ?? false,
          opacity: ((def.rules.shadow?.opacity ?? 62) * 100) / 255,
          blur: def.rules.shadow?.blur ?? 7,
          offset: def.rules.shadow?.offset ?? [8, 12],
        },
        packageReadability: {
          required: def.rules.package_readability?.required ?? false,
          minVisibleRatio: 0,
        },
        text: {
          keepClearOfHero: def.rules.text?.keep_clear_of_hero ?? true,
          preferBlackOnWhite: def.rules.text?.prefer_black_on_white ?? true,
        },
        renderOrder: def.rules.layering?.render_order,
      },
    };
    return { template, warnings: [], issues: [] };
  } catch (error) {
    if (!(error instanceof Invalid)) throw error;
    return {
      template: null,
      warnings: [],
      issues: [{ path: error.path, message: String(raw.id ?? '模板') + ' ' + error.message }],
    };
  }
}

export function isStudioDefinition(raw: Record<string, unknown>): boolean {
  // Extension-authored closeups, decorative posters and cascade collages retain their historical solvers.
  if (
    !Array.isArray(raw.slots) ||
    (typeof raw.rules === 'object' && raw.rules !== null && 'collage' in raw.rules)
  )
    return false;
  return (
    raw.slots.some((s) => s && s.role === 'hero' && Array.isArray(s.variants)) ||
    (raw.slots.some((s) => s?.closeup) &&
      !raw.slots.some((s) => s?.fallbacks || s?.purpose || s?.role === 'secondary' || s?.role === 'accent'))
  );
}
