import { expect, it } from 'vitest';
import catalog from '../../src/services/composition/templates/catalog.generated.json';
import { planToLayers } from '../../src/editor/state/compose-emit';
import { prepareEditorMaterials, prepareStudioSources } from '../../src/editor/state/studio-sources';
import { applyGeometryDecision, geometryContext } from '../../src/services/composition/geometry-decision';
import { opaqueProfile } from '../../src/services/composition/alpha';
import { parseBindingAnswer } from '../../src/services/composition/vision-binder';
import {
  parseLayoutTemplate,
  parseLayoutTemplateOrThrow,
} from '../../src/services/composition/template-schema';
import { buildCompositionPlan } from '../../src/services/composition/planner';

const variants = (x: number, y: number, w: number, h: number) =>
  [0, 1, 2, 3].map((i) => ({ center: [x + i, y], max_size: [w, h] }));
const base = {
  id: 'spec-example',
  version: '1.0',
  status: 'draft',
  canvas: { width: 800, height: 800, safe_margin: 20, background: '#FFFFFF', reserved_zones: [] },
  slots: [
    {
      id: 'hero',
      role: 'hero',
      required: true,
      max_items: 1,
      z_index: 4,
      variants: variants(300, 400, 300, 600),
    },
    {
      id: 'details',
      role: 'support',
      required: false,
      max_items: 3,
      z_index: 1,
      placement: 'matrix',
      matrix: { area: [560, 30, 780, 720], columns: 1, rows: 3, cell_padding: 8, max_item_size: [196, 170] },
      panel: {
        adaptive_rows: true,
        border_color: '#AABBCC',
        background: '#EEEEEE',
        border_width: 2,
        radius: 10,
        gap: 14,
      },
    },
  ],
  rules: { collision: { prevent_alpha_overlap: true, min_gap_px: 4 } },
};
const asset = (id: string, w = 100, h = 100) => ({
  materialId: id,
  blobId: id,
  kind: 'cutout' as const,
  profile: opaqueProfile(w, h),
});
const hero = asset('robot');
const render = (raw: unknown, supports: { slotId: string; material: typeof hero }[] = []) =>
  buildCompositionPlan({ template: parseLayoutTemplateOrThrow(raw), hero, supports, variant: 1 });

it('uses separate full originals with contain and cover and keeps the canvas border on top', async () => {
  const photoSlot = (id: string, y: number, fit: string) => ({
    id, role:'support', required:true, max_items:1, z_index:1, photo_panel:{fit}, variants:variants(180,y,300,200),
  });
  const raw = {...base, canvas:{...base.canvas,border:{color:'#FFD300',width:6}},
    slots:[{...base.slots[0],variants:variants(600,400,280,720)},photoSlot('top',210,'contain'),photoSlot('bottom',590,'cover')]};
  const template = parseLayoutTemplateOrThrow(raw);
  const material = (imageId: string, kind: 'cutout'|'original', width=100, height=100) => ({
    imageId, id:imageId+'-'+kind, blobId:imageId+'-'+kind, kind, width, height, label:imageId, url:'',
  });
  const cutouts = ['robot','no-original','a','b'].map(id=>material(id,'cutout'));
  const sources = await prepareStudioSources({definition:template.studio!, cutouts,
    materials:[...cutouts,material('a','original',400,200),material('b','original',100,200)],
    picks:{}, preferred:{}, skipped:[], heroId:'robot-cutout',boxId:null,facts:{},
    profileFor: async m=>opaqueProfile(m.width,m.height)});
  const plan = buildCompositionPlan({template,hero:sources.hero!,studioMaterials:sources.materials});
  const top = plan.images.find(i=>i.slotId==='top')!;
  expect(top).toMatchObject({kind:'original',materialId:'a-original',sourceWidth:400,sourceHeight:200,x:180,y:210,scale:0.75});
  expect(top.crop).toBeUndefined();
  expect(plan.images.find(i=>i.slotId==='bottom')).toMatchObject({kind:'original',materialId:'b-original',x:180,y:590,crop:{x:0,width:100}});
  expect(planToLayers(plan).at(-1)).toMatchObject({kind:'plate',canvasBorder:true,fill:'transparent',stroke:'#FFD300',strokeWidth:6,width:794,height:794});
  expect(()=>buildCompositionPlan({template,hero:sources.hero!,studioMaterials:sources.materials.filter(m=>m.sourceId!=='b')})).toThrow(/bottom/);
  const optional = parseLayoutTemplateOrThrow({...raw, slots:raw.slots.map(s => s.id==='bottom' ?
    {...s, required:false, asset_ids:['no-original-cutout']} : s)});
  const omitted = buildCompositionPlan({template:optional,hero:sources.hero!,studioMaterials:sources.materials});
  expect(omitted.images.map(i=>i.slotId)).not.toContain('bottom');
  expect(omitted.warnings.some(w=>w.code==='support_slot_empty')).toBe(true);
});

