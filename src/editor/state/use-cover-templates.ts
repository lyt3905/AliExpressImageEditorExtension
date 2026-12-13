import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { STORAGE_KEYS } from '../../shared/constants';
import { ServerApi } from '../../services/server-api';
import { loadSettings } from '../../services/settings';
import {
  DEFAULT_TEMPLATE_KEY, PrivateTemplateDirectory, listTemplateKeys, parseTemplateByKey, templateTitle,
} from '../../services/composition/templates';
import type { ComposeTemplateOption } from '../components/ComposePanel';
import type { TemplateParseResult } from '../../services/composition/template-schema';

function publicOption(key: string): ComposeTemplateOption {
  const parsed = parseTemplateByKey(key);
  const [id, version] = key.split('@');
  return {
    key, id, version, title:templateTitle(key), status:parsed.template?.status ?? '',
    unavailable: parsed.issues.map(issue => `${issue.path} ${issue.message}`).join('；'),
  };
}

const publicOptions = listTemplateKeys().map(publicOption);
const defaultId = DEFAULT_TEMPLATE_KEY.split('@')[0];

function resolveSelection(directory: PrivateTemplateDirectory, key: string) {
  if (directory.find(key)?.parsed.template) return key;
  const rows = directory.catalog;
  if (rows === null) {
    if (key && !key.startsWith('private:') && parseTemplateByKey(key).template) return key;
    return DEFAULT_TEMPLATE_KEY;
  }
  const previousId = key.split('@')[0];
  const preferred = rows.find(entry => entry.parsed.template?.id === previousId) ??
    rows.find(entry => entry.parsed.template?.id === defaultId) ?? rows[0];
  return preferred?.key ?? '';
}

async function currentConnection() {
  const settings = await loadSettings();
  const api = new ServerApi(settings.serverUrl);
  // Persist only the fact that this server controls the global catalog, never a user's definitions.
  const key = STORAGE_KEYS.managedCoverCatalogPrefix + api.baseUrl;
  const [session, local] = await Promise.all([
    chrome.storage.session.get(STORAGE_KEYS.coverTemplatesSignedOut), chrome.storage.local.get(key),
  ]);
  return {
    api, username:settings.username, signedOut:Boolean(session[STORAGE_KEYS.coverTemplatesSignedOut]),
    managed:local[key] === true, markManaged:() => chrome.storage.local.set({[key]:true}),
  };
}

export function useCoverTemplates(enablePrivate: boolean) {
  const selected = useRef('');
  const [templateKey, setTemplateKey] = useState('');
  const [, rerender] = useReducer(n => n + 1, 0);
  const [directory] = useState(() => new PrivateTemplateDirectory(currentConnection, () => {
    selected.current = resolveSelection(directory, selected.current);
    setTemplateKey(selected.current);
    rerender();
  }));

  const refresh = useCallback(() => directory.refresh(), [directory]);
  useEffect(() => {
    const onFocus = () => { void refresh(); };
    const onStorage = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const settings = changes[STORAGE_KEYS.settings];
      const identityChanged = area === 'local' && settings &&
        (settings.newValue?.serverUrl !== settings.oldValue?.serverUrl ||
         settings.newValue?.username !== settings.oldValue?.username);
      if (identityChanged || (area === 'session' && STORAGE_KEYS.coverTemplatesSignedOut in changes)) {
        directory.clear();
        void refresh();
      }
    };
    void refresh();
    window.addEventListener('focus', onFocus);
    chrome.storage.onChanged.addListener(onStorage);
    return () => {
      window.removeEventListener('focus', onFocus);
      chrome.storage.onChanged.removeListener(onStorage);
      directory.clear();
    };
  }, [directory, refresh]);

  const parse = useCallback((key: string): TemplateParseResult =>
    !key.startsWith('private:') && directory.catalog === null ? parseTemplateByKey(key) : directory.parse(key), [directory]);
  const select = useCallback((key: string) => {
    if ((!enablePrivate && key.startsWith('private:')) || !parse(key).template) return;
    selected.current = key;
    setTemplateKey(key);
  }, [enablePrivate, parse]);
  const entries = directory.entries;
  const catalog = directory.catalog;
  const current = directory.find(templateKey);
  const active = templateKey.startsWith('private:') ? current : undefined;
  const revision = current ? `${current.recordVersion}:${current.digest}` : '';
  const authorizeSelection = useCallback(async () => {
    if (!templateKey || selected.current !== templateKey) return false;
    if (!await directory.refresh() || selected.current !== templateKey) return false;
    return current ? directory.contains(current) : directory.catalog === null && Boolean(parse(templateKey).template);
  }, [current, directory, parse, templateKey]);

  const options = useMemo(() => {
    const result: ComposeTemplateOption[] = catalog === null ? [...publicOptions] : [];
    // An in-flight verified workflow can reopen its pinned, archived revision.
    if (catalog === null && templateKey && !templateKey.startsWith('private:') && !result.some(option => option.key === templateKey)) {
      result.push(publicOption(templateKey));
    }
    for (const entry of [...(catalog ?? []), ...(enablePrivate ? entries : [])]) {
      const {template, issues} = entry.parsed;
      result.push({
        key:entry.key, id:template?.id ?? entry.key, title:entry.name, version:template?.version ?? '?',
        status:template?.status ?? '', private:entry.key.startsWith('private:'),
        unavailable:issues.map(issue => `${issue.path} ${issue.message}`).join('；'),
      });
    }
    return result;
  }, [catalog, enablePrivate, entries, templateKey]);
  return {templateKey, options, parse, select, refresh, authorizeSelection, active, directory, revision,
    ready:directory.ready, error: directory.error};
}

