/**
 * Service worker: orchestration only.
 *
 *   action click
 *     -> active AliExpress tab
 *     -> content script scan
 *     -> bounded-concurrency download
 *     -> IndexedDB blobs + session record
 *     -> open editor tab
 *
 * Cutout happens in the editor tab, never here, so the worker can be
 * terminated at any time without losing work.
 */

import { EXTENSION_TITLE, IMAGE_DOWNLOAD_CONCURRENCY } from '../shared/constants';
import { AppError, ErrorCode, messageOf, toAppError, type ErrorCodeValue } from '../shared/errors';
import { createRequestId, sendToTab, type ExtensionMessage, type MessageResponse } from '../shared/messages';
import type { ScannedImage, SessionImage } from '../shared/types';
import { evaluatePageGate } from '../shared/page-gate';
import { downloadImageBlob, runWithConcurrency } from './download-manager';
import { closeEditorTabs } from './editor-tab';
import { registerWorkflow } from './workflow';
import { isSellerList } from '../shared/workflow-panel';
import { registerMessageRouter, type MessageHandlers } from './message-router';
import { registerQuickSearchAndAutoItem } from './quick-search-autoitem';
import { fillPageImage } from './page-filler';
import { buildSessionRecord, createSessionId, openEditorTab, readSessionMeta, saveSessionMeta } from './session-manager';
import { putBlob, putSession } from '../services/indexed-db';
import { downloadDataUrl } from '../services/downloader';
import { appendError } from '../services/error-log';
import { recordActivity } from '../services/activity-log';
import { recordFill } from '../services/fill-log';
import { ServerApi, type AuthUser } from '../services/server-api';
import { clearCredentials, loadCredentials, loadSettings, saveCredentials, saveSettings } from '../services/settings';

// ---------------------------------------------------------------- badge feedback

async function setBadge(text: string, title: string, color = '#1a73e8'): Promise<void> {
  try {
    await chrome.action.setBadgeText({ text });
    await chrome.action.setBadgeBackgroundColor({ color });
    await chrome.action.setTitle({ title });
  } catch {
    /* badge errors are never fatal */
  }
}

async function reportFailure(error: unknown, operation: string): Promise<void> {
  const appError = toAppError(error, '处理失败');
  const reason = appError.code === ErrorCode.UNSUPPORTED_PAGE || appError.code === ErrorCode.NO_ACTIVE_TAB
    ? appError.message : '详见「账号连接」的错误详情';
  await recordActivity({level:'error', message:`${operation}失败 · ${appError.code} · ${reason}`});
  await setBadge('!', `${EXTENSION_TITLE}：${appError.message}`, '#d93025');
  // 记进历史而不是覆盖：同一个问题反复出现（比如连着点几个非商品页的标签）时，
  // 只留最后一条就看不出它是"又来了"还是"另一个毛病"。
  await appendError({ code: appError.code, message: appError.message, at: Date.now() });
  console.error('[AIEE]', appError.code, appError.message);
}

// ---------------------------------------------------------------- content script bridge

async function ensureContentScript(tabId: number): Promise<void> {
  const ping: ExtensionMessage = { type: 'PING', requestId: createRequestId('ping') };
  try {
    const response = await sendToTab<unknown>(tabId, ping);
    if (response?.ok) return;
  } catch {
    /* not injected yet — fall through */
  }
  try {
    await chrome.scripting.executeScript({ target: { tabId }, files: ['content-script.js'] });
  } catch (error) {
    throw new AppError(ErrorCode.CONTENT_SCRIPT_UNAVAILABLE, `无法注入内容脚本：${messageOf(error)}`);
  }
}

