import type { EditorMaterial } from '../../shared/types';
import type { AlphaProfile } from '../../services/composition/alpha';
import { opaqueProfile } from '../../services/composition/alpha';
import { PACKAGING_LABEL_PATTERN } from '../../services/composition/bind-materials';
import type { PlannerMaterial } from '../../services/composition/planner';
import type { StudioDefinition } from '../../services/composition/studio-schema';
import { nearDuplicate, type StudioMaterial } from '../../services/composition/studio-selection';
import type { LayoutTemplate } from '../../services/composition/types';
import type { MaterialFacts } from '../../services/composition/vision-binder';

export async function prepareStudioSources(input: {
  definition: StudioDefinition;
  materials: readonly EditorMaterial[];
  cutouts: readonly EditorMaterial[];
  facts: Record<string, MaterialFacts>;
  picks: Record<string, string>;
  preferred: Record<string, string>;
  skipped: readonly string[];
  heroId: string | null;
  boxId: string | null;
  profileFor: (material: EditorMaterial) => Promise<AlphaProfile>;
}) {
  const { definition, picks, preferred, facts, skipped } = input;
  const materials: StudioMaterial[] = [];
  const bindings: Record<string, string> = {};
  const originals = new Map(input.materials.filter(m => m.kind === 'original').map(m => [m.imageId, m]));
  const hasPanels = definition.slots.some(s => s.photo_panel);
  const linked = new Set(input.cutouts.map(m => m.imageId));
  const candidates = hasPanels
    ? [...input.cutouts, ...[...originals.values()].filter(m => !linked.has(m.imageId))]
    : input.cutouts;
  for (const material of candidates) {
    const id = material.id;
    if (skipped.includes(id) || facts[id]?.role === 'reject') continue;
    const manual = definition.slots.find((slot) => picks[slot.id] === id && !slot.reuse_asset_from_slot);
    const hint = definition.slots.find((slot) => preferred[slot.id] === id && !slot.reuse_asset_from_slot);
    const isBox = id === input.boxId || PACKAGING_LABEL_PATTERN.test(material.label);
    const role =
      manual?.role ??
      facts[id]?.role ??
      (isBox ? 'box' : id === input.heroId ? 'hero' : (hint?.role ?? 'support'));
    const vehicle =
      definition.rules.mode_balance?.support_role === 'vehicle' &&
      (manual?.role === 'support' || hint?.role === 'support');
    const assetKind =
      facts[id]?.assetKind ??
      (vehicle || /载具|车形态|alternate.mode|vehicle/i.test(material.label) ? 'alternate_mode' : undefined);
    if (manual) bindings[manual.id] = id;
    const original = hasPanels ? originals.get(material.imageId) : undefined;
    materials.push({
      ...facts[id],
      role,
      assetKind,
      ...(hint?.photo_panel ? {preferredPhotoSlot: hint.id} : {}),
      sourceId: material.imageId,
      materialId: id,
      blobId: material.blobId,
      kind: material.kind === 'original' ? 'original' : 'cutout',
      ...(original ? { original: {
        materialId: original.id, blobId: original.blobId, kind: 'original' as const,
        profile: opaqueProfile(original.width, original.height),
      } } : {}),
      label: material.label,
      profile: material.kind === 'original' ? opaqueProfile(material.width, material.height) : await input.profileFor(material),
    });
  }
  const hero = materials.find((m) => m.role === 'hero');
  let sceneOriginal: PlannerMaterial | undefined;
  if (definition.background && hero) {
    const original = input.materials.find((m) => m.imageId === hero.sourceId && m.kind === 'original');
    if (original)
      sceneOriginal = {
        materialId: original.id,
        blobId: original.blobId,
        kind: 'original',
        profile: opaqueProfile(original.width, original.height),
      };
  }
  return { materials, hero, sceneOriginal, bindings };
}

