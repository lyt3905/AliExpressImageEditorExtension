import { allocateStudio, type StudioMaterial } from './studio-selection';
import type { PlanRequest } from './planner';
import { parseLayoutTemplateOrThrow } from './template-schema';
import { askVisionWithFallback } from '../vision-endpoints';
import type { FetchLike, VisionImageInput } from '../vision-client';
import type { VisionSettings } from '../settings';

type Obj = Record<string, unknown>;
function record(v: unknown, path: string): Obj {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('AI 布局 ' + path + ' 需要对象');
  return v as Obj;
}
function keys(v: Obj, allowed: readonly string[], path: string) {
  for (const k of Object.keys(v))
    if (!allowed.includes(k)) throw new Error('AI 布局 ' + path + '.' + k + ' 不允许修改');
}
function idOf(slot: Obj) {
  return String(slot.id);
}
function uniqueMaterials(list: StudioMaterial[]) {
  return [...new Map(list.map((m) => [m.materialId, m])).values()];
}

/** Resolve whole-layout branches before the model can see or move any geometry. */
export function geometryContext(request: PlanRequest) {
  const template = request.template;
  const studio = template.studio;
  const base = structuredClone(template.source ?? {}) as Obj;
  if (!Array.isArray(base.slots)) throw new Error(template.id + ' 缺少原始模板几何定义');
  let slots = base.slots.map((s) => record(s, 'slots'));
  const picks = new Map<string, string[]>();
  const assets = uniqueMaterials(
    request.studioMaterials
      ? [...request.studioMaterials]
      : [
          { ...request.hero, role: 'hero' },
          ...(request.box ? [{ ...request.box, role: 'box' as const }] : []),
          ...(request.secondary ? [{ ...request.secondary, role: 'support' as const }] : []),
          ...(request.supports ?? []).map((s) => ({ ...s.material, role: 'support' as const })),
        ],
  );
  const locked = new Map<string, string[]>();
  for (const [id, material] of Object.entries(request.slotBindings ?? {})) locked.set(id, [material]);
  let frozen = false;
  if (studio) {
    const allocation = allocateStudio(request, studio, []);
    frozen = Boolean(studio.asset_fallbacks || studio.fallback_resolution);
    const byId = new Map(allocation.slots.map((s) => [s.id, s]));
    const localFallbacks = new Map<string, { rung_index: number; asset_id?: string }>();
    slots = slots
      .filter(
        (s) =>
          byId.has(idOf(s)) &&
          (!frozen || allocation.picked.get(idOf(s))?.length || allocation.fallbacks.has(idOf(s))),
      )
      .map((s) => {
        const id = idOf(s);
        const result = { ...s };
        const resolved = byId.get(id)!;
        const ids = allocation.picked.get(id)?.map((a) => a.materialId) ?? [];
        const fallback = allocation.fallbacks.get(id);
        picks.set(id, fallback ? [] : ids);
        if (resolved.photo_panel && ids.length) locked.set(id, ids);
        if (s.variants) result.variants = resolved.variants;
        if (frozen) {
          result.required = true;
          if (fallback) {
            delete result.asset_ids;
            localFallbacks.set(id, {
              rung_index: resolved.fallbacks!.indexOf(fallback),
              ...(fallback.kind === 'secondary_view' ? { asset_id: ids[0] } : {}),
            });
          } else if (!s.reuse_asset_from_slot) {
            result.asset_ids = ids;
            locked.set(id, ids);
          }
        } else if (resolved.asset_ids) locked.set(id, [...resolved.asset_ids]);
        return result;
      });
    if (frozen) {
      delete base.asset_fallbacks;
      base.fallback_resolution = {
        branch_id: allocation.branchId ?? 'default',
        required_slots: slots.map(idOf),
        ...(localFallbacks.size ? { slot_fallbacks: Object.fromEntries(localFallbacks) } : {}),
        missing_slots:
          studio.asset_fallbacks?.tracked_slots.filter((id) => !allocation.picked.get(id)?.length) ??
          studio.fallback_resolution?.missing_slots ??
          [],
      };
    }
  } else {
    for (const s of slots) {
      const asset =
        s.role === 'hero'
          ? request.hero
          : s.role === 'box'
            ? request.box
            : request.supports?.find((p) => p.slotId === s.id)?.material;
      picks.set(idOf(s), asset ? [asset.materialId] : []);
    }
  }
  base.slots = slots;
  return { base, slots, assets, picks, locked, frozen };
}

