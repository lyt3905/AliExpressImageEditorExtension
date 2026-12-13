import { askVisionWithFallback } from '../vision-endpoints';
import type { VisionSettings } from '../settings';
import type { CompositionPlan } from './planner';

interface Adjustment { id: string; percent: number; reason: string }

export function parseAdjustments(value: unknown, ids: string[]): Map<string, Adjustment> {
  const rows = (value as { adjustments?: unknown } | null)?.adjustments;
  if (!Array.isArray(rows) || rows.length !== ids.length) throw new Error('AI 比例建议未覆盖全部主体');
  const result = new Map<string, Adjustment>();
  for (const row of rows) {
    if (!row || !ids.includes(row.id) || result.has(row.id) || !Number.isInteger(row.percent)
      || Math.abs(row.percent) > 25 || typeof row.reason !== 'string' || !row.reason.trim()) {
      throw new Error('AI 返回了无效的主体编号、比例或理由');
    }
    result.set(row.id, row);
  }
  return result;
}

export async function reviewSubjectScales(plan: CompositionPlan, preview: string, configs: VisionSettings[]) {
  const subjects = plan.images.flatMap((image, index) => image.decorative || image.sceneLighting ? [] : [{
    id: String(index + 1), slot: image.slotId, role: image.role, x: image.x, y: image.y,
    width: Math.round(image.scale * image.sourceWidth * (image.stretch?.x ?? 1)),
    height: Math.round(image.scale * image.sourceHeight * (image.stretch?.y ?? 1)),
  }]);
  if (!subjects.length) return { plan, note: '当前图没有可调整的商品图层' };
  const answer = await askVisionWithFallback({ configs, images: [{label:'当前合成主图', dataUrl:preview}],
    prompt: '查看实际成图，对列出的每个商品图层提出等比缩放建议，以当前中心为锚点。避免裁断、遮住文字或遮挡其他商品。' +
      'percent 是相对当前大小的整数百分比，-25 至 25，合适时填 0。每个 id 恰好一次，reason 用简短中文。只返回 {"adjustments":[{"id":"1","percent":0,"reason":"比例合适"}]}。' +
      '画布和图层中心、宽高：' + JSON.stringify({width:plan.canvas.width,height:plan.canvas.height,subjects}) });
  const changes = parseAdjustments(answer.json, subjects.map(s => s.id));
  const images = plan.images.map((image, index) => {
    const change = changes.get(String(index + 1));
    return change ? {...image, scale: image.scale * (1 + change.percent / 100)} : image;
  });
  const note = subjects.map(s => {
    const { percent, reason } = changes.get(s.id)!;
    return s.slot + '（' + s.id + '）' + (percent ? (percent > 0 ? '放大' : '缩小') + Math.abs(percent) + '%' : '保持原大小') + '，' + reason;
  }).join('；');
  return { plan: {...plan, images}, note };
}
