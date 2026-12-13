import type { ImageLayer } from '../shared/types';

export function studioImageSignature(layer: ImageLayer): string {
  if (!layer.crop && !layer.stretch && !layer.blurRadius && !layer.sceneLighting) return '';
  const crop = layer.crop;
  return JSON.stringify([crop && [crop.x, crop.y, crop.width, crop.height], layer.sourceWidth,
    layer.sourceHeight, sourceBlurRadius(layer), Boolean(layer.sceneLighting)]);
}

function sourceBlurRadius(layer: ImageLayer): number {
  return (layer.blurRadius ?? 0) / Math.max(0.001, layer.scale);
}

/** Prepare source pixels shared by the stage, outline builder and PNG export. */
export function studioBitmap(layer: ImageLayer, image: HTMLImageElement): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  // The export is 800 px square. Bound working memory even for large source photos.
  const ratio = Math.min(1, 2048 / Math.max(layer.sourceWidth, layer.sourceHeight));
  canvas.width = Math.max(1, Math.round(layer.sourceWidth * ratio));
  canvas.height = Math.max(1, Math.round(layer.sourceHeight * ratio));
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法创建模板图层画布');
  const area = layer.crop ?? { x: 0, y: 0, width: image.naturalWidth, height: image.naturalHeight };
  if (layer.sceneLighting) {
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  const blur = sourceBlurRadius(layer) * ratio;
  context.filter = [blur && `blur(${blur}px)`, layer.sceneLighting && 'contrast(1.08)'].filter(Boolean).join(' ') || 'none';
  context.drawImage(image, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
  if (layer.sceneLighting) {
    context.filter = 'none';
    const x = canvas.width / 2;
    const y = canvas.height / 2;
    const shade = context.createRadialGradient(x, y, 0, x, y, Math.hypot(x, y));
    shade.addColorStop(0, 'rgba(0,0,0,0)');
    shade.addColorStop(0.5, 'rgba(0,0,0,0.05)');
    shade.addColorStop(1, 'rgba(0,0,0,0.196)');
    context.fillStyle = shade;
    context.fillRect(0, 0, canvas.width, canvas.height);
  }
  return canvas;
}