async function scanTab(tabId: number): Promise<{
  images: ScannedImage[];
  strategy: string;
  productCode: string | null;
  productTitle: string | null;
  onlyKits: boolean;
}> {
  await ensureContentScript(tabId);
  const message: ExtensionMessage = { type: 'SCAN_ACTIVE_TAB', requestId: createRequestId('scan') };

  let response: MessageResponse<{
    images: ScannedImage[];
    strategy: string;
    productCode: string | null;
    productTitle: string | null;
    onlyKits: boolean;
  }>;
  try {
    response = await sendToTab<{
      images: ScannedImage[];
      strategy: string;
      productCode: string | null;
      productTitle: string | null;
      onlyKits: boolean;
    }>(tabId, message);
  } catch (error) {
    throw new AppError(ErrorCode.CONTENT_SCRIPT_UNAVAILABLE, `内容脚本无响应：${messageOf(error)}`);
  }
  if (!response?.ok || !response.data) {
    const code = (response?.error?.code as ErrorCodeValue | undefined) ?? ErrorCode.UNKNOWN;
    throw new AppError(code, response?.error?.message ?? '扫描失败');
  }
  return response.data;
}

// ---------------------------------------------------------------- main flow

export async function runScanFlow(tab: chrome.tabs.Tab, workflowSession?: string): Promise<number | undefined> {
  const tabId = tab.id;

  if (typeof tabId !== 'number') throw new AppError(ErrorCode.NO_ACTIVE_TAB, '找不到当前标签页');

  const gate = evaluatePageGate(tab.url);
  if (!gate.ok) {
    // Log the offending URL: the badge can only show one short line, and
    // without the raw value a rejection like this is undebuggable.
    console.warn('[AIEE] page gate rejected', gate.reason, gate.rawUrl || '(无地址)');
    throw new AppError(ErrorCode.UNSUPPORTED_PAGE, gate.message);
  }

  const tabUrl = gate.url.href;

  await setBadge('…', `${EXTENSION_TITLE}：正在扫描商品主图…`);

  const { images, strategy, productCode, productTitle, onlyKits } = await scanTab(tabId);
  if (workflowSession && !await workflow.inStage(workflowSession,'editing')) return;
  console.log('[AIEE] scanned', images.length, 'images via', strategy);
  await recordActivity({level:'info', message:`已扫描到 ${images.length} 张主图，开始下载`});

  await setBadge('…', `${EXTENSION_TITLE}：正在下载 ${images.length} 张图片…`);

  const downloadStart = performance.now();
  const downloaded = await runWithConcurrency(images, IMAGE_DOWNLOAD_CONCURRENCY, async (image) => ({
    image,
    result: await downloadImageBlob(image.url),
  }));

  if (workflowSession) await workflow.recordTiming(workflowSession,'download',performance.now() - downloadStart)
    .catch(error => console.warn('[AIEE] 读取原图计时未保存',error));
  const sessionImages: SessionImage[] = [];
  const failures: string[] = [];

  for (const entry of downloaded) {
    if (!entry.ok) {
      failures.push(entry.error.message);
      continue;
    }
    const { image, result } = entry.value;
    const blobId = `blob-${image.id}`;
    try {
      await putBlob(blobId, result.blob);
    } catch (error) {
      failures.push(messageOf(error));
      continue;
    }
    sessionImages.push({
      id: image.id,
      index: image.index,
      blobId,
      url: image.url,
      width: result.width || image.width,
      height: result.height || image.height,
      // Page slot label (商品正面图 …) so the editor can tell the five apart.
      ...(image.label ? { label: image.label } : {}),
      // Keep the seller console's own slot number alongside it: it is the only
      // stable slot identity, and it is what a filled image would be offered
      // back to.
      ...(image.slotIndex !== undefined ? { slotIndex: image.slotIndex } : {}),
      // v1: every scanned main image is selected by default.
      selected: true,
      cutoutStatus: 'idle',
    });
  }

  await recordActivity({level:failures.length ? 'warning' : 'info',
    message:`主图下载完成，成功 ${sessionImages.length} 张，失败 ${failures.length} 张`});
  if (sessionImages.length === 0) {
    throw new AppError(ErrorCode.NO_IMAGES, `未能下载任何商品主图${failures.length ? `（${failures[0]}）` : ''}`);
  }

  if (workflowSession && failures.length) {
    throw new AppError(ErrorCode.NO_IMAGES, `部分原图未能读取，请检查后重试（${failures[0]}）`);
  }
  const sessionId = workflowSession || createSessionId();
  const record = buildSessionRecord({
    id: sessionId,
    sourceTabId: tabId,
    sourceUrl: tabUrl,
    images: sessionImages,
    productCode,
    productTitle,
    onlyKits,
  });
  await putSession(record);
  await saveSessionMeta({
    id: record.id,
    createdAt: record.createdAt,
    sourceTabId: record.sourceTabId,
    sourceUrl: record.sourceUrl,
    imageIds: record.imageIds,
    ...(record.productCode ? { productCode: record.productCode } : {}),
    ...(record.productTitle ? { productTitle: record.productTitle } : {}),
    ...(record.onlyKits ? { onlyKits: true } : {}),
  });

  if (workflowSession && !await workflow.inStage(workflowSession,'editing')) return;
  const editor = await openEditorTab(sessionId, Boolean(workflowSession));
  await recordActivity({level:'info', message:'已打开图片编辑器'});
  await setBadge('', `${EXTENSION_TITLE}：已下载 ${sessionImages.length} 张图片`);
  return editor.id;
}

