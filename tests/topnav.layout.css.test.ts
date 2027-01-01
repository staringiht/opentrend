/**
 * 顶栏专注计时胶囊布局回归：
 * - 胶囊可收缩、任务名省略且图标 / 时钟 / 按钮不收缩；
 * - 导航菜单锁定内容宽度，工具组可收缩，二者始终由 flex 布局留出间距不重叠；
 * - 容器 <=1120px / <=1024px 时胶囊紧凑化（窄容器隐藏任务名，名称保留在 title / aria）。
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const styles = readFileSync(resolve(process.cwd(), 'styles.css'), 'utf8');

function ruleBody(selector: string): string {
  const needle = `\n${selector} {`;
  const start = styles.indexOf(needle);
  if (start < 0) return '';
  const begin = styles.indexOf('{', start) + 1;
  const finish = styles.indexOf('}', begin);
  return finish < 0 ? '' : styles.slice(begin, finish);
}

describe('0.8 顶栏计时胶囊与菜单不重叠', () => {
  it('胶囊可收缩，任务名 ellipsis，图标 / 时钟 / 按钮固定不收缩', () => {
    const capsule = ruleBody('.tend-root .tend-focus-timer');
    expect(capsule).toMatch(/min-width:\s*0;/);
    expect(capsule).toMatch(/flex:\s*0 1 auto;/);
    expect(capsule).toMatch(/overflow:\s*hidden;/);

    const name = ruleBody('.tend-root .tend-focus-timer-name');
    expect(name).toMatch(/min-width:\s*0;/);
    expect(name).toMatch(/overflow:\s*hidden;/);
    expect(name).toMatch(/text-overflow:\s*ellipsis;/);
    expect(name).toMatch(/white-space:\s*nowrap;/);

    for (const selector of [
      '.tend-root .tend-focus-timer-icon',
      '.tend-root .tend-focus-timer-clock',
      '.tend-root .tend-focus-timer-btn',
    ]) {
      expect(ruleBody(selector), selector).toMatch(/flex:\s*none;/);
    }
  });

  it('菜单保持内容宽度不收缩，工具组可收缩且按钮固定尺寸', () => {
    const menu = ruleBody('.tend-root .tend-menu');
    expect(menu).toMatch(/flex-shrink:\s*0;/);

    const tools = ruleBody('.tend-root .tend-tools');
    expect(tools).toMatch(/margin-left:\s*auto;/);
    expect(tools).toMatch(/display:\s*flex;/);
    expect(tools).toMatch(/min-width:\s*0;/);
    expect(tools).toMatch(/flex:\s*0 1 auto;/);

    expect(styles).toMatch(
      /\.tend-root \.tend-tools > \.tend-newtask-btn,[\s\S]*?\.tend-root \.tend-tools > \.tend-tool-btn,[\s\S]*?\.tend-root \.tend-tools > \.tend-skin-btn\s*\{[\s\S]*?flex:\s*none;/,
    );
  });

  it('窄容器下紧凑化胶囊并在 <=1024px 隐藏任务名', () => {
    const compact1120 = styles.indexOf('@container tend (max-width: 1120px)');
    const compact1024 = styles.indexOf('@container tend (max-width: 1024px)');
    expect(compact1120).toBeGreaterThanOrEqual(0);
    expect(compact1024).toBeGreaterThan(compact1120);

    const block1120 = styles.slice(compact1120, compact1024);
    expect(block1120).toMatch(/\.tend-root \.tend-focus-timer\s*\{[\s\S]*?gap:\s*4px;[\s\S]*?padding:\s*0 3px 0 6px;/);
    expect(block1120).toMatch(/\.tend-root \.tend-focus-timer-name\s*\{[\s\S]*?max-width:\s*64px;/);

    const block1024 = styles.slice(compact1024, compact1024 + 500);
    expect(block1024).toMatch(/\.tend-root \.tend-focus-timer\s*\{[\s\S]*?gap:\s*3px;[\s\S]*?padding:\s*0 2px 0 5px;/);
    expect(block1024).toMatch(/\.tend-root \.tend-focus-timer-name\s*\{[\s\S]*?display:\s*none;/);
  });
});
