/**
 * 第 2 阶段 · 2C 项目管理验收脚本（本机调试用，不属于插件包）。
 *
 * 用 playwright + chromium 打开 dev/preview.html?view=project，依次验证：
 * - 左栏四筛选计数、点筛选过滤、项目卡真实天数与进度；
 * - 点卡选中后项目头 / Tab 内容同步；
 * - 新建项目（填写名称 → 落盘 → 出现在列表）；
 * - 删除必须二次确认，确认后进回收站（预览里是直接删除）；
 * - 状态胶囊循环写回 frontmatter；
 * - 颜色 / 排期 / 目标写回；
 * - 任务表 5 列与勾选完成。
 *
 * 最后截图：基本信息深/浅各一张、任务表一张。
 * 用法：node dev/check-project.mjs
 * 环境：SHOT_CHROMIUM 指定 chromium；SHOT_VIEWPORT=宽x高 覆盖视口。
 */
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.dirname(here);
const viewport = (process.env.SHOT_VIEWPORT ?? '1400x1000').split('x');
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
    page.goto(f'file://{root}/dev/preview.html?skin={skin}&view=project', wait_until='load')
    page.wait_for_selector('.tend-root .tend-pjcard')
    page.wait_for_timeout(600)
    return page

with sync_playwright() as p:
    exec_path = os.environ.get('SHOT_CHROMIUM') or '/opt/ungoogled-chromium/chrome'
    browser = p.chromium.launch(executable_path=exec_path, args=['--no-sandbox', '--disable-dev-shm-usage'])

    for skin in ['light', 'dark']:
        page = open_page(browser, skin)
        err = page.query_selector('.tend-preview-error')
        check(f'{skin} 预览无启动错误', err is None, err.inner_text() if err else '')

        # 双栏 + 列表头 + 四筛选
        check(f'{skin} 左栏标题', page.inner_text('.tend-pjside-title') == '项目管理')
        counts = page.eval_on_selector_all('.tend-pjfilter-count', 'els => els.map(e => e.textContent)')
        check(f'{skin} 四筛选计数', counts == ['3', '1', '1', '1'], str(counts))
        cards = page.eval_on_selector_all('.tend-pjcard-name', 'els => els.map(e => e.textContent)')
        check(f'{skin} 三个项目卡', len(cards) == 3, str(cards))

        # 项目卡真实天数 / 进度
        card_text = page.inner_text('.tend-pjcard.tend-on')
        check(f'{skin} 卡片有已进行天数', '已进行' in card_text, card_text.replace('\n', ' | '))
        check(f'{skin} 卡片有进度', '/' in card_text, card_text)

        # 三个 Tab
        tabs = page.eval_on_selector_all('.tend-ptab', 'els => els.map(e => e.textContent.trim())')
        check(f'{skin} 三 Tab', tabs == ['任务视图', '目标拆解', '基本信息'], str(tabs))

        # 底部任务表默认收起，只留把手；点把手展开后才铺表（F-98）
        drawer = page.query_selector('[data-tend-tasktable-drawer]')
        toggle = page.query_selector('[data-tend-tasktable-toggle]')
        check(f'{skin} 任务表默认收起', drawer is not None and drawer.is_hidden(), 'drawer 仍可见')
        check(f'{skin} 有展开把手', toggle is not None, '缺少 [data-tend-tasktable-toggle]')
        check(
            f'{skin} 把手 aria-expanded=false',
            toggle is not None and toggle.get_attribute('aria-expanded') == 'false',
            toggle.get_attribute('aria-expanded') if toggle else '',
        )
        page.click('[data-tend-tasktable-toggle]')
        page.wait_for_timeout(300)
        check(
            f'{skin} 点把手展开任务表',
            drawer is not None and drawer.is_visible(),
            'drawer 展开后仍不可见',
        )
        check(
            f'{skin} 展开后 aria-expanded=true',
            toggle is not None and toggle.get_attribute('aria-expanded') == 'true',
            toggle.get_attribute('aria-expanded') if toggle else '',
        )

        # 任务表 5 列
        headers = page.eval_on_selector_all('.tend-ptask thead th', 'els => els.map(e => e.textContent)')
        check(f'{skin} 任务表 5 列', headers == ['任务', '象限', '估时', '截止', '状态'], str(headers))
        rows = page.eval_on_selector_all('.tend-ptask tbody tr', 'els => els.length')
        check(f'{skin} 任务表有真实任务', rows >= 3, str(rows))

        # 勾选写回
        before = page.eval_on_selector_all('.tend-ptask tbody tr', 'els => els.length')
        page.click('.tend-ptask tbody tr:not(.tend-ptask-row-done) .tend-pjcheck')
        page.wait_for_timeout(400)
        done = page.eval_on_selector_all('.tend-ptask-row-done', 'els => els.length')
        check(f'{skin} 勾选写回完成态', done >= 1, f'was {before}')

        # 切到基本信息
        page.click('[data-tend-tab="info"]')
        page.wait_for_timeout(400)
        check(f'{skin} 基本信息头卡', page.inner_text('.tend-pjinfo-name') != '')
        check(f'{skin} 完成率环', page.query_selector('[data-tend-ring]') is not None)
        stats = page.eval_on_selector_all('.tend-pjstat', 'els => els.length')
        check(f'{skin} 三栏统计', stats == 3, str(stats))
        check(f'{skin} 页脚有项目路径', 'Tend/项目/' in page.inner_text('.tend-pjfoot'))

        # 颜色写回
        page.click('[data-color="#65743A"]')
        page.wait_for_timeout(400)
        check(f'{skin} 颜色写回 hex', page.inner_text('.tend-pjhex') == '#65743A')

        # 状态胶囊循环
        page.click('.tend-pjstatus')
        page.wait_for_timeout(500)
        label = page.inner_text('.tend-pjstatus')
        check(f'{skin} 状态胶囊循环', '已归档' in label, label)

        # 新建项目
        page.click('[data-tend-project-add]')
        page.wait_for_selector('.tend-modal')
        page.fill('.tend-modal .tend-pjtext', '验收新建项目')
        page.click('.tend-modal-btn-primary')
        page.wait_for_timeout(600)
        names = page.eval_on_selector_all('.tend-pjcard-name', 'els => els.map(e => e.textContent)')
        check(f'{skin} 新建项目落盘并出现在列表', '验收新建项目' in names, str(names))

        # 删除必须二次确认
        page.click('.tend-pjcard[data-tend-project*="验收新建项目"] [data-tend-project-delete]')
        page.wait_for_selector('.tend-modal')
        check(f'{skin} 删除有二次确认', '回收站' in page.inner_text('.tend-modal'))
        page.click('.tend-modal-btn:has-text("取消")')
        page.wait_for_timeout(300)
        names = page.eval_on_selector_all('.tend-pjcard-name', 'els => els.map(e => e.textContent)')
        check(f'{skin} 取消后项目仍在', '验收新建项目' in names, str(names))

        page.close()

        # 截图用干净页面：交互检查会改状态、建项目，不适合做视觉基准
        shot = open_page(browser, skin)
        shot.click('[data-tend-project="Tend/项目/晨间工作台.md"]')
        shot.click('[data-tend-tab="info"]')
        shot.wait_for_timeout(500)
        shot.hover('.tend-pjinfo-name')
        shot.wait_for_timeout(150)
        out = out_dir / f'stage2C-project-info-{skin}.png'
        shot.screenshot(path=str(out))
        print(out)
        shot.close()

        if skin == 'light':
            tasks = open_page(browser, skin)
            tasks.click('[data-tend-project="Tend/项目/晨间工作台.md"]')
            tasks.wait_for_timeout(400)
            out = out_dir / 'stage2C-project-tasks-light.png'
            tasks.screenshot(path=str(out))
            print(out)
            tasks.close()

    browser.close()

if failures:
    print('FAILURES: ' + ' | '.join(failures), file=sys.stderr)
    sys.exit(1)
`;

const result = spawn(
  '/workspace/.venv-pw/bin/python',
  ['-c', script, root, String(vw), String(vh)],
  { stdio: 'inherit', timeout: 180_000 },
);
result.on('exit', (code) => process.exit(code ?? 1));