it('packs only actual detail images and releases the empty panel column', () => {
  const single = render(base, [{ slotId: 'details', material: asset('face') }]);
  expect(single.images.find((image) => image.materialId === 'face')).toMatchObject({ x: 670, y: 375 });
  expect(single.plates.some((plate) => plate.stroke === '#AABBCC')).toBe(true);
  expect(single.plates.some((plate) => plate.fill === '#EEEEEE')).toBe(true);
  const empty = render(base);
  expect(empty.plates).toHaveLength(0);
  expect(empty.images[0]).toMatchObject({ x: 400, scale: 6 });
});
it('places every matrix item in row-major order and preserves selected ids', () => {
  const matrix = {
    ...base.slots[1],
    panel: undefined,
    matrix: { area: [400, 0, 800, 400], columns: 2, rows: 2, cell_padding: 8, max_item_size: [100, 100] },
  };
  const plan = render(
    { ...base, slots: [base.slots[0], matrix] },
    ['a', 'b', 'c'].map((id) => ({ slotId: 'details', material: asset(id) })),
  );
  expect(plan.images.filter((i) => i.slotId === 'details').map((i) => [i.materialId, i.x, i.y])).toEqual([
    ['a', 500, 100],
    ['b', 700, 100],
    ['c', 500, 300],
  ]);
});
it('uses the candidate variant and the same bound package for an explicitly reused layer', () => {
  const box = { ...base.slots[0], id: 'box', role: 'box', variants: variants(100, 100, 80, 80) };
  const back = {
    ...box,
    id: 'back',
    z_index: -2,
    reuse_asset_from_slot: 'box',
    variants: variants(680, 100, 80, 80),
    blur_radius: 4,
  };
  const template = parseLayoutTemplateOrThrow({ ...base, slots: [base.slots[0], back, box] });
  const plan = buildCompositionPlan({ template, hero, box: asset('boxA'), variant: 3 });
  expect(plan.images.find((i) => i.slotId === 'back')).toMatchObject({
    materialId: 'boxA',
    x: 682,
    zIndex: -2,
    blurRadius: 4,
  });
});

it('resolves the missing vehicle before applying the branch hero geometry', () => {
  const vehicle = { ...base.slots[0], id: 'vehicle', role: 'support' };
  const raw = {
    ...base,
    slots: [base.slots[0], vehicle],
    rules: { mode_balance: { support_role: 'vehicle' } },
    asset_fallbacks: {
      required_slots: ['hero'],
      tracked_slots: ['vehicle'],
      branches: [
        {
          id: 'hero_only',
          missing_slots: ['vehicle'],
          omit_slots: ['vehicle'],
          slots: [{ id: 'hero', variants: variants(400, 400, 600, 600) }],
        },
      ],
    },
  };
  const template = parseLayoutTemplateOrThrow(raw);
  const plan = buildCompositionPlan({
    template,
    hero,
    studioMaterials: [
      { ...hero, role: 'hero' },
      { ...asset('sword'), role: 'support', assetKind: 'accessory' },
    ],
  });
  expect(plan.diagnostics.branchId).toBe('hero_only');
  expect(plan.images).toHaveLength(1);
  expect(plan.images[0]).toMatchObject({ materialId: 'robot', x: 400, scale: 6 });
});

