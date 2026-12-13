import type { MyCoverTemplates, ServerApi } from '../../server-api';
import { blobDigest } from '../../content-digest';
import { parseLayoutTemplate, type TemplateParseResult } from '../template-schema';

type RecordRow = MyCoverTemplates['templates'][number];

interface Connection {
  api: ServerApi;
  username: string;
  signedOut?: boolean;
  managed?: boolean;
  markManaged?: () => Promise<void>;
}

export interface PrivateTemplateEntry {
  key: string;
  name: string;
  recordVersion: number;
  digest: string;
  parsed: TemplateParseResult;
  generation: number;
}

export function samePrivateRevision(left: PrivateTemplateEntry, right: PrivateTemplateEntry): boolean {
  return left.key === right.key && left.digest === right.digest &&
    left.recordVersion === right.recordVersion && left.generation === right.generation;
}

function unavailable(message: string): TemplateParseResult {
  return {template:null, issues:[{path:'', message}], warnings:[]};
}

function canonicalJson(value: unknown): string {
  // The workbench may serialize an unchanged definition in a different field order.
  return JSON.stringify(value, (_key, item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
    return Object.fromEntries(Object.keys(item).sort().map(key => [key, item[key]]));
  });
}

function validRow(row: RecordRow): boolean {
  return row && row.enabled === true && Number.isSafeInteger(row.id) && row.id > 0 &&
    Number.isSafeInteger(row.version) && typeof row.name === 'string' && Boolean(row.name.trim());
}

async function readEntry(server: string, owner: string, row: RecordRow, generation: number): Promise<PrivateTemplateEntry> {
  const isPublic = row.scope === 'GLOBAL';
  const parsed = row.formatSupported ? parseLayoutTemplate(row.definition) : unavailable('工作台记录使用旧版模板格式');
  const revision = isPublic ? [server, owner, row.id, row.name, row.definition] : row.definition;
  const digest = await blobDigest(new Blob([canonicalJson(revision)]));
  if (!digest) throw new Error('无法核验模板内容');
  if (isPublic && parsed.template) parsed.template.publicSingleLineText = true;
  return {
    key: isPublic ? `${parsed.template?.id}@${parsed.template?.version}` : 'private:' + JSON.stringify([server, owner, row.id]),
    name: row.name,
    recordVersion: row.version,
    digest,
    generation,
    parsed,
  };
}

function reconcile(next: PrivateTemplateEntry[], current: readonly PrivateTemplateEntry[]) {
  return next.map(entry => {
    const previous = current.find(item => item.key === entry.key);
    if (!previous || previous.digest !== entry.digest || previous.recordVersion !== entry.recordVersion ||
        Boolean(previous.parsed.template) !== Boolean(entry.parsed.template)) return entry;
    return previous.name === entry.name ? previous : {...entry, generation:previous.generation};
  });
}

export class PrivateTemplateDirectory {
  entries: readonly PrivateTemplateEntry[] = [];
  /** Only null permits the packaged registry. An empty array closes every public entry. */
  catalog: readonly PrivateTemplateEntry[] | null = [];
  ready = false;
  error: string | null = null;
  private request = 0;
  private managedServer?: string;

  constructor(
    private readonly connection: () => Promise<Connection | null>,
    private readonly onChange: () => void = () => {},
  ) {}

  clear(): void {
    this.request++;
    this.entries = [];
    this.catalog = [];
    this.ready = false;
    this.error = null;
    this.onChange();
  }

  async refresh(): Promise<boolean> {
    const request = ++this.request;
    let entries: PrivateTemplateEntry[] = [];
    let catalog: PrivateTemplateEntry[] | null = [];
    let error: string | null = null;
    try {
      const connection = await this.connection();
      if (request !== this.request) return false;
      if (!connection || (!connection.managed && this.managedServer !== connection.api.baseUrl)) catalog = null;
      if (connection && !connection.signedOut) {
        const {api} = connection;
        const list = await api.myCoverTemplates();
        if (request !== this.request) return false;
        if (list?.catalogTemplates !== undefined) {
          catalog = [];
          this.managedServer = api.baseUrl;
          if (!connection.managed) await connection.markManaged?.();
        }
        if (list && (!connection.username || list.owner === connection.username)) {
          const read = (row: RecordRow) => readEntry(api.baseUrl, list.owner, row, request);
          const rows = list.templates.filter(row => validRow(row) && row.scope === 'USER');
          entries = await Promise.all(rows.map(read));
          if (list.catalogTemplates !== undefined) {
            const enabled = list.catalogTemplates.filter(row => validRow(row) && row.scope === 'GLOBAL' &&
              row.managed === true && row.formatSupported === true);
            catalog = (await Promise.all(enabled.map(read))).filter(entry => entry.parsed.template);
          } else if (catalog) error = '工作台未返回已同步的公共模板，请检查连接';
        } else if (catalog) {
          error = '请登录当前工作台账号后刷新模板';
        }
      } else if (catalog) error = '请登录工作台后刷新模板';
    } catch (cause) {
      error = cause instanceof Error ? cause.message : '无法同步模板';
    }
    if (request !== this.request) return false;
    this.entries = reconcile(entries, this.entries);
    this.catalog = catalog && reconcile(catalog, this.catalog ?? []);
    this.ready = true;
    this.error = error;
    this.onChange();
    return true;
  }

  parse(key: string): TemplateParseResult {
    return this.find(key)?.parsed ?? unavailable('模板已停用、更新或登录身份已改变');
  }

  find(key: string) {
    const rows = key.startsWith('private:') ? this.entries : this.catalog;
    return rows?.find(entry => entry.key === key);
  }

  async authorize(expected: PrivateTemplateEntry): Promise<boolean> {
    if (!await this.refresh()) return false;
    return this.contains(expected);
  }

  contains(expected: PrivateTemplateEntry): boolean {
    const current = this.find(expected.key);
    return Boolean(current?.parsed.template && samePrivateRevision(current, expected));
  }
}

