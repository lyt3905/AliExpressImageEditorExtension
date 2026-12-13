/** The editor dialect predates the studio contract. Keep its historical metadata field
 * while rejecting an unknown executable key at any nesting level. */
const allowed: Record<string, string> = {
  '': 'id version status canvas slots text_zones rules notes post_processing',
  canvas: 'background width height safe_margin reserved_zones border',
  'canvas.border': 'color width',
  'canvas.reserved_zones[]': 'id box avoid_for',
  'text_zones[]': 'id role box font_style align max_lines',
  'slots[]':
    'id role required max_items z_index purpose fit allow_source_reuse closeup variants fallbacks effects source_selection',
  'slots[].source_selection':
    'product_match expected_class view_type framing prefer exclude same_product_required preferred_view_types preferred_framing selection_priority',
  'slots[].closeup': 'viewport zoom anchor fit center_x clip_to_viewport',
  'slots[].variants[]': 'center max_size',
  'slots[].fallbacks[]': 'kind of opacity fill corner_radius carries',
  rules:
    'hero_dominance collision shadow package_readability text source_selection background_removal figure_integrity collage cascade fallback',
  'rules.hero_dominance': 'min_canvas_occupancy target_canvas_occupancy measure',
  'rules.collision':
    'allow_alpha_overlap prevent_alpha_overlap min_gap_px render_order min_pictures canvas_fill',
  'rules.collage':
    'allow_alpha_overlap prevent_alpha_overlap min_gap_px render_order min_pictures canvas_fill allow_canvas_overflow clip_to_canvas',
  'rules.collage.canvas_fill': 'min_union max_union min_hierarchy',
  'rules.collision.canvas_fill': 'min_union max_union min_hierarchy',
  'rules.shadow': 'enabled opacity blur offset',
  'rules.package_readability': 'required min_visible_ratio',
  'rules.text': 'keep_clear_of_hero prefer_black_on_white overlay_font_style',
  'rules.cascade': 'protect_head center_largest balance_margins max_shift',
  'rules.source_selection':
    'same_product_required distinct_source_images_required allow_same_product_multiple_views prefer_pose_diversity deduplicate_near_identical_images',
  'rules.figure_integrity':
    'preserve_original_geometry preserve_original_colors no_ai_redrawing no_nonuniform_scaling allow_partial_canvas_crop',
  'rules.background_removal':
    'enabled method preserve_original_product_pixels do_not_regenerate_product remove preserve preserve_translucent_accessories use_tight_alpha_bounds',
  'rules.fallback':
    'allow_two_pose_degraded_candidate never_duplicate_same_source_to_fill_slot prefer_clear_distinct_views',
  post_processing: 'random_noise random_noise_percent',
};
const paths = new Map(Object.entries(allowed).map(([k, v]) => [k, new Set(v.split(' '))]));
export function validateEditorKeys(
  value: unknown,
  report: (path: string, message: string) => void,
  kind = '',
  path = '',
): void {
  if (Array.isArray(value)) {
    value.forEach((v, index) => validateEditorKeys(v, report, kind + '[]', path + '[' + index + ']'));
    return;
  }
  const expected = paths.get(kind);
  if (!expected || !value || typeof value !== 'object') return;
  for (const [k, v] of Object.entries(value)) {
    const at = path ? path + '.' + k : k;
    if (!expected.has(k)) report(at, '未知的可执行字段 ' + k);
    else validateEditorKeys(v, report, kind ? kind + '.' + k : k, at);
  }
}