it('keeps original scene imagery separate from the cutout and converts from 1200 to editor coordinates', () => {
  const raw = {
    ...base,
    canvas: { ...base.canvas, width: 1200, height: 1200, safe_margin: 0, background: 'full_bleed_scene' },
    background: {
      type: 'scene',
      treatment: 'slightly_defocused_environment',
      lighting: 'dramatic_but_product_readable',
      blur_radius: 9,
    },
    slots: [{ ...base.slots[0], variants: variants(600, 600, 600, 900) }],
  };
  const plan = buildCompositionPlan({
    template: parseLayoutTemplateOrThrow(raw),
    hero,
    sceneOriginal: { ...asset('scene', 900, 600), kind: 'original' },
  });
  expect(plan.images.find((i) => i.materialId === 'scene')).toMatchObject({
    x: 400,
    y: 400,
    sceneLighting: true,
    blurRadius: 6,
    crop: { x: 150, y: 0, width: 600, height: 600 },
  });
  expect(plan.images.find((i) => i.materialId === 'robot')).toMatchObject({ x: 400, y: 400, scale: 4 });
});
it('crops normalized coordinates inside the alpha trim and applies the authored stretch', () => {
  const template = parseLayoutTemplateOrThrow({
    ...base,
    slots: [
      {
        ...base.slots[0],
        variants: variants(400, 400, 300, 600),
        source_crop: [0.25, 0, 0.75, 0.5],
        stretch: { x: 1.2, y: 1 },
      },
    ],
  });
  const padded = {
    ...hero,
    profile: {
      ...hero.profile,
      sourceWidth: 200,
      sourceHeight: 240,
      trim: { left: 20, top: 50, width: 100, height: 160 },
    },
  };
  const plan = buildCompositionPlan({ template, hero: padded });
  expect(plan.images[0]).toMatchObject({
    crop: { x: 45, y: 50, width: 50, height: 80 },
    sourceWidth: 50,
    sourceHeight: 80,
    stretch: { x: 1.2, y: 1 },
    scale: 5,
  });
});

it('preserves vehicle and package-label evidence including a box-only catalog', () => {
  const answer = parseBindingAnswer(
    {
      hero: null,
      package: 'A',
      package_found: true,
      facts: {
        A: { role: 'box', variant_label: 'RX-78', same_product: true },
        B: { role: 'support', kind: 'alternate_mode', view: 'side', same_product: true },
      },
    },
    [
      { key: 'A', materialId: 'carton' },
      { key: 'B', materialId: 'car' },
    ],
  );
  expect(answer).toMatchObject({
    heroId: null,
    boxId: 'carton',
    facts: {
      carton: { role: 'box', variantLabel: 'RX-78' },
      car: { assetKind: 'alternate_mode', view: 'side' },
    },
  });
});
it('disallows near-duplicate cutouts from simulating two different detail panels', () => {
  const template = parseLayoutTemplateOrThrow({
    ...base,
    rules: { source_selection: { deduplicate_near_identical_images: true } },
  });
  const data = (id: string, v: number) => ({
    ...asset(id),
    profile: { ...asset(id).profile, thumbnailRGB: new Uint8ClampedArray(12).fill(v) },
  });
  const plan = buildCompositionPlan({
    template,
    hero,
    studioMaterials: [
      { ...hero, role: 'hero' },
      { ...data('a', 80), role: 'support' },
      { ...data('b', 81), role: 'support' },
    ],
  });
  expect(plan.images.filter((i) => i.slotId === 'details')).toHaveLength(1);
});

