/** Browser entry for the workbench's cross-renderer layout test. */
import { candidatePreview } from '../../src/editor/state/candidate-preview';
import { planToLayers } from '../../src/editor/state/compose-emit';
import { opaqueProfile } from '../../src/services/composition/alpha';
import { buildCompositionPlan } from '../../src/services/composition/planner';
import type { StudioMaterial } from '../../src/services/composition/studio-selection';
import { parseLayoutTemplateOrThrow } from '../../src/services/composition/template-schema';
import { measureTextWithCanvas } from '../../src/services/text-measure';

interface Sample {
  id: string;
  role: 'hero' | 'box' | 'support';
  url: string;
  originalUrl?: string;
  kind: StudioMaterial['assetKind'];
  view: string;
}

export async function renderCover(definition: unknown, samples: Sample[], fullResolution = false) {
  const template = parseLayoutTemplateOrThrow(definition);
  const decoded = new Map<string, HTMLImageElement>();
  const materials: StudioMaterial[] = [];
  for (const sample of samples) {
    const image = new Image();
    image.src = sample.url;
    await image.decode();
    decoded.set(sample.id, image);
    let original: StudioMaterial['original'];
    if (sample.originalUrl) {
      const photo = new Image();
      photo.src = sample.originalUrl;
      await photo.decode();
      const id = sample.id + ':original';
      decoded.set(id, photo);
      original = { materialId: id, blobId: id, kind: 'original', profile: opaqueProfile(photo.naturalWidth, photo.naturalHeight) };
    }
    materials.push({ original,
      materialId: sample.id, blobId: sample.id, kind: 'cutout', role: sample.role,
      assetKind: sample.kind, view: sample.view, sameProduct: true, sourceId: sample.id,
      profile: opaqueProfile(image.naturalWidth, image.naturalHeight), variantLabel: sample.id,
    });
  }
  const hero = materials.find(m => m.role === 'hero');
  if (!hero) throw new Error('The comparison fixture requires a hero.');
  // The colored support represents a product view. Decorative slots may reuse the hero.
  const support = template.slots.find(slot => slot.role === 'support' && slot.purpose !== 'decorative_background');
  const plan = buildCompositionPlan({
    template, hero, variant: 1, studioMaterials: materials,
    box: materials.find(m => m.role === 'box'),
    supports: support ? materials.filter(m => m.role === 'support').map(material => ({ slotId: support.id, material })) : [],
    measure: measureTextWithCanvas(),
  });
  return candidatePreview({
    layers: planToLayers(plan), background: plan.canvas.background,
    imageForLayer: layer => decoded.get(layer.materialId), watermark: null, watermarkImage: undefined,
  }, plan.postProcessing, {}, fullResolution);
}
