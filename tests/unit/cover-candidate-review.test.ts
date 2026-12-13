import { expect, it, vi } from 'vitest';
import { chooseCoverCandidate } from '../../src/services/composition/candidate-review';

const config = {baseUrl:'https://test.invalid/v1', apiKey:'', model:'review'};
const reject = {allRejected:true, bestCandidateId:null, reason:'包装挡住了脸'};
const accept = {allRejected:false, bestCandidateId:'candidate_3', reason:'主体和包装都清楚'};
function job(enabled: boolean, replies: unknown[]) {
  const batches: string[][] = [];
  const fetch = vi.fn(async (_url: unknown, init?: RequestInit) => {
    const data = JSON.parse(String(init?.body));
    batches.push(data.messages[0].content.filter((part: {type:string}) => part.type === 'image_url')
      .map((part: {image_url:{url:string}}) => part.image_url.url));
    return Response.json({choices:[{message:{content:JSON.stringify(replies.shift())}}]});
  });
  return {batches, run:() => chooseCoverCandidate({
    enabled, configs:[config], fetchImpl:fetch,
    build:async variant => ({variant, editableLayers:['item-' + variant]}),
    preview:async plan => 'data:image/png;base64,preview-' + plan.variant,
  })};
}

it('delivers the first editable plan directly when review is off', async () => {
  const {run,batches} = job(false, []);
  expect(await run()).toMatchObject({plan:{editableLayers:['item-1']}, candidate:1, count:1});
  expect(batches).toEqual([]);
});
it('reviews the rendered pair, expands to four on full rejection and returns the selected editable layers', async () => {
  const {run,batches} = job(true, [reject, accept]);
  expect(await run()).toMatchObject({plan:{editableLayers:['item-3']}, candidate:3, count:4, reason:'主体和包装都清楚'});
  expect(batches.map(images => images.length)).toEqual([2,4]);
  expect(batches[1][2]).toBe('data:image/png;base64,preview-3');
});
it('returns no selected plan after all four are rejected or an unknown candidate id is chosen', async () => {
  await expect(job(true, [reject,reject]).run()).rejects.toThrow('包装挡住了脸');
  await expect(job(true, [accept]).run()).rejects.toThrow('候选');
  await expect(job(true, [{...reject,bestCandidateId:'candidate_1'}]).run()).rejects.toThrow('候选');
});