it.each(catalog.entries.map((e) => [e.definition.id, e.definition] as const))(
  'emits editable product layers for public %s',
  (_id, definition) => {
    const template = parseLayoutTemplateOrThrow(definition);
    const box = asset('carton', 160, 120);
    const supports = template.slots
      .filter((s) => s.role !== 'hero' && s.role !== 'box')
      .map((s, i) => ({ slotId: s.id, material: asset('view' + i, 180, 210) }));
    const plan = buildCompositionPlan({
      template,
      hero: asset('robot', 200, 220),
      box,
      supports,
      measure: (s, f) => s.length * f.size * 0.5,
      modelCode: 'A-15',
      studioMaterials: [
        { ...asset('robot', 200, 220), role: 'hero' },
        { ...box, role: 'box', variantLabel: 'A-15' },
        { ...asset('car', 200, 90), role: 'support', assetKind: 'alternate_mode' },
        ...supports.map(({ material }) => ({
          ...material,
          role: 'support' as const,
          assetKind: 'detail' as const,
        })),
      ],
    });
    expect(planToLayers(plan).some((l) => l.kind === 'cutout')).toBe(true);
  },
);

it('applies four AI geometries to a task copy after classification', () => {
  const template = parseLayoutTemplateOrThrow(base);
  const request = { template, hero, variant: 2, studioMaterials: [{ ...hero, role: 'hero' as const }] };
  const context = geometryContext(request);
  const next = applyGeometryDecision(request, context, {
    slots: [{ id: 'hero', asset_ids: ['robot'], variants: variants(400, 300, 200, 200) }],
  });
  const plan = buildCompositionPlan(next);
  expect(plan.images[0]).toMatchObject({ x: 401, y: 300, scale: 2 });
  expect(buildCompositionPlan(request).images[0].y).toBe(400);
  for (const decision of [
    { slots: [{ id: 'hero', asset_ids: ['missing'] }] },
    { slots: [{ id: 'hero', asset_ids: ['robot'], matrix: base.slots[1].matrix }] },
    { rules: { collision: false }, slots: [] },
    { slots: [{ id: 'hero', asset_ids: ['robot'], variants: variants(400, 300, 5000, 400) }] },
  ])
    expect(() => applyGeometryDecision(request, context, decision)).toThrow();
});

it('rejects undeclared geometry rules for a legacy-style poster', () => {
  const poster = catalog.entries.find(
    (e) => e.definition.id === 'dramatic_glow_character_poster',
  )!.definition;
  expect(
    parseLayoutTemplate({ ...poster, rules: { ...poster.rules, explode: { radius: 4 } } }).issues.map(
      (i) => i.path,
    ),
  ).toContain('rules.explode');
});
it('uses the hero photo when a decorative backdrop explicitly permits reuse', () => {
  const template = parseLayoutTemplateOrThrow(
    catalog.entries.find((e) => e.definition.id === 'dramatic_glow_character_poster')!.definition,
  );
  const plan = buildCompositionPlan({ template, hero });
  expect(plan.images.find((i) => i.slotId === 'backdrop')).toMatchObject({
    materialId: 'robot',
    decorative: true,
  });
});
it('deduplicates visible colour evidence in the white pose collage', () => {
  const template = parseLayoutTemplateOrThrow(
    catalog.entries.find((e) => e.definition.id === 'three_pose_figure_collage_white')!.definition,
  );
  const p = { ...hero.profile, thumbnailRGB: new Uint8ClampedArray(12).fill(125) };
  const plan = buildCompositionPlan({
    template,
    hero: { ...hero, profile: p },
    supports: [{ slotId: 'rear_view_background', material: { ...asset('other-id'), profile: p } }],
  });
  expect(plan.images).toHaveLength(0);
  expect(plan.warnings.some((w) => w.code === 'not_enough_pictures')).toBe(true);
});
it('uses only an independent closeup fallback then omits a caption plate without a caption', () => {
  const template = parseLayoutTemplateOrThrow(
    catalog.entries.find((e) => e.definition.id === 'hero_closeup_package_backdrop')!.definition,
  );
  const p = { ...hero.profile, thumbnailRGB: new Uint8ClampedArray(12).fill(125) };
  const plan = buildCompositionPlan({
    template,
    hero: { ...hero, profile: p },
    secondary: { ...asset('same-photo'), profile: p },
  });
  expect(plan.diagnostics.boxFallback).toBe('drop');
  expect(plan.plates).toHaveLength(0);
});

