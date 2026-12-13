import { identifyProduct } from '../background/workflow-state';
import { isSellerList, WORKFLOW_KEY, type PanelView } from './workflow-panel';
import styles from './task-panel.css?inline';

function buildPanel() {
  const host = document.createElement('aiee-task-panel');
  const root = host.attachShadow({mode:'closed'});
  const style = document.createElement('style');
  style.textContent = styles;
  // Only static markup enters the shadow tree. Task data always goes through textContent.
  root.innerHTML = `
    <section aria-label="主图换图任务">
      <header>
        <strong>主图换图</strong>
        <b></b>
        <button class="link" aria-expanded="true">收起</button>
      </header>
      <main>
        <progress aria-label="已处理商品"></progress>
        <div class="counts line"></div>
        <div class="current">
          <div class="line"><strong></strong><time></time></div>
          <div class="muted"></div>
        </div>
        <div class="alert" role="status" hidden></div>
        <details><summary></summary><div class="failures"></div></details>
        <footer>
          <button data-action="pause">暂停任务</button>
          <button data-action="skip">跳过当前</button>
          <button class="link" data-action="details">查看详情</button>
        </footer>
        <div class="danger" role="alert" hidden></div>
      </main>
    </section>`;
  root.append(style);
  const get = <T extends HTMLElement = HTMLElement>(selector: string) => root.querySelector<T>(selector)!;
  const section = get('section');
  const header = get('header');
  const toggle = get<HTMLButtonElement>('header button');
  const problems = get<HTMLDetailsElement>('details');
  const alert = get('.alert');
  const error = get('[role=alert]');
  const pause = get('footer button');
  const skip = get('[data-action=skip]');
  let state: PanelView | undefined;
  let busy = false;
  let drag: {x:number; y:number} | undefined;

  function position(x:number, y:number) {
    const box = section.getBoundingClientRect();
    host.style.right = 'auto';
    host.style.bottom = 'auto';
    host.style.left = Math.max(8,Math.min(x,innerWidth - box.width - 8)) + 'px';
    host.style.top = Math.max(8,Math.min(y,innerHeight - box.height - 8)) + 'px';
  }
  function fit() {
    if (!host.style.left || !host.isConnected) return;
    const box = section.getBoundingClientRect();
    position(box.left,box.top);
  }
  header.onpointerdown = event => {
    if (event.button !== 0 || event.target === toggle) return;
    const box = section.getBoundingClientRect();
    drag = {x:event.clientX-box.left, y:event.clientY-box.top};
    header.setPointerCapture(event.pointerId);
  };
  header.onpointermove = event => {
    if (drag) position(event.clientX-drag.x,event.clientY-drag.y);
  };
  header.onlostpointercapture = () => { drag = undefined; };
  window.addEventListener('resize',fit);
  problems.ontoggle = fit;
  toggle.onclick = () => {
    const compact = section.classList.toggle('compact');
    toggle.textContent = compact ? '展开' : '收起';
    toggle.setAttribute('aria-expanded',String(!compact));
    tick();
    fit();
  };

  function tick() {
    if (!state || !host.isConnected) return;
    const {current, status, failures} = state;
    const now = state.minimizedAt ?? Date.now();
    const late = state.minimizedAt == null && current && status === 'running' && current.progressAt &&
      now - current.progressAt >= current.limit * 1000;
    const label = state.minimizedAt != null ? '窗口已最小化' :
      {running:'处理中',paused:'已暂停',done:'已结束',draft:'待选择'}[status];
    const compact = section.classList.contains('compact');
    get('header strong').textContent = compact ? (late ? '换图超时' : label) : '主图换图 · ' + label;
    get('header b').textContent = state.done + '/' + state.total +
      (compact && failures.length ? ' · 待处理 ' + failures.length : '');
    const elapsed = Math.max(0,Math.floor((now - (current?.started ?? now))/1000));
    get('time').textContent = Math.floor(elapsed/60) + ':' + String(elapsed%60).padStart(2,'0');
    const note = late ? `${current.stage}超时，已超过 ${current.limit} 秒没有新进度。可跳过当前商品。` :
      state.pauseReason || (status === 'paused' ? '已暂停排队，当前商品会继续处理。' : '');
    if (alert.textContent !== note) {
      alert.textContent = note;
      alert.hidden = !note;
      section.classList.toggle('late',Boolean(late));
      fit();
    }
  }

  function render(next?: PanelView) {
    if (state?.id !== next?.id) {
      problems.open = false;
      error.hidden = true;
      section.classList.remove('compact');
      toggle.textContent = '收起';
      toggle.setAttribute('aria-expanded','true');
    }
    state = next;
    if (!next) { host.remove(); return; }
    host.toggleAttribute('data-product', Boolean(identifyProduct(location.href)));
    const {current, failures, status} = next;
    if (!host.isConnected) document.documentElement.append(host);
    const progress = get<HTMLProgressElement>('progress');
    progress.max = Math.max(1,next.total);
    progress.value = next.done;
    const counts = get('.counts');
    counts.replaceChildren();
    const parts = [
      (next.direct || next.submitted ? '已提交 ' + next.submitted : '待提交 ' + next.review),
      ...(next.direct && next.review ? ['待提交 ' + next.review] : []),
      ...(next.unconfirmed ? ['待核实 ' + next.unconfirmed] : []),
      '异常 ' + (failures.length - (next.unconfirmed ?? 0)), '排队 ' + next.queued, ...(next.skipped ? ['已跳过 ' + next.skipped] : []),
    ];
    for (const part of parts) {
      const span = document.createElement('span');
      if (part.startsWith('异常') && part !== '异常 0') span.className = 'danger';
      span.textContent = part;
      counts.append(span);
    }
    get('.current').hidden = !current;
    get('.current strong').textContent = current?.stage ?? '';
    get('.current .muted').textContent = current ? [current.productId,current.template].filter(Boolean).join(' · ') : '';
    problems.hidden = !failures.length;
    get('summary').textContent = `查看待处理商品（${failures.length}）`;
    const list = get('.failures');
    list.replaceChildren();
    for (const item of failures) {
      const row = document.createElement('div');
      row.className = 'problem';
      const problem = document.createElement('div');
      problem.textContent = item.productId;
      const detail = document.createElement('span');
      detail.className = 'muted';
      detail.textContent = item.detail;
      problem.append(detail);
      row.append(problem);
      if (item.retryable || item.hasTab) {
        const button = document.createElement('button');
        button.textContent = item.retryable ? '重试' : '核对';
        button.className = item.retryable ? 'retry' : '';
        button.disabled = busy;
        button.onclick = () => void act(item.retryable ? 'retry' : 'focus',item);
        row.append(button);
      }
      list.append(row);
    }
    pause.hidden = status === 'done';
    pause.textContent = status === 'paused' ? '继续任务' : '暂停任务';
    skip.hidden = !current;
    skip.textContent = current?.needsCheck ? '跳过并核对' : '跳过当前';
    tick();
    fit();
  }

  let revision = 0;
  async function refresh() {
    const version = ++revision;
    try {
      const reply = await chrome.runtime.sendMessage({type:'workflow-panel',action:'read'});
      if (version !== revision) return;
      if (!reply?.ok) throw Error(reply?.error || '无法读取任务');
      render(reply.panel);
    } catch {
      if (!chrome.runtime?.id) host.remove();
      else if (state) showError('任务状态同步失败，请检查扩展是否已重新加载。');
    }
  }
  function showError(text:string) {
    error.textContent = text;
    error.hidden = false;
    fit();
  }
  async function act(action:string, item?: {productId:string; sessionId?:string}) {
    if (!state || busy) return;
    error.hidden = true;
    busy = true;
    for (const button of root.querySelectorAll<HTMLButtonElement>('main button')) button.disabled = true;
    try {
      const reply = await chrome.runtime.sendMessage({type:'workflow-panel', action, id:state.id,
        productId:item?.productId, sessionId:item?.sessionId});
      if (!reply?.ok) throw Error(reply?.error || '操作失败，请查看任务详情');
    } catch (reason) {
      showError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      busy = false;
      for (const button of root.querySelectorAll<HTMLButtonElement>('main button')) button.disabled = false;
      void refresh();
    }
  }
  pause.onclick = () => void act(state?.status === 'paused' ? 'resume' : 'pause');
  skip.onclick = () => void act('skip',state?.current);
  get('[data-action=details]').onclick = () => void act('details');
  return {refresh,tick};
}

export function installTaskPanel() {
  const url = new URL(location.href);
  const editor = url.href.startsWith(chrome.runtime.getURL('editor/index.html?'));
  if (!editor && url.origin !== 'https://csp.aliexpress.com') return;
  if (editor && !url.searchParams.get('session')?.startsWith('wf-')) return;
  let panel: ReturnType<typeof buildPanel> | undefined;
  function update() {
    if (!panel && !editor && !isSellerList(new URL(location.href)) && !identifyProduct(location.href)) return;
    panel ??= buildPanel();
    void panel.refresh();
  }
  chrome.storage.onChanged.addListener((changes,area) => {
    if (area === 'local' && changes[WORKFLOW_KEY]) update();
  });
  document.addEventListener('visibilitychange',() => { if (!document.hidden) update(); });
  window.addEventListener('pageshow',update);
  window.setInterval(() => { if (!document.hidden) panel?.tick(); },1000);
  update();
}