/** Select the historical editor slots using the same verified source identities and cutout evidence. */
export async function prepareEditorMaterials(input: {
  template: LayoutTemplate;
  cutouts: readonly EditorMaterial[];
  facts: Record<string, MaterialFacts>;
  picks: Record<string, string>;
  preferred: Record<string, string>;
  skipped: readonly string[];
  heroId: string | null;
  boxId: string | null;
  profileFor: (m: EditorMaterial) => Promise<AlphaProfile>;
}) {
  const { template } = input;
  const materialFor = (role: 'hero' | 'box', fallback: string | null) => {
    const slot = template.slots.find((s) => s.role === role);
    return (slot && input.picks[slot.id]) || fallback;
  };
  const heroId = materialFor('hero', input.heroId),
    boxId = materialFor('box', input.boxId);
  const materials: StudioMaterial[] = [];
  const rejects = new Set(input.skipped);
  const rules = template.source?.rules as
    | {
        source_selection?: { same_product_required?: boolean };
        background_removal?: { enabled?: boolean; remove?: string[] };
      }
    | undefined;
  const excluded = rules?.background_removal?.remove ?? [];
  for (const m of input.cutouts) {
    const facts = input.facts[m.id];
    if (
      rejects.has(m.id) ||
      facts?.role === 'reject' ||
      (rules?.source_selection?.same_product_required && facts?.sameProduct === false)
    )
      continue;
    if (
      rules?.background_removal?.enabled &&
      facts?.retainedElements?.some(
        (el) =>
          excluded.includes(el) ||
          excluded.includes(
            (
              {
                source_watermarks: 'source_image_watermarks',
                speech_bubbles: 'speech_bubble',
                support_stand: 'display_stand',
              } as Record<string, string>
            )[el],
          ),
      )
    )
      continue;
    const slot = template.slots.find((s) => input.picks[s.id] === m.id);
    const role =
      slot?.role === 'hero' || slot?.role === 'box'
        ? slot.role
        : m.id === heroId
          ? 'hero'
          : m.id === boxId
            ? 'box'
            : (facts?.role ?? 'support');
    materials.push({
      ...facts,
      role,
      sourceId: m.imageId,
      materialId: m.id,
      blobId: m.blobId,
      label: m.label,
      profile: await input.profileFor(m),
      kind: 'cutout',
    });
  }
  const byId = new Map(materials.map((m) => [m.materialId, m]));
  const hero = byId.get(heroId ?? '');
  if (!hero) throw new Error(template.id + ' 缺少可用主体素材');
  const box = byId.get(boxId ?? '') ?? null;
  const pool = materials
    .filter((m) => m !== hero && m !== box && m.role === 'support')
    .sort(
      (a, b) =>
        b.profile.sourceWidth * b.profile.sourceHeight - a.profile.sourceWidth * a.profile.sourceHeight,
    );
  const secondary = box ? null : (pool.find((m) => !nearDuplicate(m, hero)) ?? null);
  const order = template.rules.renderOrder ?? template.slots.map((s) => s.id);
  const slots = template.slots
    .filter((s) => s.role !== 'hero' && s.role !== 'box')
    .sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  const used: PlannerMaterial[] = [hero, ...(box ? [box] : [])];
  const supports: { slotId: string; material: StudioMaterial }[] = [];
  const reserved = new Set(Object.values(input.picks));
  for (const s of slots) {
    const fixed = input.picks[s.id];
    const eligible = (m: StudioMaterial) =>
      !reserved.has(m.materialId) &&
      !used.some(
        (b) => b.materialId === m.materialId || (template.rules.deduplicateNearImages && nearDuplicate(m, b)),
      );
    const preferred = byId.get(input.preferred[s.id]);
    const choice = fixed
      ? byId.get(fixed)
      : preferred?.role === 'support' && eligible(preferred)
        ? preferred
        : pool.find(eligible);
    if (fixed && !choice) throw new Error(template.id + ' 图位 ' + s.id + ' 的指定素材不可用');
    if (choice) {
      supports.push({ slotId: s.id, material: choice });
      if (s.purpose !== 'decorative_background') used.push(choice);
    }
  }
  return { hero, box, secondary, supports, studioMaterials: materials };
}