it('combines alpha occupancy, adaptive panels and editable slot effects in one custom definition', () => {
  const template = parseLayoutTemplateOrThrow({
    ...base,
    slots: [
      { ...base.slots[0], effects: { outline_width: 4, brightness: 0.15 } },
      { ...base.slots[1], effects: { opacity: 0.42, grayscale: true } },
    ],
    rules: { hero_dominance: { measure: 'visible_alpha_pixels_after_canvas_clip' } },
  });
  const plan = buildCompositionPlan({
    template,
    hero: { ...hero, profile: { ...hero.profile, density: 0.25, mask: [0.25] } },
    supports: [{ slotId: 'details', material: asset('inset') }],
  });
  expect(plan.diagnostics.heroOccupancy).toBeCloseTo((300 * 300 * 0.25) / (800 * 800));
  expect(plan.plates).toHaveLength(1);
  const layers = planToLayers(plan);
  expect(layers.find((l) => l.kind === 'cutout' && l.materialId === 'robot')).toMatchObject({
    effects: { outlineWidth: 4, brightness: 0.15 },
  });
  expect(layers.find((l) => l.kind === 'cutout' && l.materialId === 'inset')).toMatchObject({
    effects: { opacity: 0.42, grayscale: true },
  });
});
it.each(['hero_closeup_package_backdrop', 'three_pose_figure_collage_white'])(
  'preserves private %s post-processing in the output plan',
  (id) => {
    const source = catalog.entries.find((e) => e.definition.id === id)!.definition;
    const template = parseLayoutTemplateOrThrow({
      ...source,
      post_processing: { random_noise: true, random_noise_percent: [7, 13] },
    });
    const plan = buildCompositionPlan({ template, hero });
    expect(plan.postProcessing).toEqual({ randomNoise: true, randomNoisePercent: [7, 13] });
  },
);

it.each([
  'dramatic_glow_character_poster',
  'hero_closeup_package_backdrop',
  'three_pose_figure_collage_white',
])('produces distinct bounded editor candidates for %s', (id) => {
  const template = parseLayoutTemplateOrThrow(
    catalog.entries.find((e) => e.definition.id === id)!.definition,
  );
  const supports = template.slots
    .filter((s) => s.role === 'support')
    .map((s) => ({ slotId: s.id, material: asset(s.id, 80, 120) }));
  const candidates = [1, 2, 3, 4].map(
    (variant) =>
      buildCompositionPlan({ template, hero, variant, supports }).images.find((i) => i.role === 'hero')!,
  );
  expect(new Set(candidates.map((i) => [i.x, i.y, i.scale].join('/'))).size).toBe(4);
});

it('selects an independent clean secondary when the largest spare image is a duplicate', async () => {
  const template = parseLayoutTemplateOrThrow(
    catalog.entries.find((e) => e.definition.id === 'hero_closeup_package_backdrop')!.definition,
  );
  const cutouts = ['hero', 'dupe', 'valid', 'foreign'].map((id, i) => ({
    id,
    imageId: id,
    blobId: id,
    kind: 'cutout' as const,
    width: 300 - i,
    height: 200,
    url: '',
    label: id,
  }));
  const sources = await prepareEditorMaterials({
    template,
    cutouts,
    heroId: 'hero',
    boxId: null,
    picks: {},
    preferred: {},
    skipped: [],
    facts: {
      hero: { role: 'hero', duplicateGroup: 'a' },
      dupe: { role: 'support', duplicateGroup: 'a' },
      foreign: { role: 'reject' },
    },
    profileFor: async () => hero.profile,
  });
  expect(sources.secondary?.materialId).toBe('valid');
  expect(sources.studioMaterials.map((a) => a.materialId)).not.toContain('foreign');
});