// ---------------------------------------------------------------- message handlers

const handlers: MessageHandlers = {
  /**
   * Persist a caller-provided session (blobs must already be in IndexedDB) and
   * open the editor for it.
   */
  async createEditorSession(payload) {
    if (!payload?.images?.length) {
      throw new AppError(ErrorCode.NO_IMAGES, '会话缺少图片数据');
    }
    const sessionId = createSessionId();
    const record = buildSessionRecord({
      id: sessionId,
      sourceTabId: payload.sourceTabId,
      sourceUrl: payload.sourceUrl,
      images: payload.images,
    });
    await putSession(record);
    await saveSessionMeta({
      id: record.id,
      createdAt: record.createdAt,
      sourceTabId: record.sourceTabId,
      sourceUrl: record.sourceUrl,
      imageIds: record.imageIds,
    });
    await openEditorTab(sessionId);
    return { sessionId };
  },

  async downloadComposite(payload) {
    const downloadId = await downloadDataUrl(payload.dataUrl, payload.filename);
    return { downloadId, filename: payload.filename };
  },

  /**
   * Put the composed PNG back into the product form.
   *
   * The session record is the only place the source tab is remembered, so an
   * expired session is reported as such instead of being guessed at. Failures
   * also land on the toolbar badge: the flow deliberately brings the product
   * page to the front, so the editor's status bar may not be visible when the
   * result comes back.
   */
  async replacePageImage(payload, senderTabId) {
    const meta = await readSessionMeta(payload.sessionId);
    if (!meta) {
      throw new AppError(ErrorCode.SESSION_NOT_FOUND, '会话已过期，请从商品页重新点击插件图标进入编辑器');
    }

    await setBadge('…', `${EXTENSION_TITLE}：正在把图片回填到商品页…`);
    try {
      const guard = await workflow.claimFill(payload.sessionId, senderTabId, payload.manualFill === true);
      const result = await fillPageImage(payload, meta, guard, guard && !payload.manualFill
        ? async () => {
          if (!await workflow.inStage(payload.sessionId,'filling')) throw Error('当前商品已停止回填');
        } : undefined);
      /*
        账本记在后台，不记在编辑器里：回填成功后编辑器可能立刻自己关掉
        （`auto-close.ts`），而那一次记录必须比标签页活得久。失败不进这张表 ——
        那是错误记录的事；这张表回答的是"哪些商品已经换过主图"。
      */
      if (!guard && result.status !== 'failed') {
        await recordFill({
          productCode: meta.productCode,
          title: meta.productTitle ?? '',
          url: meta.sourceUrl,
          status: result.status,
        });
      }
      await setBadge(
        result.status === 'success' ? '' : '!',
        `${EXTENSION_TITLE}：${result.message}`,
        result.status === 'success' ? '#1a73e8' : '#f9ab00',
      );
      await recordActivity({level:result.status === 'success' ? 'info' : 'warning',
        message:result.status === 'success' ? '图片回填成功' : '图片回填需要核对，请查看商品页'});
      return result;
    } catch (error) {
      await reportFailure(error, '图片回填');
      throw error;
    }
  },

  /**
   * Close the editor tab that has finished its fill.
   *
   * Sent by the editor itself as the fallback half of its auto-close, i.e. only
   * when the page is somehow still alive after asking to close. By then the user
   * has already been told the fill finished, so this stays silent: no badge, no
   * error report — a tab that refuses to close is not news worth interrupting
   * for. See `editor-tab.ts` for why a tab id is never accepted.
   */
  async closeEditorTab(payload) {
    const closed = await closeEditorTabs(payload.sessionId);
    return { closed };
  },

  getSettings() {
    return loadSettings();
  },

  async saveSettings(payload) {
    const next = await saveSettings({
      directSubmit: payload.directSubmit,
      singleDirectSubmit: payload.singleDirectSubmit,
      serverUrl: payload.serverUrl,
      username: payload.username,
      // Omitted (undefined) = leave the stored mirror alone; `''` clears it.
      ...(payload.brandCatalogUrl !== undefined ? { brandCatalogUrl: payload.brandCatalogUrl } : {}),
      /*
        `vision` used to be dropped right here. The Options page sent it, the
        handler never forwarded it, and `saveSettings` therefore kept the old
        value — the fields looked editable but every save silently reverted them
        on the next page load. Field-by-field merge happens inside `saveSettings`,
        so a partial patch is exactly what it wants.
      */
      ...(payload.vision ? { vision: payload.vision } : {}),
    });
    if (payload.password) {
      await saveCredentials({ serverUrl: next.serverUrl, username: next.username, password: payload.password });
    }
    return next;
  },

  async getAuthState() {
    const settings = await loadSettings();
    const api = new ServerApi(settings.serverUrl);
    const user = await api.currentUser().catch(() => null);
    return { loggedIn: Boolean(user), user };
  },

  async login(payload) {
    const api = new ServerApi(payload.serverUrl);
    const user: AuthUser = await api.login(payload.username, payload.password);
    // Settings are persisted; the password only lives in chrome.storage.session.
    await saveSettings({ serverUrl: payload.serverUrl, username: payload.username });
    await saveCredentials({ serverUrl: payload.serverUrl, username: payload.username, password: payload.password }, true);
    return user;
  },

  async logout() {
    const settings = await loadSettings();
    await clearCredentials();
    await new ServerApi(settings.serverUrl).logout();
    return { loggedIn: false } as const;
  },
};

