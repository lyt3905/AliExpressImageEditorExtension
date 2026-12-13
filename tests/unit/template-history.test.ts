import {beforeEach, describe, expect, it, vi} from 'vitest';
import {chooseTemplate, planTemplate, saveVerifiedRound, type VerifiedRound} from '../../src/background/template-history';
import {DARK_POSTER, DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE} from '../../src/shared/template-keys';
import {recordFill} from '../../src/services/fill-log';
import {listTemplateKeys, parseTemplateByKey} from '../../src/services/composition/templates';

const item = {channelId:'42', productId:'99'};
const originals = Array.from({length:50}, (_, index) => 'https://shop.example/image-' + index);
function round(key: string, index: number): VerifiedRound {
  const [templateId, templateVersion] = key.split('@');
  return {sessionId:'session-'+index, templateId, templateVersion, priorImage:originals[index], verifiedImage:originals[index+1], verifiedAt:index};
}
beforeEach(()=>{
  const storage = new Map<string,unknown>();
  vi.stubGlobal('chrome',{storage:{local:{
    get:async (key:string)=>({[key]:structuredClone(storage.get(key))}),
    set:async(entries:Record<string,unknown>)=>Object.entries(entries).forEach(([key,value])=>storage.set(key,structuredClone(value))),
  }}});
});
describe('verified template rounds',()=>{
  it('rotates current releases and can reopen exact legacy workflow selections', () => {
    expect(chooseTemplate([], 2, false).key).toBe('hero_closeup_package_backdrop@1.5');
    expect(chooseTemplate([round('hero_closeup_package_backdrop@1.4',0)], 2, false).key)
      .toBe(WHITE_COLLAGE);
    for (const key of ['hero_center_box_corner@1.1', 'hero_right_detail_panels_stretch@1.1']) {
      expect(listTemplateKeys()).not.toContain(key);
      expect(parseTemplateByKey(key).template?.publicSingleLineText).toBe(true);
    }
    expect(listTemplateKeys()).toEqual(expect.arrayContaining([
      'almond_field_guide@1.0', 'iris_echo_portrait@1.0', 'glacier_diagonal_pair@1.0',
      'peach_portrait_duet@1.0', 'mint_cinema_closeup@1.0', 'lemon_unboxing_triptych@1.0',
    ]));
    expect(parseTemplateByKey('three_pose_figure_collage_white@1.1').template?.version).toBe('1.1');
    expect(parseTemplateByKey('dramatic_glow_character_poster@1.0').template?.version).toBe('1.0');
    expect(listTemplateKeys()).not.toContain('hero_closeup_package_backdrop@1.4');
    expect(parseTemplateByKey('hero_closeup_package_backdrop@1.4').template?.version).toBe('1.4');
    expect(parseTemplateByKey('three_pose_figure_collage_white@1.0').template?.version).toBe('1.0');
  });
  it('restarts at the first style after each verified cycle and only advances on a verified save',async()=>{
    const preferred = [DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE, DARK_POSTER];
    const cycle = [...preferred, ...listTemplateKeys().filter(key => !preferred.includes(key))];
    expect(cycle.length).toBeGreaterThan(3);
    for (const [index,key] of [...cycle, ...cycle].entries()) {
      const plan = await planTemplate(item,10);
      expect(plan).toMatchObject({key,state:index===0?'first':'rotating'});
      expect(parseTemplateByKey(key).template).toMatchObject({id:key.split('@')[0],version:key.split('@')[1]});
      expect(await planTemplate(item,10)).toEqual(plan);
      await saveVerifiedRound(item,round(key,index),plan.previousSession);
    }
    const previousSession = 'session-' + (cycle.length * 2 - 1);
    expect(await planTemplate(item,10)).toMatchObject({key:DEFAULT_TEMPLATE_KEY,previousSession});
    await saveVerifiedRound(item,round(DEFAULT_TEMPLATE_KEY,0));
    await expect(saveVerifiedRound(item,round(DEFAULT_TEMPLATE_KEY,cycle.length * 2),'session-2')).rejects.toThrow('变化');
    expect((await planTemplate(item,10)).previousSession).toBe(previousSession);
  });
  it('honors new public entries, excludes private styles and skips layouts requiring more materials',()=>{
    const catalog = ['private:mine@1','new_public@1.1','another_public@1.0'];
    expect(chooseTemplate([],3,false,catalog).key).toBe('new_public@1.1');
    expect(chooseTemplate([round('new_public@1.0',0)],3,false,catalog).key).toBe('another_public@1.0');
    const prior = [round(DEFAULT_TEMPLATE_KEY,0),round(DARK_POSTER,1)];
    expect(chooseTemplate(prior,1,false).key).toBe('almond_field_guide@1.0');
  });
  it('cycles through eligible styles when there is only one source or only one enabled template',async()=>{
    const history = [round(DEFAULT_TEMPLATE_KEY,0), round(DARK_POSTER,1)];
    const catalog = [DEFAULT_TEMPLATE_KEY, WHITE_COLLAGE, DARK_POSTER];
    expect(chooseTemplate(history,1,false,catalog).key).toBe(DEFAULT_TEMPLATE_KEY);
    expect(chooseTemplate(history,2,false).key).toBe(WHITE_COLLAGE);
    expect(chooseTemplate([...history,round(DEFAULT_TEMPLATE_KEY,2)],1,false,catalog).key).toBe(DARK_POSTER);
    const revised = 'dramatic_glow_character_poster@2.0';
    expect(chooseTemplate(history,1,false,[revised]).key).toBe(revised);
    expect(chooseTemplate(history,1,false,[WHITE_COLLAGE])).toMatchObject({state:'unavailable'});
    expect(chooseTemplate(history,2,false,[]).key).toBeUndefined();
  });
  it('advances after a verified fill even when the next edit opens on the original image',async()=>{
    const first = round(DEFAULT_TEMPLATE_KEY,0);
    await saveVerifiedRound(item,first);
    const next = await planTemplate(item,3);
    expect(next).toMatchObject({key:WHITE_COLLAGE,previousSession:first.sessionId});
    const second = {...round(WHITE_COLLAGE,1),priorImage:first.priorImage};
    await saveVerifiedRound(item,second,next.previousSession);
    expect((await planTemplate(item,3)).key).toBe(DARK_POSTER);
  });
  it('requires two distinct usable source images for the white collage',()=>{
    expect(chooseTemplate([round(DEFAULT_TEMPLATE_KEY,0)],1,false).key).toBe(DARK_POSTER);
  });
  it('never silently repeats a used style after its template version changes',()=>{
    expect(chooseTemplate([{...round(DEFAULT_TEMPLATE_KEY,0), templateVersion:'1.3'}],2,false).key).toBe(WHITE_COLLAGE);
  });
  it('does not consume additional styles on concurrent duplicate saves or independent shops',async()=>{
    const first = round(DEFAULT_TEMPLATE_KEY,0);
    await Promise.all([saveVerifiedRound(item,first),saveVerifiedRound(item,first)]);
    expect((await planTemplate(item,2)).key).toBe(WHITE_COLLAGE);
    expect((await planTemplate({...item,channelId:'43'},2)).key).toBe(DEFAULT_TEMPLATE_KEY);
    expect((await planTemplate({...item,productId:'100'},2)).key).toBe(DEFAULT_TEMPLATE_KEY);
    await expect(saveVerifiedRound(item,{...first,verifiedImage:'https://other.example/changed'})).rejects.toThrow('不同');
    await expect(saveVerifiedRound(item,round(WHITE_COLLAGE,1),'stale')).rejects.toThrow('变化');
  });
  it('labels old fills by exact shop/product without fabricating a used template',async()=>{
    expect((await planTemplate(item, 3, true)).state).toBe('legacy-unknown');
    await recordFill({url:'https://csp.aliexpress.com/ait/cn_pop/item_product/product_publish?productId=99&channelId=42',status:'success'});
    expect(await planTemplate(item,2)).toMatchObject({state:'legacy-unknown',key:DEFAULT_TEMPLATE_KEY});
    expect((await planTemplate({...item,channelId:'43'},2)).state).toBe('first');
  });
});
