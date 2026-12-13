import type { PlannerMaterial, PlanRequest } from './planner';
import type { StudioDefinition, StudioSlot } from './studio-schema';
import { warning, type CompositionWarning } from './warnings';

export interface StudioMaterial extends PlannerMaterial {
  role: 'hero' | 'box' | 'support' | 'reject';
  original?: PlannerMaterial;
  preferredPhotoSlot?: string;
  assetKind?: 'alternate_mode' | 'accessory' | 'alternate_pose' | 'detail';
  sourceId?: string;
  sameProduct?: boolean;
  view?: string;
  framing?: string;
  duplicateGroup?: string;
  variantLabel?: string;
  retainedElements?: readonly string[];
}

export function nearDuplicate(left: PlannerMaterial, right: PlannerMaterial): boolean {
  if (
    left.blobId === right.blobId ||
    (left.sourceId && left.sourceId === right.sourceId) ||
    (left.duplicateGroup && left.duplicateGroup === right.duplicateGroup)
  )
    return true;
  const a = left.profile.thumbnailRGB,
    b = right.profile.thumbnailRGB;
  if (!a || !b || a.length !== b.length || !a.length) return false;
  const sums = [0, 0, 0];
  for (let i = 0; i < a.length; i++) sums[i % 3] += Math.abs(a[i] - b[i]);
  return Math.max(...sums) < (3 * a.length) / 3;
}

function rank(slot: StudioSlot, asset: StudioMaterial, used: StudioMaterial[], def: StudioDefinition) {
  const index = (list: string[] | undefined, value: string | undefined) => {
    const i = list?.indexOf(value ?? '') ?? -1;
    return i < 0 ? (list?.length ?? 0) : i;
  };
  const s = slot.source_selection;
  return (
    (slot.photo_panel && asset.preferredPhotoSlot === slot.id ? -1000000 : 0) +
    (slot.photo_panel && asset.assetKind !== 'accessory' ? 100000 : 0) +
    index(s?.view_type ?? s?.preferred_view_types, asset.view) * 10000 +
    index(s?.framing ?? s?.preferred_framing, asset.framing) * 100 +
    (def.rules.source_selection?.prefer_pose_diversity &&
    asset.view &&
    used.some((a) => a.view === asset.view)
      ? 10
      : 0) +
    (def.rules.matrix?.prefer_small_parts_over_duplicate_poses &&
    !['accessory', 'detail'].includes(asset.assetKind ?? '')
      ? 2
      : 0) +
    (def.rules.set_display?.support_can_show_alternate_colors_or_poses &&
    !['alternate_pose', 'alternate_mode'].includes(asset.assetKind ?? '')
      ? 1
      : 0)
  );
}