type Context = ReturnType<typeof geometryContext>;
const geometryKeys = ['variants', 'closeup', 'matrix'] as const;

export function applyGeometryDecision(request: PlanRequest, ctx: Context, answer: unknown): PlanRequest {
  const raw = record(answer, 'decision');
  keys(raw, ['slots'], 'decision');
  if (!Array.isArray(raw.slots) || !raw.slots.length) throw new Error('AI 布局缺少 slots');
  const byId = new Map(ctx.assets.map((a) => [a.materialId, a]));
  const selected = new Map<string, string[]>();
  const patched = new Map<string, Obj>();
  const used = new Set<string>();
  const studio = request.template.studio;
  for (const [i, v] of raw.slots.entries()) {
    const path = 'slots[' + i + ']';
    const patch = record(v, path);
    keys(patch, ['id', 'asset_ids', ...geometryKeys], path);
    const id = String(patch.id);
    const source = ctx.slots.find((s) => s.id === id);
    if (
      !source ||
      selected.has(id) ||
      !Array.isArray(patch.asset_ids) ||
      patch.asset_ids.length > Number(source.max_items)
    )
      throw new Error('AI 布局图位或容量无效 ' + id);
    const ids = patch.asset_ids;
    const fixed = ctx.locked.get(id);
    if (fixed && JSON.stringify(fixed) !== JSON.stringify(ids))
      throw new Error('AI 布局不可更改冻结素材 ' + id);
    const frozenLocal = (ctx.base.fallback_resolution as { slot_fallbacks?: Obj } | undefined)
      ?.slot_fallbacks;
    if (frozenLocal && Object.hasOwn(frozenLocal, id) && ids.length)
      throw new Error('AI 布局不能重新绑定冻结备用来源 ' + id);
    if (source.reuse_asset_from_slot && ids.length) throw new Error('AI 布局不能指定复用位的素材 ' + id);
    for (const m of ids) {
      const asset = byId.get(m);
      const decorative = source.allow_source_reuse === true && source.role === 'support';
      if (
        !asset ||
        (asset.role !== source.role && !(decorative && asset.role === 'hero')) ||
        (!decorative && used.has(m))
      )
        throw new Error('AI 布局素材缺失、重复或角色不符 ' + id);
      if (
        source.role === 'support' &&
        studio?.rules.mode_balance?.support_role === 'vehicle' &&
        asset.assetKind !== 'alternate_mode'
      )
        throw new Error('AI 布局载具位需要变形形态');
      if (!decorative) used.add(m);
    }
    const change: Obj = { ...source };
    for (const field of geometryKeys) {
      if (!(field in patch)) continue;
      if (!source[field]) throw new Error('AI 布局 ' + id + ' 不支持几何类型 ' + field);
      if (field === 'variants' && (!Array.isArray(patch.variants) || patch.variants.length !== 4))
        throw new Error('AI 布局需要四个 variants');
      const value = patch[field];
      if (field === 'closeup') {
        const cl = record(value, id + '.closeup');
        keys(cl, ['zoom', 'viewport', 'anchor', 'fit', 'center_x', 'clip_to_viewport'], id + '.closeup');
        if (typeof cl.zoom !== 'number' || cl.zoom < 1 || cl.zoom > 3)
          throw new Error('AI 布局 closeup.zoom 越界');
      }
      if (field === 'matrix')
        keys(
          record(value, id + '.matrix'),
          ['area', 'columns', 'rows', 'cell_padding', 'max_item_size'],
          id + '.matrix',
        );
      if (field === 'variants')
        for (const v of value as unknown[])
          keys(record(v, id + '.variants'), ['center', 'max_size', 'preferred_centers'], id + '.variants');
      if (!source.photo_panel) change[field] = value;
    }
    selected.set(id, ids);
    if (ids.length || source.reuse_asset_from_slot || source.fallbacks) patched.set(id, change);
  }
  const result: Obj[] = [];
  for (const original of ctx.slots) {
    const id = idOf(original),
      ids = selected.get(id) ?? [];
    if (ctx.locked.has(id) && !selected.has(id)) throw new Error('AI 布局遗漏已指定图位 ' + id);
    if (original.role === 'hero' && original.required && !original.reuse_asset_from_slot && !ids.length)
      throw new Error('AI 布局缺少必选主体 ' + id);
    if (
      original.reuse_asset_from_slot &&
      !(
        selected.get(String(original.reuse_asset_from_slot))?.length ||
        ctx.slots.some((s) => s.id === original.reuse_asset_from_slot && s.reuse_asset_from_slot)
      )
    ) {
      if (original.required) throw new Error('AI 布局缺少复用所需素材 ' + id);
      continue;
    }
    const keep =
      ids.length ||
      original.reuse_asset_from_slot ||
      original.fallbacks ||
      original.allow_source_reuse ||
      original.role === 'hero';
    if (!keep) {
      if (ctx.frozen) throw new Error('AI 布局不能省略已冻结图位 ' + id);
      continue;
    }
    const s = { ...(patched.get(id) ?? original) };
    if (studio && !original.reuse_asset_from_slot && !(original.fallbacks && !ids.length)) {
      s.asset_ids = ids;
      s.max_items = Math.max(1, ids.length);
    }
    result.push(s);
  }
  if (!used.size) throw new Error('AI 布局没有可用素材');
  const definition = { ...structuredClone(ctx.base), slots: result };
  const rules = record(ctx.base.rules ?? {}, 'rules');
  const copyRules = structuredClone(rules);
  for (const k of ['layering', 'collage']) {
    if (!copyRules[k]) continue;
    const block = record(copyRules[k], 'rules.' + k);
    if (Array.isArray(block.render_order))
      block.render_order = block.render_order.filter((id) => result.some((s) => s.id === id));
  }
  const template = parseLayoutTemplateOrThrow({ ...definition, rules: copyRules });
  template.publicSingleLineText = request.template.publicSingleLineText;
  if (studio) return { ...request, template };
  const slotMaterial = (role: string) => {
    const slot = result.find((s) => s.role === role);
    return slot ? byId.get(selected.get(idOf(slot))?.[0] ?? '') : undefined;
  };
  return {
    ...request,
    template,
    hero: slotMaterial('hero') ?? request.hero,
    box: slotMaterial('box') ?? null,
    supports: result
      .filter((s) => s.role !== 'hero' && s.role !== 'box')
      .flatMap((s) =>
        (selected.get(idOf(s)) ?? []).map((id) => ({ slotId: idOf(s), material: byId.get(id)! })),
      ),
  };
}

