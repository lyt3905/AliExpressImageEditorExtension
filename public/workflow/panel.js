(() => {
  'use strict';
  const id = new URLSearchParams(location.search).get('id');
  const el = name => document.getElementById(name);
  const stages = {
    queued: '等待处理', scanning: '读取商品', editing: '生成主图', filling: '回填商品图片',
    verifying: '核对图片与属性', submitting: '正在提交', review: '待你提交', submitted: '已提交',
    unknown: '提交结果待核实', manual: '需人工处理', skipped: '已跳过',
  };
  const states = {draft:'待选择', running:'处理中', paused:'已暂停', done:'已结束'};
  let task;
  let selected;
  let draftDirect = false;
  let busy = false;
  let reading = false;
  let revision = 0;
  let rowsKey;
  function error(message) {
    el('error').textContent = message;
    el('error').hidden = !message;
  }
  function node(tag, value, style) {
    const n = document.createElement(tag);
    n.textContent = value;
    if (style) n.className = style;
    return n;
  }
  function draw() {
    const batch = task.kind === 'batch';
    const draft = batch && task.status === 'draft';
    if (!selected) selected = new Set(task.items.map(item => item.productId));
    const count = draft ? selected.size : task.items.filter(item => item.status !== 'skipped').length;
    const direct = draft ? draftDirect : task.direct;
    el('workspace').hidden = false;
    el('heading').textContent = batch ? '批量更换商品主图' : '更换商品主图';
    el('summary').textContent = '店铺 ' + task.shop + ' · ' + (draft ? '已选 ' + count + ' / ' + task.items.length : count) + ' 件 · ' + states[task.status];
    el('mode-label').textContent = (batch ? '本批' : '本件') + '换好后直接提交';
    el('direct').checked = direct;
    el('direct').disabled = busy || !(draft || (!batch && task.status === 'running' && ['queued','scanning','editing'].includes(task.items[0]?.status)));
    el('mode-note').textContent = direct ? '核对成功后将向平台提交本次选择的 ' + count + ' 件商品。' : '换好后保留编辑页，等你核对并提交。';
    el('select-label').hidden = !draft;
    el('all').checked = count === task.items.length && count > 0;
    el('all').indeterminate = count > 0 && count < task.items.length;
    el('all').disabled = busy;
    el('start').hidden = !draft;
    el('pause').hidden = task.status !== 'running';
    el('resume').hidden = task.status !== 'paused';
    el('start').disabled = busy || !count;
    el('pause').disabled = el('resume').disabled = busy;
    const key = JSON.stringify([task.items,draft,busy,[...selected]]);
    if (key === rowsKey) return;
    rowsKey = key;
    const list = document.createDocumentFragment();
    for (const item of task.items) {
      const li = document.createElement('li');
      li.dataset.productId = item.productId;
      if (draft) {
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.disabled = busy;
        checkbox.checked = selected.has(item.productId);
        checkbox.setAttribute('aria-label','选择商品 ' + item.productId);
        checkbox.onchange = () => {
          if (checkbox.checked) selected.add(item.productId);
          else selected.delete(item.productId);
          draw();
          Array.from(el('items').children).find(row => row.dataset.productId === item.productId)?.querySelector('input')?.focus();
        };
        li.append(checkbox);
      }
      const info = node('div','','info');
      info.append(node('strong',item.title || '商品 ' + item.productId),node('p','商品 ID ' + item.productId,'meta'));
      if (item.reason) info.append(node('p','驳回原因：' + item.reason,'meta'));
      if (!draft) info.append(node('span',stages[item.status] || item.status,'state'));
      if (item.detail) info.append(node('p',item.detail,'meta'));
      li.append(info);
      if (Number.isInteger(item.tabId)) {
        const focus = node('button','查看编辑页');
        focus.disabled = busy;
        focus.onclick = () => act('focus',{productId:item.productId});
        li.append(focus);
      }
      list.append(li);
    }
    el('items').replaceChildren(list);
  }
  async function request(action, args = {}) {
    const result = await chrome.runtime.sendMessage({type:'workflow-' + action,id,...args});
    if (!result?.ok) throw Error(result?.error || '任务暂时无法读取，请确认扩展已启用。');
    return result.task;
  }
  async function refresh() {
    if (busy || reading || !id) return;
    reading = true;
    const at = revision;
    try {
      const next = await request('state');
      if (at !== revision) return;
      if (!next) throw Error('未找到该任务。');
      task = next;
      draw();
      if (el('error').dataset.source === 'read') error('');
    } catch (e) {
      if (at === revision) {
        el('workspace').hidden = true;
        el('summary').textContent = '无法读取任务';
        el('error').dataset.source = 'read';
        error(e.message);
      }
    } finally { reading = false; }
  }
  async function act(action, args = {}) {
    if (busy) return;
    revision++;
    busy = true;
    error('');
    draw();
    try { task = await request(action,args) || task; }
    catch (e) { el('error').dataset.source = 'action'; error(e.message); }
    finally { busy = false; draw(); void refresh(); }
  }
  el('all').onchange = () => {
    selected = new Set(el('all').checked ? task.items.map(item => item.productId) : []);
    draw();
  };
  el('direct').onchange = () => {
    if (task.status === 'draft') { draftDirect = el('direct').checked; draw(); }
    else void act('mode',{direct:el('direct').checked});
  };
  el('start').onclick = () => act('start',{selected:[...selected],direct:draftDirect});
  el('pause').onclick = () => act('pause');
  el('resume').onclick = () => act('resume');
  if (!id) { el('summary').textContent = '无法打开任务'; error('缺少任务编号，请从商品页点击扩展图标。'); return; }
  void refresh();
  setInterval(refresh,1200);
})();