it('keeps sparse opaque pixels when reducing a 128×128 alpha mask', () => {
  const template = parseLayoutTemplateOrThrow({
    ...base,
    slots: [base.slots[0]],
    rules: { hero_dominance: { measure: 'visible_alpha_pixels_after_canvas_clip' } },
  });
  const mask = Array.from({ length: 128 * 128 }, (_, i) => (i % 128 === 0 ? 1 : 0));
  const plan = buildCompositionPlan({
    template,
    hero: { ...hero, profile: { ...hero.profile, mask, maskSize: 128, density: 1 / 128 } },
  });
  expect(plan.diagnostics.heroOccupancy).toBeCloseTo((300 * 300) / (128 * 800 * 800), 8);
});
it('rejects an unattainable hard alpha minimum and identifies the required hero', () => {
  const template = parseLayoutTemplateOrThrow({
    ...base,
    slots: [base.slots[0]],
    rules: {
      hero_dominance: { min_canvas_occupancy: 0.4, measure: 'visible_alpha_pixels_after_canvas_clip' },
    },
  });
  expect(() => buildCompositionPlan({ template, hero })).toThrow(/hero/);
  expect(() =>
    buildCompositionPlan({ template, hero, studioMaterials: [{ ...asset('box'), role: 'box' }] }),
  ).toThrow(/hero/);
});
it('rejects inconsistent immutable branch bindings and changes to a retained reuse source', () => {
  const invalid = {
    ...base,
    fallback_resolution: { branch_id: 'final', required_slots: ['hero'], missing_slots: [] },
  };
  expect(parseLayoutTemplate(invalid).template).toBeNull();
  const reused = { ...base.slots[0], id: 'copy', role: 'hero', reuse_asset_from_slot: 'hero' };
  const duplicate = {
    ...base,
    slots: [
      { ...base.slots[0], asset_ids: ['foo'] },
      { ...reused, asset_ids: ['bar'] },
    ],
  };
  expect(parseLayoutTemplate(duplicate).template).toBeNull();
});

it('executes box fallback ladders on ordinary studio variant layouts', () => {
  const box = {
    ...base.slots[0],
    id: 'box',
    role: 'box',
    required: false,
    z_index: 2,
    variants: variants(675, 160, 160, 180),
    fallbacks: [
      { kind: 'secondary_view' },
      { kind: 'plate', fill: '#F1F1F1', corner_radius: 6, carries: 'model_code' },
      { kind: 'drop' },
    ],
  };
  const template = parseLayoutTemplateOrThrow({ ...base, slots: [base.slots[0], box] });
  const options = {
    template,
    hero,
    measure: (s: string, f: { size: number }) => s.length * f.size * 0.55,
    modelCode: 'AB-2',
  };
  expect(
    buildCompositionPlan({ ...options, box: asset('carton') }).images.find((i) => i.slotId === 'box')
      ?.materialId,
  ).toBe('carton');
  const other = buildCompositionPlan({ ...options, secondary: asset('rear') });
  expect(other.images.find((i) => i.slotId === 'box')?.materialId).toBe('rear');
  expect(other.diagnostics.boxFallback).toBe('secondary_view');
  const plate = buildCompositionPlan({
    ...options,
    studioMaterials: [
      { ...hero, role: 'hero' },
      { ...asset('gun'), role: 'support', assetKind: 'accessory' },
    ],
  });
  expect(plate.plates[0]).toMatchObject({ slotId: 'box', fill: '#F1F1F1', cornerRadius: 6 });
  expect(plate.texts[0]).toMatchObject({ zoneId: 'box:plate', text: 'AB-2' });
  expect(buildCompositionPlan({ ...options, modelCode: null }).diagnostics.boxFallback).toBe('drop');
});
it('uses editor view and framing hints to order a studio slot and rejects the wrong product', () => {
  const selection = {
    expected_class: 'figure',
    product_match: 'same_product',
    view_type: ['rear'],
    framing: ['full'],
    prefer: ['适合背面'],
    exclude: ['包装'],
  };
  const template = parseLayoutTemplateOrThrow({
    ...base,
    slots: [base.slots[0], { ...base.slots[1], max_items: 1, source_selection: selection }],
  });
  const images = buildCompositionPlan({
    template,
    hero,
    studioMaterials: [
      { ...hero, role: 'hero' },
      { ...asset('different'), role: 'support', sameProduct: false, view: 'rear', framing: 'full' },
      { ...asset('front'), role: 'support', sameProduct: true, view: 'front', framing: 'full' },
      { ...asset('back'), role: 'support', sameProduct: true, view: 'rear', framing: 'full' },
    ],
  }).images;
  expect(images.find((i) => i.slotId === 'details')?.materialId).toBe('back');
});

