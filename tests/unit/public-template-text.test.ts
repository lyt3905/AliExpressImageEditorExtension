import { describe, expect, it } from 'vitest';
import { DEFAULT_TEMPLATE_KEY, listTemplateKeys, parseTemplateByKey } from '../../src/services/composition/templates';
import { parseLayoutTemplateOrThrow } from '../../src/services/composition/template-schema';
import { opaqueProfile } from '../../src/services/composition/alpha';
import { buildCompositionPlan } from '../../src/services/composition/planner';
import { carriedLayers, planToLayers, templateCodeLayer } from '../../src/editor/state/compose-emit';

describe('released single-line typography', () => {
  const template = parseTemplateByKey(DEFAULT_TEMPLATE_KEY).template!;
  const hero = { materialId: 'h', blobId: 'h', kind: 'cutout' as const, profile: opaqueProfile(120, 200) };
  const box = { ...hero, materialId: 'b', blobId: 'b' };
  const measure = (value: string, font: { size: number }) => value.length * font.size * 0.6;
  it('uses the actual model field for the first MX-43 layer, including its position and size', () => {
    const plan = buildCompositionPlan({template, hero, box, modelCode:'MX-43', measure});
    const expected = planToLayers(plan).find(layer => layer.kind === 'text')!;
    expect(templateCodeLayer('MX-43', measure, template)).toEqual({...expected, id:expect.any(String)});
  });
  it('renders black model text over the pale gray poster and preserves the old dark revision', () => {
    const currentKey = listTemplateKeys().find(key => key.startsWith('dramatic_glow_character_poster@'))!;
    const current = parseTemplateByKey(currentKey).template!;
    const code = 'RX-78\nVERSION 2';
    const args = { hero, box, modelCode: code, measure };
    const reference = buildCompositionPlan({template, ...args}).texts[0]!;
    const plan = buildCompositionPlan({template: current, ...args});
    expect(plan.canvas.background).toBe('#F5F5F7');
    expect(plan.images.find(image => image.slotId === 'backdrop')?.effects)
      .toMatchObject({grayscale: true, brightness: 0, opacity: 0.18});
    expect(plan.texts[0]).toMatchObject({text: 'RX-78 VERSION 2', fill: '#000000', fontSize: reference.fontSize,
      fontFamily: reference.fontFamily, fontStyle: reference.fontStyle});
    const legacy = parseTemplateByKey('dramatic_glow_character_poster@1.2').template!;
    expect(legacy.canvas.background).toBe('#171719');
    expect(buildCompositionPlan({template: legacy, ...args}).texts[0])
      .toMatchObject({text: 'RX-78 VERSION 2', fill: '#FFFFFF'});
    expect(parseTemplateByKey('dramatic_glow_character_poster@1.1').template?.textZones[0].fontStyle)
      .toBe('black_bold_serif');
    const studio = listTemplateKeys().map(key => parseTemplateByKey(key).template)
      .find(t => t?.studio && t.textZones.some(z => z.role === 'model_code'))!.studio!;
    expect(parseLayoutTemplateOrThrow({...studio, text_zones: studio.text_zones.map(
      zone => ({...zone, font_style: 'white_bold_serif'}))}).textZones[0].fontStyle).toBe('white_bold_serif');
  });
  it.each([1, 2, 3, 4])('places %i visible variant labels on consecutive independent lines', count => {
    const key = listTemplateKeys().find(k => k.startsWith('package_variant_stack_catalog@'))!;
    const variants = parseTemplateByKey(key).template!;
    const labels = Array.from({length: count}, (_, i) => 'GX\n' + (i + 1));
    const plan = buildCompositionPlan({
      template: variants, hero, measure,
      studioMaterials: labels.map((variantLabel, i) => ({
        ...box, role: 'box', materialId: 'b' + i, blobId: 'blob' + i, variantLabel,
      })),
    });
    expect(plan.texts.map(t => t.text)).toEqual(labels.map(v => v.replace('\n', ' ')));
    expect(plan.texts.map(t => t.zoneId)).toEqual(variants.textZones.slice(0, count).map(z => z.id));
    const reference = buildCompositionPlan({template, hero, box, modelCode: labels[0], measure}).texts[0]!;
    for (const row of plan.texts) {
      expect(row).toMatchObject({fontSize: reference.fontSize, fontFamily: reference.fontFamily,
        fill: reference.fill, fontStyle: reference.fontStyle});
    }
  });
  it.each([true, false])('preserves long codes and line breaks as a single field (box=%s)', withBox => {
    const code = 'GX\n' + 'AV2'.repeat(90);
    const plan = buildCompositionPlan({ template, hero, box: withBox ? box : null, modelCode: code, measure });
    const [placed] = plan.texts;
    expect(placed.text).toBe(code.replace('\n', ' '));
    expect(placed).toMatchObject({ fontFamily: 'serif', fontStyle: 'bold', fill: '#000000' });
    expect(measure(placed.text, {size: placed.fontSize})).toBeLessThanOrEqual(placed.width);
    const layer = planToLayers(plan).find(l => l.kind === 'text')!;
    expect(carriedLayers(plan, [{...layer,text:code}], code, measure)).toHaveLength(0);
  });
});