export function allocateStudio(request: PlanRequest, def: StudioDefinition, warnings: CompositionWarning[]) {
  const materials: StudioMaterial[] = request.studioMaterials
    ? [...request.studioMaterials]
    : [
        { ...request.hero, role: 'hero' },
        ...(request.box ? [{ ...request.box, role: 'box' as const }] : []),
        ...(request.secondary ? [{ ...request.secondary, role: 'support' as const }] : []),
        ...(request.supports ?? []).map((entry) => ({ ...entry.material, role: 'support' as const })),
      ];
  const picked = new Map<string, StudioMaterial[]>();
  const fallbacks = new Map<string, NonNullable<StudioSlot['fallbacks']>[number]>();
  const used: StudioMaterial[] = [];
  const rules = def.rules;
  const selection = rules.source_selection;
  const cleaning = rules.background_removal;
  const explicit = (s: StudioSlot) =>
    request.slotBindings?.[s.id] ? [request.slotBindings[s.id]] : s.asset_ids;
  const reserved = new Map<string, string>();
  for (const s of def.slots) for (const id of explicit(s) ?? []) reserved.set(id, s.id);
  const eligible = (s: StudioSlot, a: StudioMaterial) => {
    if (s.photo_panel) {
      if ((!a.original && a.kind !== 'original') || a.role !== 'support' ||
          a.assetKind === 'detail' || /close.?up|detail/i.test(a.framing ?? '')) return false;
    } else if (a.kind === 'original') return false;
    if (a.role === 'reject' || (a.role !== s.role && !(s.allow_source_reuse && a.role === 'hero')))
      return false;
    if (
      s.source_selection?.expected_class === 'figure' &&
      (a.role === 'box' || a.assetKind === 'accessory' || a.assetKind === 'detail')
    )
      return false;
    if (s.source_selection?.expected_class === 'package' && a.role !== 'box') return false;
    if (
      (selection?.same_product_required ||
        s.source_selection?.same_product_required ||
        s.source_selection?.product_match === 'same_product') &&
      a.sameProduct === false
    )
      return false;
    if (
      !s.photo_panel && cleaning?.enabled &&
      (a.kind !== 'cutout' ||
        a.retainedElements?.some((el) =>
          Object.entries(cleaning).some(([k, v]) => k === 'remove_' + el && v),
        ))
    )
      return false;
    if (
      s.role === 'support' &&
      rules.mode_balance?.support_role === 'vehicle' &&
      a.assetKind !== 'alternate_mode'
    )
      return false;
    if (
      s.role === 'support' &&
      rules.set_display?.support_can_show_alternate_colors_or_poses === false &&
      ['alternate_pose', 'alternate_mode'].includes(a.assetKind ?? '')
    )
      return false;
    return true;
  };
  const priority = (s: StudioSlot) =>
    s.placement === 'overlapping_stack' ? -1 : { hero: 0, box: 1, support: 2 }[s.role];
  const best = (s: StudioSlot) =>
    Math.min(1000000, ...materials.filter((a) => eligible(s, a)).map((a) => rank(s, a, [], def)));
  const slots = [...def.slots].sort(
    (a, b) =>
      Number(Boolean(a.allow_source_reuse)) - Number(Boolean(b.allow_source_reuse)) ||
      priority(a) - priority(b) ||
      best(a) - best(b) ||
      b.z_index - a.z_index,
  );
  const frozenLocal = def.fallback_resolution?.slot_fallbacks ?? {};
  type FrozenRung = { rung_index: number; asset_id?: string };
  const chooseFallback = (s: StudioSlot, items: StudioMaterial[], fixed?: FrozenRung) => {
    if (!s.fallbacks) return;
    for (const [index, rung] of s.fallbacks.entries()) {
      if (fixed && fixed.rung_index !== index) continue;
      if (rung.kind === 'secondary_view') {
        const secondary = materials
          .filter(
            (a) =>
              a.role === 'support' &&
              !reserved.has(a.materialId) &&
              a.sameProduct !== false &&
              a.assetKind !== 'accessory' &&
              a.assetKind !== 'detail' &&
              !used.some((b) => nearDuplicate(a, b)) &&
              eligible(s, { ...a, role: 'box' }) &&
              (!fixed || a.materialId === fixed.asset_id),
          )
          .sort(
            (a, b) =>
              b.profile.sourceWidth * b.profile.sourceHeight - a.profile.sourceWidth * a.profile.sourceHeight,
          )[0];
        if (!secondary) {
          if (fixed) throw new Error(def.id + ' ' + s.id + ' 冻结副视角不可用 ' + fixed.asset_id);
          continue;
        }
        items.push(secondary);
        used.push(secondary);
      }
      if (
        !fixed &&
        rung.kind === 'plate' &&
        rung.carries === 'model_code' &&
        !request.modelCode &&
        s.fallbacks.slice(index + 1).some((r) => r.kind === 'drop')
      )
        continue;
      fallbacks.set(s.id, rung);
      warnings.push(
        warning('box_material_missing', '图位 ' + s.id + ' 使用备用来源 ' + rung.kind, {
          slotId: s.id,
          kind: rung.kind,
        }),
      );
      return;
    }
  };
  const choose = (s: StudioSlot): StudioMaterial[] => {
    if (picked.has(s.id)) return picked.get(s.id)!;
    if (s.reuse_asset_from_slot) {
      const source = def.slots.find((item) => item.id === s.reuse_asset_from_slot)!;
      const items = choose(source);
      picked.set(s.id, items);
      return items;
    }
    if (Object.hasOwn(frozenLocal, s.id)) {
      const empty: StudioMaterial[] = [];
      picked.set(s.id, empty);
      return empty;
    }
    const ids = explicit(s);
    const candidates = ids
      ? ids.flatMap((id) => {
          const a = materials.find((m) => m.materialId === id);
          if (!a || !eligible(s, a)) {
            if (s.photo_panel) return [];
            throw new Error(def.id + ' ' + s.id + ' 指定素材缺失或角色不符 ' + id);
          }
          return [a];
        })
      : materials
          .filter(
            (a) => eligible(s, a) && (!reserved.has(a.materialId) || reserved.get(a.materialId) === s.id),
          )
          .sort(
            (a, b) =>
              (s.allow_source_reuse ? Number(used.includes(a)) - Number(used.includes(b)) : 0) ||
              rank(s, a, used, def) - rank(s, b, used, def),
          );
    const items: StudioMaterial[] = [];
    for (const a of candidates) {
      if (
        (!s.allow_source_reuse || items.some((b) => b.materialId === a.materialId)) &&
        used.some(
          (b) =>
            b.materialId === a.materialId ||
            (s.photo_panel && ((a.sourceId && a.sourceId === b.sourceId) ||
              (a.original?.blobId && a.original.blobId === b.original?.blobId))) ||
            ((selection?.distinct_source_images_required ||
              selection?.never_duplicate_same_source_to_fill_slot) &&
              a.sourceId &&
              b.sourceId === a.sourceId) ||
            (selection?.deduplicate_near_identical_images &&
              ((a.duplicateGroup && a.duplicateGroup === b.duplicateGroup) || nearDuplicate(a, b))) ||
            (selection?.allow_same_product_multiple_views === false && a.sameProduct && b.sameProduct),
        )
      )
        continue;
      items.push(a);
      used.push(a);
      if (items.length === s.max_items) break;
    }
    if (ids && !s.photo_panel && items.length !== ids.length) throw new Error(def.id + ' ' + s.id + ' 指定素材重复');
    if (!items.length && !def.asset_fallbacks && !def.fallback_resolution) chooseFallback(s, items);
    picked.set(s.id, items);
    return items;
  };
  for (const s of slots) choose(s);
  const config = def.asset_fallbacks;
  const missing = config?.tracked_slots.filter((id) => !picked.get(id)?.length) ?? [];
  const branch = config?.branches.find(
    (b) => b.missing_slots.length === missing.length && b.missing_slots.every((id) => missing.includes(id)),
  );
  const id = config ? (branch?.id ?? 'default') : def.fallback_resolution?.branch_id;
  if (id) warnings.push(warning('asset_fallback', '素材分支 ' + id, { missingSlots: missing }));
  for (const required of config?.required_slots ?? def.fallback_resolution?.required_slots ?? []) {
    const slot = def.slots.find((s) => s.id === required);
    if (
      !picked.get(required)?.length &&
      !Object.hasOwn(frozenLocal, required) &&
      !(def.fallback_resolution && slot?.reuse_asset_from_slot)
    )
      throw new Error(def.id + ' 缺少所需素材 ' + required);
  }
  // Selection visits each dependency before adding its dependent to the map.
  const orderedSlots = new Map(slots.map((s) => [s.id, s]));
  const retained = [...picked.keys()]
    .map((id) => orderedSlots.get(id)!)
    .filter((s) => !branch?.omit_slots.includes(s.id))
    .map((s) => {
      const patch = branch?.slots.find((p) => p.id === s.id);
      return patch ? { ...s, variants: patch.variants } : s;
    });
  if (config || def.fallback_resolution) {
    // Resolve local ladders only after all surviving independent slots have their genuine sources.
    if (branch?.omit_slots.length) {
      const active = new Set(retained.map((s) => s.id));
      for (const [assetId, slotId] of reserved) if (!active.has(slotId)) reserved.delete(assetId);
      picked.clear();
      used.length = 0;
      for (const s of slots) if (active.has(s.id)) choose(s);
    }
    for (const s of retained) {
      if (s.reuse_asset_from_slot) {
        picked.set(s.id, picked.get(s.reuse_asset_from_slot) ?? []);
        continue;
      }
      const items = picked.get(s.id)!;
      if (!items.length && (config || Object.hasOwn(frozenLocal, s.id)))
        chooseFallback(s, items, frozenLocal[s.id]);
    }
  }
  if (
    (selection || cleaning || retained.some((s) => s.source_selection)) &&
    used.some((a) => a.sameProduct === undefined)
  ) {
    warnings.push(warning('source_selection_degraded', '部分素材缺少同商品或视角识别结果，按可用角色排版'));
  }
  for (const s of retained)
    if (!picked.get(s.id)?.length && !fallbacks.has(s.id)) {
      if (s.required && (s.photo_panel || s.role === 'hero' || selection?.fallback_to_two_pose_layout === false))
        throw new Error(def.id + ' 缺少所需素材 ' + s.id);
      warnings.push(warning('support_slot_empty', '图位 ' + s.id + ' 缺少可用素材', { slotId: s.id }));
    }
  return { slots: retained, picked, branchId: id, fallbacks };
}