// ---------------------------------------------------------------- wiring

const workflow = registerWorkflow(runScanFlow);
// Focus changes alone miss minimizing or restoring a non-focused window.
setInterval(() => void workflow.refreshWindows().catch(console.error), 1500);
chrome.action.onClicked.addListener((tab) => {
  void recordActivity({level:'info', message:'已点击插件图标'});
  if (tab.id != null && tab.url && isSellerList(new URL(tab.url))) {
    void ensureContentScript(tab.id).catch(() => console.warn('[AIEE] 无法在列表显示换图面板'));
  }
  void workflow.click(tab).catch((error) => reportFailure(error, '启动换图'));
});

registerMessageRouter(handlers);
registerQuickSearchAndAutoItem();

// Printed so the running build can be identified from the service worker's own
// console. An extension can be reloaded from chrome://extensions far less often
// than it is rebuilt, and "which version is live" is then the first question.
try {
  void recordActivity({level:'info', message:`插件后台已启动 · v${chrome.runtime.getManifest().version}`});
  console.log(
    `[AIEE] service worker 已启动：v${chrome.runtime.getManifest().version}` +
      '（若与 chrome://extensions 上显示的版本号不同，说明这份扩展还没重新加载）',
  );
} catch {
  /* 版本号只用于诊断，读不到也不影响扩展 */
}

chrome.runtime.onInstalled.addListener(() => {
  void setBadge('', EXTENSION_TITLE);
  void loadCredentials(); // warm the volatile credential cache path
});
