import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = resolve(root, 'src/services/composition/templates/catalog.generated.json');
const configured = process.env.COVER_CATALOG_DIR;
const catalog = resolve(configured || resolve(root, '../toy-item-local/cover-studio/catalog'));
const builder = resolve(catalog, 'build_catalog.py');
if (existsSync(builder)) {
  const result = spawnSync(process.env.PYTHON || 'python', [builder, output, ...process.argv.slice(2)], { stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
} else if (configured) {
  throw new Error(`找不到所指定的公共模板目录：${catalog}`);
} else {
  const bundle = JSON.parse(readFileSync(output, 'utf8'));
  if (bundle.formatVersion !== 1 || !Array.isArray(bundle.entries) || !bundle.entries.length) {
    throw new Error('随扩展发布的模板清单无效');
  }
  console.log(`使用已打包的公共模板（${bundle.entries.length} 个版式）`);
}