it('executes explicit reuse and figure-class filtering on ordinary studio support slots', () => {
  const slot = {
    ...base.slots[0],
    id: 'echo',
    role: 'support',
    allow_source_reuse: true,
    variants: variants(690, 160, 160, 160),
    source_selection: { expected_class: 'figure' },
  };
  const template = parseLayoutTemplateOrThrow({ ...base, slots: [base.slots[0], slot] });
  const plan = buildCompositionPlan({
    template,
    hero,
    studioMaterials: [
      { ...hero, role: 'hero' },
      { ...asset('gun'), role: 'support', assetKind: 'accessory' },
    ],
  });
  expect(plan.images.find((i) => i.slotId === 'echo')?.materialId).toBe('robot');
});
it('normalizes workbench selection hints on an editor collage slot', () => {
  const source = catalog.entries.find(
    (e) => e.definition.id === 'three_pose_figure_collage_white',
  )!.definition;
  const template = parseLayoutTemplateOrThrow({
    ...source,
    slots: source.slots.map((s, i) =>
      i
        ? s
        : {
            ...s,
            source_selection: {
              same_product_required: true,
              preferred_view_types: ['rear'],
              preferred_framing: ['full'],
              selection_priority: ['完整背面'],
            },
          },
    ),
  });
  expect(template.slots[0].sourceSelection).toMatchObject({
    productMatch: 'same_product',
    viewTypes: ['rear'],
    framing: ['full'],
    prefer: ['完整背面'],
  });
});

const mixedBranch = (omitBox = false) =>
  parseLayoutTemplateOrThrow({
    ...base,
    rules: { mode_balance: { support_role: 'vehicle' } },
    slots: [
      base.slots[0],
      { ...base.slots[0], id: 'vehicle', role: 'support', required: false },
      {
        ...base.slots[0],
        id: 'package',
        role: 'box',
        required: false,
        variants: variants(685, 170, 150, 180),
        fallbacks: [
          { kind: 'secondary_view' },
          { kind: 'plate', fill: '#FFEEDD', corner_radius: 4, carries: 'model_code' },
          { kind: 'drop' },
        ],
      },
    ],
    asset_fallbacks: {
      required_slots: ['hero'],
      tracked_slots: ['vehicle'],
      branches: [
        {
          id: 'no_vehicle',
          missing_slots: ['vehicle'],
          omit_slots: omitBox ? ['vehicle', 'package'] : ['vehicle'],
          slots: [],
        },
      ],
    },
  });
