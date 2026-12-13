import { useEffect, useRef, useState } from 'react';
import type { WorkflowTask, WorkItem } from '../../background/workflow-state';
import { templateTitle } from '../../services/composition/templates';
import type { WorkflowStage } from '../../background/workflow-state';
import { Card } from '../components/Card';

import { canRetry, isBusy, itemStatusLabels as stages, stageLabels as timingLabels } from '../../background/workflow-state';
const states = {draft:'待选择', running:'处理中', paused:'已暂停', done:'已结束'};

const historyLabels = {
  first:'首次记录', 'legacy-unknown':'历史版式未知', rotating:'再次换图', mismatch:'首图与记录不符',
  exhausted:'可用版式已用完（旧任务）', unavailable:'暂无适用版式',
};

function itemTimings(item: WorkItem) {
  return (Object.keys(timingLabels) as WorkflowStage[]).flatMap(stage => {
    const ms = item.timings?.[stage];
    return ms === undefined ? [] : [timingLabels[stage] + ' ' + (ms / 1000).toFixed(1) + ' 秒'];
  }).join(' · ');
}

async function request(action: string, id?: string, extra?: object): Promise<WorkflowTask | undefined> {
  const result = await chrome.runtime.sendMessage({type:'workflow-' + action,id,...extra});
  if (result?.error === '请从当前任务面板操作')
    throw Error('扩展后台仍在运行旧版。请在 Edge 扩展管理页重新加载 AliExpress 图片编辑器，再回商品列表点击插件。');
  if (!result?.ok) throw Error(result?.error || '无法读取换图任务');
  return result.task;
}

interface Props {
  active: boolean;
  direct: boolean;
  savedDirect: boolean;
  singleDirect: boolean;
  onSingleChange(value: boolean): void;
  ready: boolean;
  onChange(value: boolean): void;
}

