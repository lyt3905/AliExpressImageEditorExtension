import type { StudioMaterial } from './studio-selection';

export type MaterialFacts = Pick<
  StudioMaterial,
  | 'role'
  | 'assetKind'
  | 'sameProduct'
  | 'view'
  | 'framing'
  | 'duplicateGroup'
  | 'variantLabel'
  | 'retainedElements'
>;

export function normalizeFacts(raw: unknown): MaterialFacts | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const v = raw as Record<string, unknown>;
  const role = v.role;
  if (role !== 'hero' && role !== 'support' && role !== 'box' && role !== 'reject') return undefined;
  const kind = v.assetKind ?? v.kind;
  const word = (s: unknown) =>
    typeof s === 'string' && s.trim() && s.length <= 120 && !/[\u0000-\u001f]/.test(s) ? s.trim() : undefined;
  const same = v.sameProduct ?? v.same_product;
  const retained = v.retainedElements ?? v.retained_elements;
  return {
    role,
    assetKind:
      kind === 'alternate_mode' || kind === 'alternate_pose' || kind === 'detail' || kind === 'accessory'
        ? kind
        : undefined,
    sameProduct: typeof same === 'boolean' ? same : undefined,
    view: word(v.view),
    framing: word(v.framing),
    duplicateGroup: word(v.duplicateGroup ?? v.duplicate_group),
    variantLabel: word(v.variantLabel ?? v.variant_label),
    retainedElements: Array.isArray(retained)
      ? retained.map(word).filter((s): s is string => Boolean(s))
      : undefined,
  };
}
