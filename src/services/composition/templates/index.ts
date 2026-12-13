/**
 * Template registry.
 *
 * The JSON files are the source of truth and are imported as data (Vite and
 * Vitest both handle JSON imports natively, and `resolveJsonModule` is on).
 * Nothing here hardcodes template numbers — `version` bumps land as new files.
 *
 * Keys are `id@version` so the same id can exist several times while a new
 * version is being tried out. `DEFAULT_TEMPLATE_KEY` is what the editor uses
 * until the compose panel lets the user choose.
 */

import heroCloseupV14 from './hero_closeup_package_backdrop.v1.4.json';
import threePoseV10 from './three_pose_figure_collage_white.v1.0.json';
import threePoseV11 from './three_pose_figure_collage_white.v1.1.json';
import darkPosterV10 from './dramatic_glow_character_poster.v1.0.json';
import darkPosterV11 from './dramatic_glow_character_poster.v1.1.json';
import darkPosterV12 from './dramatic_glow_character_poster.v1.2.json';
import boxCornerV11 from './hero_center_box_corner.v1.1.json';
import stretchPanelsV11 from './hero_right_detail_panels_stretch.v1.1.json';
import catalog from './catalog.generated.json';
import {
  parseLayoutTemplate,
  type TemplateParseResult,
} from '../template-schema';
import type { LayoutTemplate } from '../types';
export {PrivateTemplateDirectory, type PrivateTemplateEntry} from './private-directory';

export const TEMPLATE_SOURCES: Readonly<Record<string, unknown>> = {
  ...Object.fromEntries(catalog.entries.map(({definition}) => [templateKey(definition), definition])),
  'hero_closeup_package_backdrop@1.4': heroCloseupV14,
  'three_pose_figure_collage_white@1.0': threePoseV10,
  'three_pose_figure_collage_white@1.1': threePoseV11,
  'dramatic_glow_character_poster@1.0': darkPosterV10,
  'dramatic_glow_character_poster@1.1': darkPosterV11,
  'dramatic_glow_character_poster@1.2': darkPosterV12,
  'hero_center_box_corner@1.1': boxCornerV11,
  'hero_right_detail_panels_stretch@1.1': stretchPanelsV11,
};

export {DEFAULT_TEMPLATE_KEY} from '../../../shared/template-keys';

/**
 * 模板在界面上的中文名，按 **id** 记（不是 `id@version`）。
 *
 * 键用 id 而不是完整 key，是为了让版本升级（新增 `xxx.v1.5.json`）不用再补一次
 * 名字——升级换的是文件，模板本身还是那一个。没登记过的 id 在界面上回落到 id 本身，
 * 所以新增模板忘了起名只会看到英文 id，不会渲染成空白。
 *
 * 名字刻意写得短：它出现在一个 240px 宽的下拉框里，后面还跟着版本号与「（草稿）」。
 */
export const TEMPLATE_TITLES: Readonly<Record<string, string>> = Object.fromEntries(
  catalog.entries.map(({definition, name}) => [definition.id, name]),
);

/** 旧任务可传入完整 key，以保留当时的海报名称。 */
export function templateTitle(key: string): string {
  const source = TEMPLATE_SOURCES[key];
  if (source === boxCornerV11) return '主体居中＋角落包装';
  if (source === stretchPanelsV11) return '主体＋拉伸细节栏';
  if (source === darkPosterV10 || source === darkPosterV11 || source === darkPosterV12) {
    return '深色发光海报';
  }
  const [id] = key.split('@');
  return TEMPLATE_TITLES[id] ?? id;
}

export function templateKey(template: Pick<LayoutTemplate, 'id' | 'version'>): string {
  return `${template.id}@${template.version}`;
}

export function listTemplateKeys(): string[] {
  return catalog.entries.map(({definition}) => templateKey(definition));
}

/** Parse one registered template; returns the validator's full result. */
export function parseTemplateByKey(key: string): TemplateParseResult {
  const source = Object.hasOwn(TEMPLATE_SOURCES, key) ? TEMPLATE_SOURCES[key] : undefined;
  if (source === undefined) {
    return {
      template: null,
      issues: [{ path: '', message: `未注册的模板：${key}（已注册：${listTemplateKeys().join(', ')}）` }],
      warnings: [],
    };
  }
  const parsed = parseLayoutTemplate(source);
  if (parsed.template && (source === darkPosterV11 || source === darkPosterV12 ||
      source === boxCornerV11 || source === stretchPanelsV11 ||
      catalog.entries.some(({ definition }) => templateKey(definition) === key))) {
    parsed.template.publicSingleLineText = true;
  }
  return parsed;
}

/** Parse every registered template — used by the lint test and the panel's picker. */
export function parseAllTemplates(): Array<{ key: string } & TemplateParseResult> {
  return listTemplateKeys().map((key) => ({ key, ...parseTemplateByKey(key) }));
}