it.each([true, false])(
  'freezes surviving local fallbacks after a whole-layout branch; spare photo=%s',
  (spare) => {
    const template = mixedBranch();
    const request = {
      template,
      hero,
      secondary: spare ? asset('rear') : undefined,
      modelCode: 'RX',
      measure: (s: string, f: { size: number }) => s.length * f.size * 0.5,
    };
    const direct = buildCompositionPlan(request);
    expect(direct.diagnostics).toMatchObject({
      branchId: 'no_vehicle',
      boxFallback: spare ? 'secondary_view' : 'plate',
    });
    if (spare) expect(direct.images.find((i) => i.slotId === 'package')?.materialId).toBe('rear');
    else expect(direct.texts[0]).toMatchObject({ zoneId: 'package:plate', text: 'RX' });
    const ctx = geometryContext(request);
    expect(ctx.base.fallback_resolution).toMatchObject({
      slot_fallbacks: { package: spare ? { rung_index: 0, asset_id: 'rear' } : { rung_index: 1 } },
    });
    const frozen = applyGeometryDecision(request, ctx, { slots: [{ id: 'hero', asset_ids: ['robot'] }] });
    const replay = buildCompositionPlan({ ...frozen, box: asset('new carton') });
    expect(replay.diagnostics.boxFallback).toBe(direct.diagnostics.boxFallback);
    if (spare)
      expect(() => buildCompositionPlan({ ...frozen, secondary: asset('replacement') })).toThrow(
        /rear|package/,
      );
    expect(() =>
      applyGeometryDecision(request, ctx, {
        slots: [
          { id: 'hero', asset_ids: ['robot'] },
          { id: 'package', asset_ids: ['robot'] },
        ],
      }),
    ).toThrow();
  },
);
it('reassigns a released support to a retained slot before resolving the package ladder', () => {
  const support = { ...base.slots[0], role: 'support', required: false };
  const pkg = { ...support, role: 'box' };
  const template = parseLayoutTemplateOrThrow({
    ...base,
    rules: {},
    slots: [
      base.slots[0],
      { ...support, id: 'A', z_index: 3 },
      { ...support, id: 'B', z_index: 2 },
      { ...pkg, id: 'tracked' },
      { ...pkg, id: 'package', fallbacks: [{ kind: 'secondary_view' }, { kind: 'plate', fill: '#FFEEDD' }] },
    ],
    asset_fallbacks: {
      required_slots: ['hero'],
      tracked_slots: ['tracked'],
      branches: [{ id: 'no_carton', missing_slots: ['tracked'], omit_slots: ['tracked', 'A'], slots: [] }],
    },
  });
  const request = { template, hero, secondary: asset('rear') };
  const plan = buildCompositionPlan(request);
  expect(plan.images.find((i) => i.slotId === 'B')?.materialId).toBe('rear');
  expect(plan.diagnostics).toMatchObject({ branchId: 'no_carton', boxFallback: 'plate' });
  const ctx = geometryContext(request);
  expect(ctx.base.fallback_resolution).toMatchObject({ slot_fallbacks: { package: { rung_index: 1 } } });
  const frozen = applyGeometryDecision(request, ctx, {
    slots: [{ id: 'hero', asset_ids: ['robot'] }, { id: 'B', asset_ids: ['rear'] }],
  });
  expect(buildCompositionPlan({ ...frozen, box: asset('new carton') }).diagnostics.boxFallback).toBe('plate');
  expect(() => buildCompositionPlan({ ...frozen, secondary: asset('replacement') })).toThrow(/rear/);
});
it('an explicitly omitted local ladder never paints or freezes its slot', () => {
  const request = { template: mixedBranch(true), hero, secondary: asset('rear'), modelCode: 'RX' };
  const plan = buildCompositionPlan(request);
  expect(plan.images.map((i) => i.slotId)).toEqual(['hero']);
  expect(plan.plates).toHaveLength(0);
  expect(geometryContext(request).slots.map((s) => s.id)).toEqual(['hero']);
});
it('reports the exact path of an unsupported nested executable field', () => {
  const raw = {
    ...base,
    slots: [base.slots[0], { ...base.slots[1], panel: { ...base.slots[1].panel, spin: true } }],
  };
  expect(parseLayoutTemplate(raw).issues.map((x) => x.path)).toContain('slots[1].panel.spin');
});
