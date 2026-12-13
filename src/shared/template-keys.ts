import catalog from '../services/composition/templates/catalog.generated.json';

function releasedKey(id: string): string {
  const entry = catalog.entries.find(row => row.definition.id === id);
  if (!entry) throw new Error(`公共模板清单缺少 ${id}`);
  return `${id}@${entry.definition.version}`;
}

// Preserve the original starting order, then follow the current public directory.
export const DEFAULT_TEMPLATE_KEY = releasedKey('hero_closeup_package_backdrop');
export const LEGACY_DEFAULT_KEY = 'hero_closeup_package_backdrop@1.4';
export const WHITE_COLLAGE = releasedKey('three_pose_figure_collage_white');
export const DARK_POSTER = releasedKey('dramatic_glow_character_poster');

export function isWhiteCollage(key: string | null | undefined): boolean {
  return key?.split('@')[0] === 'three_pose_figure_collage_white';
}

interface SourceRequirements {
  id: string;
  slots: readonly {
    required: boolean;
    allow_source_reuse?: boolean;
    reuse_asset_from_slot?: string;
    fallbacks?: readonly unknown[];
  }[];
  asset_fallbacks?: {required_slots: readonly string[]};
}

export function minimumSources(definition: SourceRequirements): number {
  if (isWhiteCollage(definition.id)) return 2;
  const independent = definition.slots.filter(slot => slot.required && !slot.allow_source_reuse &&
    !slot.reuse_asset_from_slot && !slot.fallbacks?.length);
  return Math.max(1, definition.asset_fallbacks?.required_slots.length ?? independent.length);
}

export const packagedRotation = catalog.entries.map(({definition, name}) => ({
  key: `${definition.id}@${definition.version}`, name, minimum: minimumSources(definition),
}));
