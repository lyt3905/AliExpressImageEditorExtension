import { createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { EditorStage, type EditorStageHandle, type EditorStageProps } from '../components/EditorStage';
import { blobToDataUrl, exportStageToPng, type ExportOptions } from '../../services/exporter';
import { blobToThumbnailDataUrl } from '../../services/image-thumbnail';

type PreviewProps = Pick<EditorStageProps, 'layers' | 'background' | 'imageForLayer' | 'watermark' |
  'watermarkImage' | 'foregroundLayerId'>;

/** Render using the editable stage, without adding intermediate candidates to undo history. */
export async function candidatePreview(props: PreviewProps, postProcessing?: ExportOptions['postProcessing'],
  materialUrls: Readonly<Record<string,string>> = {}, fullResolution = false) {
  // A generation can start before useImageMap commits its next React render.
  // Resolve missing bitmaps from this session's already-loaded material URLs.
  const decoded = new Map<string,HTMLImageElement>();
  for (const layer of props.layers) {
    if (layer.kind === 'text' || layer.kind === 'plate' || props.imageForLayer(layer) || decoded.has(layer.materialId)) continue;
    const url = materialUrls[layer.materialId];
    if (!url) throw new Error('找不到候选素材：' + layer.materialId);
    const image = new Image();
    image.src = url;
    await image.decode();
    decoded.set(layer.materialId, image);
  }
  if (props.watermark && !props.watermarkImage) throw new Error('候选画框尚未加载完成');
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;left:-2000px;top:0;width:640px;height:640px;pointer-events:none';
  container.setAttribute('aria-hidden', 'true');
  document.body.append(container);
  const root = createRoot(container);
  const handleRef = createRef<EditorStageHandle>();
  const ignore = () => {};
  try {
    flushSync(() => root.render(
      <EditorStage {...props} imageForLayer={layer => props.imageForLayer(layer) ?? decoded.get(layer.materialId)}
        selectedLayerId={null} selectionIsExplicit={false}
        onSelect={ignore} onDragEnd={ignore} onTransformEnd={ignore} handleRef={handleRef} />
    ));
    const handle = handleRef.current;
    const stage = handle?.getStage();
    if (!stage || !handle) throw new Error('候选预览画布未就绪');
    const blob = await exportStageToPng(stage, {
      postProcessing, hooks:{before:() => handle.setChromeVisible(false), after:() => handle.setChromeVisible(true)},
    });
    return fullResolution ? await blobToDataUrl(blob) : await blobToThumbnailDataUrl(blob);
  } finally {
    root.unmount();
    container.remove();
  }
}

