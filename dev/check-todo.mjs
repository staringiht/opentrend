/**
 * 第 2 阶段 · 2B 四象限验收脚本（本机调试用，不属于插件包）。
 *
 * 用 playwright + chromium 打开 dev/preview.html?view=todo，依次验证：
 * - 快速输入：Enter 提交、/q1 /30m #项目 真正写回并出现在对应宫格；
 * - 项目不存在时 toast 且不创建；
 * - 象限内「＋ 添加」聚焦输入框并切换默认象限；
 * - 勾选写回完成态；
 * - 跨象限拖拽写回 #Q token。
 *
 * 最后额外截一张交互后的图（勾选 + 拖拽 + 新任务），深/浅各一张。
 * 用法：node dev/check-todo.mjs
 * 环境：SHOT_CHROMIUM 指定 chromium；SHOT_VIEWPORT=宽x高 覆盖视口。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const viewport = (process.env.SHOT_VIEWPORT ?? '1400x1040').split('x');
const [vw, vh] = [Number(viewport[0]), Number(viewport[1])];

const script = String.raw`
import sys, os, pathlib
from playwright.sync_api import sync_playwright

root = sys.argv[1]
vw, vh = int(sys.argv[2]), int(sys.argv[3])
out_dir = pathlib.Path(root) / '.shots' / 'stage2'
out_dir.mkdir(parents=True, exist_ok=True)

failures = []

def check(name, ok, detail=''):
    if ok:
        print(f'PASS {name}')
    else:
        failures.append(f'{name}{"：" + detail if detail else ""}')
        print(f'FAIL {name} {detail}')

def open_page(browser, skin):
    page = browser.new_page(viewport={'width': vw, 'height': vh}, device_scale_factor=1)
    page.set_default_timeout(15000)
    page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=todo', wait_until='load')
    page.wait_for_selector('.tend-root .tend-todo-task')
    page.wait_for_timeout(500)
    return page

with sync_playwright() as p:
    exec_path = os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome'
    browser = p.chromium.launch(executable_path=exec_path, args=['--no-sandbox', '--disable-dev-shm-usage'])

    for skin in ['light', 'dark']:
        page = open_page(browser, skin)

        # 宫格与标题
        titles = page.eval_on_selector_all('.tend-todo-qtitle', 'els => els.map(e => e.textContent)')
        check(f'{skin} 四宫格标题', titles == ['重要 · 紧急', '重要 · 不紧急', '不重要 · 紧急', '不重要 · 不紧急'], str(titles))
        counts = page.eval_on_selector_all('.tend-todo-qcount', 'els => els.map(e => e.textContent)')
        check(f'{skin} 每格都有未完成计数', len(counts) == 4 and all(int(c) >= 0 for c in counts), str(counts))

        # 快速输入：Enter + 三种语法
        page.fill('.tend-todo-input', '验收任务 /q1 /25m #晨间工作台')
        page.press('.tend-todo-input', 'Enter')
        page.wait_for_timeout(400)
        q1_titles = page.eval_on_selector_all(
            '.tend-todo-q[data-tend-quadrant="Q1"] .tend-todo-tasktitle', 'els => els.map(e => e.textContent)')
        check(f'{skin} Enter 提交后落在 Q1', '验收任务' in q1_titles, str(q1_titles))
        check(f'{skin} 输入框已清空', page.input_value('.tend-todo-input') == '')
        row = page.query_selector('.tend-todo-q[data-tend-quadrant="Q1"] .tend-todo-task:has-text("验收任务")')
        if row:
            est = (row.query_selector('.tend-todo-pill-est').inner_text()
                   if row.query_selector('.tend-todo-pill-est') else None)
            pj = (row.query_selector('.tend-todo-pill-project').inner_text()
                  if row.query_selector('.tend-todo-pill-project') else None)
            check(f'{skin} 估时 pill 写回', est == '25m', str(est))
            check(f'{skin} 项目 pill 写回', pj == '晨间工作台', str(pj))
        else:
            check(f'{skin} 估时 pill 写回', False, '未找到新任务')

        # 项目不存在：toast 提示，不创建
        before = page.eval_on_selector_all('.tend-todo-task', 'els => els.length')
        page.fill('.tend-todo-input', '不该创建 #不存在的项目')
        page.press('.tend-todo-input', 'Enter')
        page.wait_for_timeout(400)
        toast_el = page.query_selector('.tend-toast')
        toast = toast_el.inner_text() if toast_el else ''
        after = page.eval_on_selector_all('.tend-todo-task', 'els => els.length')
        check(f'{skin} 未知项目有 toast 提示', '不存在的项目' in toast, toast)
        check(f'{skin} 未知项目不创建任务', after == before, f'{before} -> {after}')
        page.fill('.tend-todo-input', '')

        # 象限内添加：聚焦 + pending 象限
        page.click('.tend-todo-q[data-tend-quadrant="Q3"] .tend-todo-qadd')
        page.wait_for_timeout(150)
        check(f'{skin} 象限内添加聚焦输入框', page.evaluate("document.activeElement?.classList.contains('tend-todo-input')"))
        check(f'{skin} pending 象限切到 Q3',
              page.get_attribute('.tend-todo-target', 'data-tend-target') == 'Q3')
        page.fill('.tend-todo-input', '象限内添加验收')
        page.click('.tend-todo-add')
        page.wait_for_timeout(400)
        q3_titles = page.eval_on_selector_all(
            '.tend-todo-q[data-tend-quadrant="Q3"] .tend-todo-tasktitle', 'els => els.map(e => e.textContent)')
        check(f'{skin} 按钮提交落到 Q3', '象限内添加验收' in q3_titles, str(q3_titles))

        # 勾选
        first = page.query_selector('.tend-todo-q[data-tend-quadrant="Q1"] .tend-todo-task:not(.tend-todo-task-done)')
        target_id = first.get_attribute('data-tend-task')
        first.query_selector('.tend-todo-cb').click()
        page.wait_for_timeout(500)
        done = page.query_selector(f'[data-tend-task="{target_id}"]')
        check(f'{skin} 勾选后进入完成态', 'tend-todo-task-done' in (done.get_attribute('class') or ''))

        # 跨象限拖拽：把 Q4 的一条未完成任务拖到 Q1
        drag = page.query_selector('.tend-todo-q[data-tend-quadrant="Q4"] .tend-todo-task:not(.tend-todo-task-done)')
        if drag:
            title = drag.query_selector('.tend-todo-tasktitle').inner_text()
            page.drag_and_drop(
                '.tend-todo-q[data-tend-quadrant="Q4"] .tend-todo-task:not(.tend-todo-task-done)',
                '.tend-todo-q[data-tend-quadrant="Q1"]',
            )
            page.wait_for_timeout(600)
            q1_titles = page.eval_on_selector_all(
                '.tend-todo-q[data-tend-quadrant="Q1"] .tend-todo-tasktitle', 'els => els.map(e => e.textContent)')
            check(f'{skin} 拖拽后任务进入 Q1', title in q1_titles, f'{title} / {q1_titles}')
        else:
            check(f'{skin} 拖拽后任务进入 Q1', False, 'Q4 没有可拖拽任务')

        page.wait_for_timeout(300)
        out = out_dir / f'stage2B-todo-{skin}-interaction.png'
        page.screenshot(path=str(out))
        print(out)
        page.close()

    browser.close()

if failures:
    print('FAILURES:')
    for item in failures:
        print(' -', item)
    sys.exit(1)
print('ALL CHECKS PASSED')
`;

const child = spawn(
  '/workspace/.venv-pw/bin/python',
  ['-c', script, root, String(vw), String(vh)],
  { stdio: 'inherit', timeout: 180_000 },
);
child.on('exit', (code) => process.exit(code ?? 1));
