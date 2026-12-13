import { expect, it } from 'vitest';
import { planToLayers } from '../../src/editor/state/compose-emit';
import { restoreStoredLayer } from '../../src/editor/state/editor-reducer';
import { paintParts } from '../../src/editor/state/paint-fingerprint';
import { studioImageSignature } from '../../src/services/studio-image';
import type { CompositionPlan } from '../../src/services/composition/planner';
import type { ImageLayer, PlateLayer } from '../../src/shared/types';

it('preserves the selected crop, stretched dimensions, blur and panel border across restore', () => {
  const crop = { x: 25, y: 10, width: 50, height: 80 };
  const plan = { texts: [], images: [{
    slotId: 'hero', materialId: 'a', blobId: 'a', role: 'hero', kind: 'cutout',
    sourceWidth: 50, sourceHeight: 80, x: 400, y: 400, scale: 2,
    crop, stretch: { x: 1.1, y: 1 }, blurRadius: 3, zIndex: 5, visibleRatio: 1,
  }], plates: [{
    slotId: 'panel', zIndex: 2, x: 300, y: 210, width: 150, height: 180,
    fill: '#ffffff', cornerRadius: 12, stroke: '#d8c99e', strokeWidth: 2,
  }], templateId: 'studio', templateVersion: '1.0', canvas: { width: 800, height: 800, background: '#fff' },
    warnings: [], diagnostics: { heroZoom: 1, heroNominalZoom: 1, heroOccupancy: 0.4,
      boxVisibleRatio: null, boxVariantIndex: null, boxFallback: 'none' },
  } satisfies CompositionPlan;
  const [panel, picture] = planToLayers(plan).map(restoreStoredLayer) as [PlateLayer, ImageLayer];
  expect(panel).toMatchObject({ stroke: '#d8c99e', strokeWidth: 2 });
  expect(picture).toMatchObject({ crop, sourceHeight: 80, blurRadius: 3 });
  expect(picture.sourceWidth).toBeCloseTo(55);
  expect(studioImageSignature({ ...picture, scale: 1 })).not.toEqual(studioImageSignature(picture));
  expect(paintParts([picture], new Map(), null)).not.toEqual(
    paintParts([{ ...picture, crop: { ...crop, x: 30 } }], new Map(), null));
});
