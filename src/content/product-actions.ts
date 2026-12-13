/** Serialized by chrome.scripting.executeScript into the seller page's isolated world. */
export async function productAction(
  action: 'snapshot' | 'verify' | 'customs' | 'submit',
  productId: string, channelId: string, before: string[], sessionId?: string,
): Promise<{ ok: boolean; error?: string; images?: string[]; submitted?: boolean }> {
  const view = window as Window & {
    aieeDeletedFirst?: {productId: string; channelId: string; before: string[]};
    QsdAliExpressQuickConfirm?: {
      readCustomsState(root: Document, win: Window): { configured: boolean; button: HTMLButtonElement | null };
      readCustomsDrawer(root: Document, win: Window, baseline: Element[]): {panel: Element | null; button: HTMLButtonElement | null; error: string | null};
      hasExistingCustomsValues(panel: Element, win: Window): boolean;
      isVisible(element: Element, win: Window): boolean;
      isVisibleButton(button: HTMLButtonElement, win: Window): boolean;
      isUncovered(root: Document, button: HTMLButtonElement): boolean;
      ERROR_MESSAGES: {confirmAmbiguous: string};
      findSubmitButton(root: Document, win: Window, unique: boolean): HTMLButtonElement | null;
    };
  };
  const text = (el: Element) => (el.textContent || '').trim();
  const visible = (el: Element) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden';
  // Keep URLs for recovery, compare only known hash-addressed CDN renditions by asset ID.
  function assetKey(raw: string) {
    const match = /^https?:\/\/(?:[a-z0-9-]+\.)*(?:alicdn\.com|aliexpress-media\.com)\/kf\/(S[a-zA-Z0-9]{25,}\.(?:png|jpe?g|webp|avif))(?=[_?!#]|$)/i.exec(raw);
    return match ? '/kf/' + match[1] : raw;
  }
  const equal = (a: string[], b: string[]) => a.length === b.length && a.every((url, i) => assetKey(url) === assetKey(b[i]));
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
  // A window can be minimized after the drawer opens. Keep this invocation
  // and its baseline alive instead of replaying a click on restore.
  async function waitForWindow() {
    if (!sessionId) return 0;
    const start = Date.now();
    for (let attempt = 0; ; attempt++) {
      const reply = await chrome.runtime.sendMessage({type:'workflow-product-ready',sessionId,action});
      if (!reply?.ok) throw Error(reply?.error || '原商品页状态未确认');
      if (window.innerWidth > 0 && window.innerHeight > 0) return Date.now() - start;
      if (attempt >= 20) throw Error('商品窗口已恢复，但页面可视区域仍为空，请核对商品页');
      await new Promise(resolve => setTimeout(resolve,150));
    }
  }
  async function until<T>(read: () => T | null, reason: () => string, timeout = 6000): Promise<T> {
    let end = Date.now() + timeout;
    for (;;) {
      end += await waitForWindow();
      identity();
      const value = read();
      if (value !== null) return value;
      if (Date.now() >= end) throw Error(reason());
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  function checkedGallery() {
    const current = gallery();
    if (!before.length || current.firstSlot !== current.entries[0]?.slot || !equal(current.urls, before)) throw Error('已核实的商品图库已变化');
  }
  try {
    await waitForWindow();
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
      const originals = new Set(before.map(assetKey));
      const newImage = await until(() => {
        const current = gallery().urls;
        const novel = current.filter(url => !originals.has(assetKey(url)));
        if (!novel.length) return null;
        if (novel.length !== 1 || !equal(current.filter(url => assetKey(url) !== assetKey(novel[0])), retained))
          throw Error('无法唯一识别本次新图或原图顺序已变化');
        return novel[0];
      }, () => '上传后未在商品图库中观察到新图片，请核实图库');
      const expected = [newImage, ...retained];
      const key = assetKey(newImage);
      type Gallery = ReturnType<typeof gallery>;
      function position(current: Gallery) {
        const index = current.urls.findIndex(url => assetKey(url) === key);
        if (index < 0 || !equal(current.urls.filter(url => assetKey(url) !== key), retained) ||
            current.urls.length !== expected.length || current.firstSlot !== current.entries[0]?.slot)
          throw Error('排序中的商品图库已变化，请保留本页核实');
        return index;
      }
      // An inert hover control permits one drag only if every sampled image slot still matches.
      async function observeClick(previous: string[], next: string[]) {
        let deadline = Date.now() + 6000;
        for (;;) {
          deadline += await waitForWindow();
          const current = gallery();
          position(current);
          if (equal(current.urls,next) || equal(current.urls,expected)) return current;
          if (!equal(current.urls,previous)) throw Error('左移后的图位与预期不符，请保留本页核实');
          if (Date.now() >= deadline) return null;
          await new Promise(resolve => setTimeout(resolve,100));
        }
      }
      function dragToFirst(previous: string[]) {
        const current = gallery();
        const index = position(current);
        if (!index) return;
        if (!equal(current.urls,previous)) throw Error('拖放前图位已变化');
        const source = current.entries[index].slot;
        const target = current.entries[0].slot;
        const handles = source.matches('[draggable=true]') ? [source] : source.querySelectorAll<HTMLElement>('[draggable=true]');
        if (handles.length !== 1) throw Error('无法唯一确定可拖动的图片');
        const handle = handles[0];
        const transfer = new DataTransfer();
        transfer.effectAllowed = 'move';
        function emit(node: HTMLElement, type: string, fraction: number) {
          const rect = node.getBoundingClientRect();
          return node.dispatchEvent(new DragEvent(type, {bubbles:true,cancelable:true,dataTransfer:transfer,
            clientX:rect.left + rect.width * fraction,clientY:rect.top + rect.height / 2}));
        }
        if (!emit(handle,'dragstart',0.5)) throw Error('页面未接受拖动，请保留当前排序');
        try {
          for (const event of ['dragenter','dragover','drop']) {
            const observed = gallery();
            position(observed);
            if (equal(observed.urls,expected)) break;
            if (!equal(observed.urls,previous) || observed.entries[index].slot !== source || observed.entries[0].slot !== target)
              throw Error('拖放期间图位已变化，请保留本页核实');
            emit(target,event,0.2);
          }
        } finally {
          // Never dispatch into a different product after an SPA navigation.
          identity();
          if (handle.isConnected) emit(handle,'dragend',0.5);
        }
      }
      let current = gallery();
      for (let index = position(current); index > 0; index = position(current)) {
        let source = current.entries[index].slot;
        if (!source.querySelector('span.tool.move-left')) {
          source.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
          source.dispatchEvent(new MouseEvent('mouseenter'));
          await new Promise(resolve => setTimeout(resolve, 50));
          await waitForWindow();
          const hovered = gallery();
          if (position(hovered) !== index || !equal(hovered.urls,current.urls)) throw Error('显示排序控件时图位已变化');
          current = hovered;
          source = hovered.entries[index].slot;
        }
        const left = source.querySelectorAll<HTMLElement>('span.tool.move-left');
        const first = Array.from(source.querySelectorAll<HTMLElement>('button,[role=button]')).filter(el =>
          visible(el) && /^(设为主图|移至首位|置顶)$/.test(text(el) || el.title));
        if (left.length > 1 || first.length > 1) throw Error('排序控件不唯一，请保留本页核实');
        const button = left[0] || first[0];
        if (button) {
          if (button.matches('[aria-disabled=true],.disabled,:disabled')) throw Error('排序控件不可用，请保留当前排序');
          const next = left.length ? current.urls.slice() : expected;
          if (left.length) [next[index - 1], next[index]] = [next[index], next[index - 1]];
          button.click();
          const updated = await observeClick(current.urls,next);
          if (updated) { current = updated; continue; }
        }
        dragToFirst(current.urls);
        break;
      }
      let firstObserved = false;
      const images = await until(() => {
        const observed = gallery();
        if (position(observed) !== 0) {
          if (firstObserved) throw Error('排序后的首图已回退，请核对本页');
          return null;
        }
        // Let the gallery reconcile its DOM after dragend before accepting the new order.
        if (firstObserved) return observed.urls;
        firstObserved = true;
        return null;
      }, () => '未能核实新图稳定停留在第一位，请核实排序');
      area.scrollIntoView?.({block: 'center'});
      return {ok: true, images};
    }
    checkedGallery();
    const core = view.QsdAliExpressQuickConfirm;
    if (!core) throw Error('海关确认组件尚未加载');
    // The floating panel lives in a closed shadow root. Hit testing on the
    // document returns its host. Move only that host and recheck the real hit.
    const buttonUncovered = (button: HTMLButtonElement) => {
      if (core.isUncovered(document,button)) return true;
      const rect = button.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const y = rect.top + rect.height / 2;
      const hit = document.elementFromPoint?.(x,y);
      if (!(hit instanceof HTMLElement) || hit.localName !== 'aiee-task-panel' ||
          hit.parentElement !== document.documentElement) return false;
      const box = hit.getBoundingClientRect();
      Object.assign(hit.style, {
        right:'auto', bottom:'auto',
        left:(x >= window.innerWidth / 2 ? 8 : Math.max(8,window.innerWidth - box.width - 8)) + 'px',
        top:(y >= window.innerHeight / 2 ? 8 : Math.max(8,window.innerHeight - box.height - 8)) + 'px',
      });
      return core.isUncovered(document,button);
    };
    const existing = core.readCustomsDrawer(document, window, []);
    if (existing.panel || existing.error === core.ERROR_MESSAGES.confirmAmbiguous)
      throw Error('已有海关抽屉，请核对后再操作');
    if (action === 'customs') {
      const field = core.readCustomsState(document, window);
      if (!field.configured) {
        if (!field.button) throw Error('海关设置入口不明确');
        const baseline = Array.from(document.querySelectorAll('button')).filter(button => core.isVisible(button, window));
        field.button.click();
        let waitingFor = '海关设置抽屉尚未显示';
        const target = await until(() => {
          const drawer = core.readCustomsDrawer(document, window, baseline);
          if (drawer.error === core.ERROR_MESSAGES.confirmAmbiguous) throw Error(drawer.error);
          if (!drawer.panel) waitingFor = '海关设置抽屉尚未显示';
          else if (!drawer.button) waitingFor = '海关抽屉中未识别到确认按钮';
          else if (!core.hasExistingCustomsValues(drawer.panel, window)) waitingFor = '海关属性缺值或需要人工判断';
          else if (!core.isVisibleButton(drawer.button, window)) waitingFor = '海关确认按钮尚不可用';
          else {
            const rect = drawer.button.getBoundingClientRect();
            if (rect.bottom > window.innerHeight || rect.right > window.innerWidth || rect.top < 0 || rect.left < 0)
              drawer.button.scrollIntoView?.({block:'nearest',inline:'nearest'});
            if (buttonUncovered(drawer.button)) return drawer;
            waitingFor = '海关确认按钮被遮挡或不在可视区域';
          }
          return null;
        }, () => waitingFor + '，请在商品页核实', 20000);
        checkedGallery();
        target.button!.click();
        await until(() => !core.isVisible(target.panel!, window) &&
          core.readCustomsState(document, window).configured ? true : null,
          () => core.isVisible(target.panel!, window) ? '已点击海关确认，抽屉仍然打开，请检查字段提示' :
            '海关抽屉已关闭，页面仍未显示属性已设置或仍有补全提示', 20000);
      }
      checkedGallery();
      area.scrollIntoView?.({block:'center'});
      return {ok: true, images: before};
    }
    if (action !== 'submit' || !core.readCustomsState(document, window).configured) throw Error('海关属性状态需要核实');
    const submit = core.findSubmitButton(document, window, true);
    if (!submit || !core.isVisibleButton(submit, window) || !buttonUncovered(submit))
      throw Error('未找到可用且唯一的提交按钮');
    const receipts = () => Array.from(document.querySelectorAll('[role=status],[role=alert],.next-message,.ant-message-notice,.ait-message-notice,.next-result-title,.ait-result-title,.ant-result-title'))
      .filter(el => visible(el) && /^(?:商品)?(?:提交成功|发布成功)(?:[！!。]|$)/.test(text(el)));
    const old = new Set(receipts());
    const reviewNotice = () => {
      const body = (document.body.innerText ?? document.body.textContent ?? '').replace(/\s/g,'');
      return body.includes('您的商品已经成功提交') && body.includes('商品已经进入审核');
    };
    const existingNotice = reviewNotice();
    checkedGallery();
    submit.click();
    await until(() => receipts().some(el => !old.has(el)) || (!existingNotice && reviewNotice()) ? true : null,
      () => '已点击提交，未观察到成功回执，请到平台核实', 12000);
    return {ok: true, submitted: true};
  } catch (err) {
    return {ok: false, error: err instanceof Error ? err.message : String(err)};
  }
}