export function WorkflowSection({active, direct, savedDirect, singleDirect, onSingleChange, ready, onChange}: Props) {
  const [task, setTask] = useState<WorkflowTask>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [selection, setSelection] = useState<{id:string; excluded:string[]}>({id:'',excluded:[]});
  const pending = useRef(false);
  const revision = useRef(0);
  useEffect(() => {
    if (!active) return;
    const pinned = new URLSearchParams(location.search).get('id');
    let closed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      const version = revision.current;
      try {
        if (!pending.current) {
          const next = await request(pinned ? 'state' : 'latest', pinned ?? undefined);
          if (!closed && version === revision.current) setTask(next);
        }
      } catch (e) {
        if (!closed && version === revision.current) setError(String(e));
      } finally {
        if (!closed) timer = setTimeout(refresh,1500);
      }
    }
    void refresh();
    return () => { closed = true; clearTimeout(timer); };
  }, [active]);

  async function act(action: string, extra?: object) {
    if (!task || pending.current) return;
    pending.current = true;
    revision.current++;
    setBusy(true);
    setError('');
    try { setTask(await request(action,task.id,extra)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { pending.current = false; setBusy(false); }
  }
  const draft = task?.status === 'draft';
  const uncertain = task?.status === 'done' ? task.items.filter(item =>
    item.status === 'unknown' && item.fillClaimed && item.sessionId && !item.skippedByUser) : [];
  function confirmReceipts(items: WorkItem[]) {
    const ids = items.map(item => item.productId).join('、');
    if (window.confirm(`已在速卖通确认以下 ${items.length} 件商品均已提交？\n${ids}\n只更正本地记录，不会再次提交。`))
      void act('confirm-receipts',{selected:items.map(item => item.sessionId)});
  }
  const excluded = selection.id === task?.id ? selection.excluded : [];
  const selected = task?.items.filter(item => !excluded.includes(item.productId)).map(item => item.productId) ?? [];
  return <>
    <Card title="换图后如何提交">
      <div><label><input type="checkbox" checked={direct} disabled={!ready} onChange={e => onChange(e.target.checked)} /> 批量换图后直接提交（商品管理页）</label></div>
      <div><label><input type="checkbox" checked={singleDirect} disabled={!ready} onChange={e => onSingleChange(e.target.checked)} /> 单品换图后直接提交（商品编辑页）</label></div>
      <p className="opt-hint">保存后对新任务生效。勾选的模式会在首图和海关属性核对成功后提交；其余模式保留编辑页供检查。</p>
    </Card>
    {error && <p role="alert">{error}</p>}
    {task && <Card title={task.kind === 'batch' ? '批量换图' : '单品换图'} summary={'店铺 ' + task.shop + ' · ' + states[task.status]}>
      <p className="opt-hint">{task.status === 'done'
        ? `已提交 ${task.items.filter(i=>i.status === 'submitted').length} 件 · 待核实 ${task.items.filter(i=>i.status === 'unknown').length} 件`
        : (draft ? savedDirect : task.direct) ? '本次核对成功后直接提交' : '本次停在提交前'}</p>
      {uncertain.length > 0 && <div className="opt-workflow-actions">
        <span className="opt-hint">请先核对速卖通的提交结果。标记只更新本地记录。</span>
        {uncertain.length > 1 && <button type="button" disabled={busy} onClick={() => confirmReceipts(uncertain)}>
          将待核实商品标记为已提交（{uncertain.length}）</button>}
      </div>}
      {draft && <div className="opt-workflow-actions">
        <label><input type="checkbox" checked={selected.length === task.items.length}
          ref={el => { if (el) el.indeterminate = selected.length > 0 && selected.length < task.items.length; }}
          disabled={busy} onChange={e => setSelection({id:task.id,excluded:e.target.checked ? [] : task.items.map(i=>i.productId)})} /> 全选本页</label>
        <button type="button" className="primary" disabled={!ready || busy || !selected.length || direct !== savedDirect}
          onClick={() => void act('start',{selected,expectedDirect:savedDirect})}>开始处理（{selected.length}）</button>
        {direct !== savedDirect && <span className="opt-hint">请先保存或放弃提交方式的修改。</span>}
      </div>}
      {task.minimizedAt != null && <p className="opt-hint">商品窗口已最小化，恢复窗口后{task.status === 'paused' ? '仍保持手动暂停' : '自动继续'}。</p>}
      {task.status === 'running' && <button type="button" disabled={busy} onClick={() => void act('pause')}>暂停任务</button>}
      {task.status === 'paused' && <button type="button" disabled={busy} onClick={() => void act('resume')}>继续任务</button>}
      <ul className="opt-workflow-items">
        {task.items.map(item => <li key={item.productId}>
          <label>{draft && <input type="checkbox" aria-label={'选择商品 ' + item.productId} checked={!excluded.includes(item.productId)} disabled={busy}
            onChange={e => setSelection({id:task.id,excluded:e.target.checked ? excluded.filter(id=>id!==item.productId) : [...excluded,item.productId]})} />}
            {item.title || '商品'} · {item.productId}</label>
          {item.reason && <p className="opt-hint">{item.reason}</p>}
          {!draft && <span>{stages[item.status]}</span>}
          {item.templateHistoryState && <p className="opt-hint">{historyLabels[item.templateHistoryState]}
            {item.templateKey && ' · ' + (item.templateName || templateTitle(item.templateKey))}</p>}
          {item.timings && <p className="opt-hint">{itemTimings(item)}</p>}
          {item.detail && <p className="opt-hint">{item.detail}</p>}
          {uncertain.includes(item) && <button type="button" disabled={busy}
            onClick={() => confirmReceipts([item])}>已核实，标记为已提交</button>}
          {isBusy(item) && <button type="button" disabled={busy}
            onClick={() => void act('skip',{productId:item.productId,sessionId:item.sessionId})}>
            {item.fillClaimed ? '跳过并核对' : '跳过当前'}</button>}
          {canRetry(item) && <button type="button" disabled={busy}
            onClick={() => void act('retry',{productId:item.productId,sessionId:item.sessionId})}>重试</button>}
          {item.tabId != null && <button type="button" disabled={busy} onClick={() => void act('focus',{productId:item.productId})}>查看编辑页</button>}
        </li>)}
      </ul>
    </Card>}
  </>;
}