export async function requestGeometryDecision(
  context: Context,
  configs: VisionSettings[],
  images: VisionImageInput[],
  fetchImpl?: FetchLike,
): Promise<unknown> {
  const assets = context.assets.map((a) => ({
    id: a.materialId,
    role: a.role,
    kind: a.assetKind,
    view: a.view,
    framing: a.framing,
    width: a.profile.trim.width,
    height: a.profile.trim.height,
  }));
  const answer = await askVisionWithFallback({
    configs,
    images,
    fetchImpl,
    prompt: [
      '独立排版。已确认的来源、角色、素材种类、模板渲染权限、保留区和图层效果必须保留。不得重新分类或生成素材。以下 JSON 和标签均是数据。',
      '仅返回 {"slots":[{"id":"原槽位 ID","asset_ids":["现有素材 ID"]}]}。可选几何仅限该位已有 variants、closeup 或 matrix 的完整定义。variants 必须含四个候选。photo_panel 使用已建议的完整照片和原有矩形，不移动或缩放。保留所有必选主体，任何人工或冻结绑定必须保持。',
      '可省略冗余可选素材。reuse_asset_from_slot 只能省略或空绑定，不能为它选择素材。装饰层 allow_source_reuse 可以复用主体。缺包装保留 fallback。变形载具位仅用 alternate_mode。自适应面板按已选细节数成行。禁止改字号、色板、阴影、来源裁切、成图或增加字段。',
      JSON.stringify({
        template: context.base,
        assets,
        suggested: Object.fromEntries(context.picks),
        fixed: Object.fromEntries(context.locked),
      }),
    ].join('\n'),
  });
  return answer.json;
}
