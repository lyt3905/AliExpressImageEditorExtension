/** Serialized by chrome.scripting.executeScript into the seller page's isolated world. */
export async function productAction(
  action: 'snapshot' | 'verify' | 'customs' | 'submit',
  productId: string, channelId: string, before: string[],
): Promise<{ ok: boolean; error?: string; images?: string[]; submitted?: boolean }> {
  type Result = {button: HTMLButtonElement | null};
  const view = window as Window & {
    aieeDeletedFirst?: {productId: string; channelId: string; before: string[]};
    QsdAliExpressQuickConfirm?: {
      findNewDrawerConfirmButton(root: Document, win: Window, baseline: Element[]): Result;
      findSubmitButton(root: Document, win: Window, unique: boolean): HTMLButtonElement | null;
      findGoToSettingsButton(root: Document, win: Window): Result;
    };
  };
  const text = (el: Element) => (el.textContent || '').trim();
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  const equal = (a: string[], b: string[]) => JSON.stringify(a) === JSON.stringify(b);
  function identity() {
    const url = new URL(location.href);
    if (/login|passport/i.test(url.hostname) || /(?:login|signin)/i.test(url.pathname) ||
      Array.from(document.querySelectorAll('iframe[src*="/login"],input[type=password]')).some(visible))
      throw Error('登录已失效，请完成登录');
    if (Array.from(document.querySelectorAll('iframe[src*="captcha"],[id*=captcha],[class*=captcha]')).some(visible))
      throw Error('页面要求人机验证，请完成验证');
    if (url.origin !== 'https://csp.aliexpress.com' || url.pathname !== '/ait/cn_pop/item_product/product_publish' ||
        !productId || !channelId || url.searchParams.get('productId') !== productId || url.searchParams.get('channelId') !== channelId)
      throw Error('商品或店铺与任务不一致');
  }
  function gallery() {
    identity();
    const areas = document.querySelectorAll('.imageUploadWrap');
    if (areas.length !== 1) throw Error('无法唯一确定商品图片区');
    const slots = Array.from(areas[0].querySelectorAll<HTMLElement>('.sell-o-image-item'));
    const entries = slots.flatMap(slot => {
      const img = slot.querySelector<HTMLImageElement>('img[src]');
      if (!img && !slot.classList.contains('has-url')) return [];
      const url = img?.currentSrc || img?.src || '';
      if (!/^https?:\/\//.test(url)) throw Error('商品图片尚无稳定地址');
      return [{slot, url}];
    });
    return { entries, urls: entries.map(item => item.url), area: areas[0], firstSlot: slots[0] };
  }
  async function until<T>(read: () => T | null, timeout = 6000): Promise<T> {
    const end = Date.now() + timeout;
    do {
      identity();
      const value = read();
      if (value !== null) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    } while (Date.now() < end);
    throw Error('未观察到预期的平台状态，请保留本页核实');
  }
  function checkedGallery() {
    const current = gallery();
    if (!before.length || current.firstSlot !== current.entries[0]?.slot || !equal(current.urls, before)) throw Error('已核实的商品图库已变化');
  }
  function customsSection() {
    const buttons = Array.from(document.querySelectorAll('button')).filter(b => visible(b) && text(b) === '去设置');
    for (const button of buttons) {
      for (let parent = button.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (text(parent).length > 1100) break;
        if (text(parent).includes('海关监管属性') && buttons.filter(b => parent.contains(b)).length === 1)
          return {button, section: parent};
      }
    }
    // A configured, read-only field may render the tag without an edit button.
    const labels = Array.from(document.querySelectorAll('label,span,dt,div')).filter(el =>
      visible(el) && el.childElementCount === 0 && text(el) === '海关监管属性');
    if (labels.length === 1) {
      for (let parent = labels[0].parentElement; parent && parent !== document.body; parent = parent.parentElement) {
        if (text(parent).length > 450) break;
        const tags = Array.from(parent.querySelectorAll('.ait-tag,.ant-tag,.next-tag,[role=status],span')).filter(el =>
          visible(el) && /^已设置[\s×✕]*$/.test(text(el)));
        if (tags.length) return {button: null, section: parent};
      }
    }
    throw Error('无法确定海关监管属性区域');
  }
  const warning = (el: Element) => /请重新补全|请.{0,8}(?:补全|设置|填写)海关监管属性/.test(text(el));
  function configured() {
    const {section} = customsSection();
    if (!/已设置/.test(text(section)) || warning(section)) return false;
    // The orange validation notice can be rendered as a sibling of the field.
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const parent = walker.currentNode.parentElement;
      if (parent && /重新补全并提交海关监管属性/.test(walker.currentNode.textContent || '') && visible(parent)) return false;
    }
    return true;
  }
  try {
    const {urls, area} = gallery();
    if (!urls.length) throw Error('商品尚无可核对的原图');
    if (action === 'snapshot') {
      const current = gallery();
      if (current.firstSlot !== current.entries[0]?.slot) throw Error('无法确认原首图');
      delete view.aieeDeletedFirst;
      return {ok: true, images: urls};
    }
    if (action === 'verify') {
      if (!before.length) throw Error('缺少回填前图位');
      const removed = view.aieeDeletedFirst;
      const retained = removed?.productId === productId && removed.channelId === channelId && equal(before, removed.before)
        ? before.slice(1) : before;
      const newImage = await until(() => {
        const current = gallery().urls;
        const novel = current.filter(url => !before.includes(url));
        if (!novel.length) return null;
        if (novel.length !== 1 || !equal(current.filter(url => url !== novel[0]), retained))
          throw Error('无法唯一识别本次新图或原图顺序已变化');
        return novel[0];
      });
      const {entries, firstSlot: target} = gallery();
      const source = entries.find(item => item.url === newImage)!.slot;
      if (source !== target) {
        const move = Array.from(source.querySelectorAll<HTMLElement>('button,[role=button]')).filter(el =>
          visible(el) && /^(设为主图|移至首位|置顶)$/.test(text(el) || el.title));
        if (move.length === 1) move[0].click();
        else {
          const transfer = new DataTransfer();
          const drag = source.querySelector<HTMLElement>('[draggable=true]') || source;
          const rect = target.getBoundingClientRect();
          const options = {bubbles: true, cancelable: true, dataTransfer: transfer,
            clientX: rect.left + rect.width * 0.2, clientY: rect.top + rect.height / 2};
          for (const [node, event] of [[drag,'dragstart'],[target,'dragenter'],[target,'dragover'],[target,'drop'],[drag,'dragend']] as const) {
            identity();
            node.dispatchEvent(new DragEvent(event, options));
          }
        }
      }
      const images = await until(() => {
        const current = gallery();
        return current.firstSlot === current.entries[0]?.slot && equal(current.urls, [newImage, ...retained]) ? current.urls : null;
      });
      area.scrollIntoView?.({block: 'center'});
      return {ok: true, images};
    }
    checkedGallery();
    if (action === 'customs') {
      if (!configured()) {
        const {button} = customsSection();
        const core = view.QsdAliExpressQuickConfirm;
        if (!button || !core || core.findGoToSettingsButton(document, window).button !== button) throw Error('海关设置入口不明确');
        const baseline = Array.from(document.querySelectorAll('button')).filter(visible);
        button.click();
        const confirm = await until(() => core.findNewDrawerConfirmButton(document, window, baseline).button);
        const drawer = confirm.closest('[role=dialog],.next-drawer,.ant-drawer-content,.next-dialog,.ait-drawer-content,[class*=drawer-content]');
        if (!drawer) throw Error('请人工核对海关抽屉');
        const fields = Array.from(drawer.querySelectorAll<HTMLElement>('select,input:not([type=hidden]),textarea,[role=combobox]')).filter(visible);
        const unresolved = Array.from(drawer.querySelectorAll(
          '[aria-invalid=true],.next-form-item-error,.ant-form-item-has-error,.ait-form-item-has-error,' +
          '.ant-select-selection-placeholder,.ait-select-selection-placeholder',
        )).some(visible);
        if (!fields.length || unresolved || fields.some(el => {
          if (el instanceof HTMLInputElement && /^(checkbox|radio)$/.test(el.type)) return true;
          const select = el.closest('.ant-select,.ait-select');
          const selected = select?.querySelector('.ant-select-selection-item,.ait-select-selection-item');
          const value = selected ? text(selected) : el.matches('input,select,textarea')
            ? (el as HTMLInputElement).value.trim() : el.getAttribute('aria-valuetext')?.trim();
          return !value || /请选择|请填写/.test(value);
        }))
          throw Error('海关属性缺值或需要人工判断');
        checkedGallery();
        confirm.click();
        await until(() => !visible(confirm) && configured() ? true : null);
      }
      checkedGallery();
      area.scrollIntoView?.({block:'center'});
      return {ok: true, images: before};
    }
    if (action !== 'submit' || !configured()) throw Error('海关属性状态需要核实');
    const submit = view.QsdAliExpressQuickConfirm?.findSubmitButton(document, window, true);
    if (!submit || submit.disabled || submit.getAttribute('aria-disabled') === 'true') throw Error('未找到可用且唯一的提交按钮');
    const receipts = () => Array.from(document.querySelectorAll('[role=status],[role=alert],.next-message,.ant-message-notice,.ait-message-notice,.next-result-title,.ait-result-title,.ant-result-title'))
      .filter(el => visible(el) && /^(?:商品)?(?:提交成功|发布成功)(?:[！!。]|$)/.test(text(el)));
    const old = new Set(receipts());
    checkedGallery();
    submit.click();
    await until(() => receipts().some(el => !old.has(el)) ? true : null, 12000);
    return {ok: true, submitted: true};
  } catch (err) {
    return {ok: false, error: err instanceof Error ? err.message : String(err)};
  }
}
