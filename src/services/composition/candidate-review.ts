import { askVisionWithFallback } from '../vision-endpoints';
import type { FetchLike, VisionImageInput } from '../vision-client';
import type { VisionSettings } from '../settings';

interface ReviewRequest<T> {
  enabled: boolean;
  configs: VisionSettings[];
  build(variant: number): Promise<T | null>;
  preview(plan: T): Promise<string>;
  beforeReview?(): Promise<void>;
  fetchImpl?: FetchLike;
}

export async function chooseCoverCandidate<T>(request: ReviewRequest<T>) {
  const plans: T[] = [];
  const images: VisionImageInput[] = [];
  for (const count of request.enabled ? [2, 4] : [1]) {
    while (plans.length < count) {
      const variant = plans.length + 1;
      const plan = await request.build(variant);
      if (!plan) return null;
      plans.push(plan);
      if (request.enabled) images.push({label:'candidate_' + variant, dataUrl:await request.preview(plan)});
    }
    if (!request.enabled) return {plan:plans[0], candidate:1, count, reason:''};
    await request.beforeReview?.();
    const answer = await askVisionWithFallback({
      configs:request.configs, fetchImpl:request.fetchImpl, images,
      prompt:'为商品选择一张主图，优先主体清楚、包装可读、无文字或边框遮挡。只能选择本轮给出的编号。' +
        '仅返回 JSON：{"bestCandidateId":"candidate_1","allRejected":false,"reason":"具体原因"}。' +
        '全部不合格时 bestCandidateId 填 null，allRejected 填 true，并说明原因。',
    });
    const review = answer.json as {bestCandidateId?:unknown; allRejected?:unknown; reason?:unknown} | null;
    if (typeof review?.allRejected !== 'boolean' || typeof review.reason !== 'string' || !review.reason.trim()) {
      throw new Error('模型未返回有效候选评审结果');
    }
    if (review.allRejected) {
      if (review.bestCandidateId != null) throw new Error('模型同时选择并拒绝了候选');
      if (count === 4) throw new Error('四张候选均未通过评审：' + review.reason);
      continue;
    }
    const index = images.findIndex(image => image.label === review.bestCandidateId);
    if (index < 0) throw new Error('模型选择了本轮未提供的候选');
    return {plan:plans[index], candidate:index + 1, count, reason:review.reason};
  }
  return null;
}

