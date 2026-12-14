# Tend

Tend 是一个 [Obsidian](https://obsidian.md) 插件，用来在自己的笔记库里做目标、项目、任务和日常规划。任务仍是笔记里的 Markdown 行，项目、目标、便签和循环规则是库中的普通笔记；插件提供视图，并在安全的前提下把改动写回这些文件，不会另外建数据库，也不会改写你的笔记格式。

本文面向打算在本机加载本地构建的使用者。

**English summary.** Tend is an Obsidian plugin for goals, projects, tasks, and day-to-day planning inside a plain Markdown vault. Tasks stay Markdown lines; projects, goals, notes, and recurrence rules are ordinary notes. Tend adds views and writes changes back safely without a separate database. The interface follows Obsidian's language and supports English, Turkish, German, French, Spanish, Simplified Chinese, Traditional Chinese, Japanese, Russian, Italian, Brazilian Portuguese, and Korean. Traditional Chinese (zh-TW, zh-HK, zh-MO, and zh-Hant) shows Traditional Chinese, not Simplified Chinese. An unlisted language shows English, and European Portuguese (pt-PT) is treated as unlisted. If the language cannot be read, the interface falls back to Simplified Chinese. Version 0.6.13 requires Obsidian 1.5.0 or newer and is not desktop-only. Command names, settings, navigation, buttons, dialogs, notices, and banners follow the same language rule. User-authored task titles, project names, notes, and fixed headings already written into vault files are never translated.

**当前版本：0.6.13**（见 `package.json` 与 `manifest.json`）。需要 Obsidian 1.5.0 或更高版本。`manifest.json` 中 `isDesktopOnly` 为 `false`，插件本身不是仅限桌面的二进制包。

## 能做什么

主视图按四组导航，共十个页面：

| 分组 | 视图 | 说明 |
| --- | --- | --- |
| 主功能 | 首页 | 问候卡（时段问候、日期、本月/本年完成数、格言）和 24 小时便签时间轴。双击空白处可新建便签，拖动卡片可改开始时间（按 15 分钟吸附）。打开库后还会给出到期与逾期汇总横幅，并用胶囊显示「今日到期」「逾期」「收件箱」数量。日期不多时，横幅也会带上尚未安排计划日的收件箱条目，并提供把计划日补到这些条目上的入口。顶栏芯片与待办清单、日待办上的到期/逾期高亮，与横幅使用同一套计数。 |
| 主功能 | 待办清单 | 按重要 / 紧急分成四象限。可撰写新任务、勾选完成、跨象限拖拽，也可编辑已有任务上的日期、估时、项目等标记。每一行可以删除：只从原笔记去掉该任务行，不删除整篇笔记。任务若有完成时间，会在项目名称后显示「完成 YYYY-MM-DD」。 |
| 待办任务 | 日待办 | 今天的任务时间轴和完成情况汇总。可批量结转逾期任务和今日到期任务，计划日已经是今天的条目不会再算作候选。批量结转不加二次确认。 |
| 待办任务 | 周待办 | 本周七天看板。 |
| 待办任务 | 月待办 | 整月日历，可点日期下钻。 |
| 待办任务 | 年待办 | 全年各月进度。 |
| 任务规划 | 项目管理 | 项目列表，以及任务视图、目标拆解和基本信息。任务画布上空泳道的加号为常显的平面圆；底部任务表默认收起，点一下可以展开。 |
| 任务规划 | 循环任务 | 循环规则与到今天为止的实例。Tend 不会在后台自动跑规则，只在打开 Obsidian 或手动执行命令时补生成实例（幂等）。 |
| 探索 | 日历视图 | 把任务、便签和里程碑汇总在日历里，可跳到源笔记。 |
| 探索 | 人生热力图 | 按周格子呈现完成记录，一年一行。起点日期可在设置里填写；留空时按库里最早一条完成记录所在年的第 1 周起算，没有完成记录时从今年第 1 周起算。不会用任何人的生日做默认值。 |

顶栏还可搜索任务（`Cmd` / `Ctrl` + `K`）、跳转到其他视图，以及切换皮肤。

任务会读取整个库里的 Markdown 任务行（`- [ ]` / `- [x]`），不限于 Tend 根目录；在 Tend 里新建的任务默认写到根目录下的收件箱（默认 `Tend/收件箱.md`）。可从横幅进入「安排收件箱」面板，为未处理条目补计划日后再移出收件箱；移出前也可以补象限或项目。没有指定项目时，移出后落到每日任务目录下的 `YYYY-MM-DD.md`；日期是计划日优先，否则截止日期，两个都没有则用当天。默认目录是 `{当前根目录}/任务`（即默认 `Tend/任务`），可在设置里改每日任务目录。已有 `YYYY-MM.md` 不会自动拆成一天一篇，全库扫描所以视图仍能看到旧任务。改目录后旧文件不搬家、不合并。项目、目标、便签和循环规则只放在你设定的 Tend 根目录（默认 `Tend/`）下。插件自己的 `data.json` 只存界面偏好、皮肤、计时状态等。它不修改 `.obsidian/` 里的其它配置，也不写任何不带 `tend-` 作用域的全局样式。删除项目、目标、便签或循环规则时，走 Obsidian 的回收站接口，不永久删除；删除项目不会改写仍写在别的笔记里的任务行。卸载或停用插件后，这些笔记仍是标准 Markdown，可以继续用其它工具打开。

本文不声称上述每一屏都已与官方原型 1:1 一致。循环视图和人生热力图仍有测试数据不可比的限制，全产品视觉验收尚未收口。

---

## 如何加载本地构建

若你已经拿到构建好的三个文件（`main.js`、`styles.css`、`manifest.json`），按下面做即可。不需要安装 Node.js。

1. 在你的 Obsidian 库中建立插件目录：

   ```text
   <你的 vault>/.obsidian/plugins/tend/
   ```

2. 把下面三个文件放进该目录（只需这三个）：

   ```text
   main.js
   manifest.json
   styles.css
   ```

3. 打开 Obsidian → 设置 → 第三方插件 → 关闭「安全模式」→ 刷新已安装插件 → 启用 **Tend**。

4. 启用后可用：

   - 左侧功能区的幼苗图标，或命令面板中的「打开 Tend」，打开主视图；
   - 命令「撤销上一次写回」，回滚最近一次任务行写回（最多 20 步）；
   - 命令「生成循环任务实例」，按规则补齐到今天为止的实例任务行。

设置页可以改：皮肤模式（跟随 Obsidian / 强制浅色 / 强制深色）、问候昵称（可留空）、首页格言、人生热力图起点日期、Tend 根目录、每日任务目录（留空时使用 `{根目录}/任务`），以及是否在新建任务时使用与 Tasks 插件相通的 emoji 语法。

---

## 如何从源码构建

在开发机上需要 Node.js 18 或更高版本，以及 npm。

```bash
npm install
npm test              # 运行测试
npm run build         # 先做 TypeScript 类型检查，再打包出生产用的 main.js
```

`npm run build` 会做全量类型检查（含测试和 `dev/`），再用 esbuild 把入口 `main.ts` 打成 CommonJS 的 `main.js`。`obsidian`、`electron`、`@codemirror/*`、`@lezer/*` 保持为外部依赖，由 Obsidian 运行时提供。`styles.css` 和 `manifest.json` 是源文件，构建不会生成它们。

开发监听与浏览器预览（`npm run dev`、`npm run build:preview`、打开 `dev/preview.html`）见 `README-dev.md`。预览用的是中性假数据，不能代替在官方 Obsidian 里加载本插件。

构建完成后，仍按上一节把 `main.js`、`manifest.json`、`styles.css` 拷进 vault 的插件目录。

---

## 数据放在哪里

Tend 没有独立数据库，也没有另外的隐藏索引文件。

- **任务**就是笔记里的普通任务行。写回时只改目标标记，行内其它内容尽量保持原样；对不上唯一目标时会拒绝写入，不会猜一行写下去。
- **项目 / 目标 / 便签 / 循环规则**默认放在 `Tend/项目`、`Tend/目标`、`Tend/便签`、`Tend/循环` 下，用 frontmatter 里的 `tend:` 字段标记类型，正文留给你自己写。
- **`data.json`** 只保存界面偏好和计时状态，不保存任务正文或实体内容。

任务行可选用与 [Obsidian Tasks](https://publish.obsidian.md/tasks) 相通的日期、优先级、循环等 emoji 写法（可在设置里关闭「新建时写 emoji」；关闭后仍能解析已有标记）。这只是语法兼容，并不附带安装 Tasks 插件。

---

## 许可与销售状态

Tend 是专有软件，正式许可见仓库根目录的 [LICENSE](LICENSE)。本仓库公开可见不等于开源。设置页中的打赏是自愿支持，不是购买正式版，也不等于开通许可。

Tend 计划先以**邀请制付费试点**的方式提供，**现在并不对外公开销售**。

2026-11-19 已批准若干买断与使用原则（例如：所购主版本可永久使用，以后的主版本为可选付费升级；不得写成一次购买即终身免费升级所有未来大版本；未授权、过期或退款不得锁死或毁掉笔记）。价格、可激活设备台数、试用规则和销售地区**尚未决定**，本文也不填写这些数字。

**当前这份 0.6.1 构建尚未实现许可校验、开通、停用、迁移或凭证找回。** 加载插件不要求许可证文件，也不代表已经获得正式授权。插件清单中的作者字段为 Eason Li。

---

## 当前没有的功能

下面这些不要当成已经做完：

- 许可与权益校验功能尚未实现。
- 按既有约定，定时提醒（F-42）、系统通知、导出今日、额外排序，以及原先的 `dayMore`（F-37），不在当前范围。
- 全产品与官方原型的 1:1 视觉验收尚未宣布完成。

---

## 例外与兼容

已接受的例外、正式核对中记下的限制、扫描预算口径，以及版本兼容说明，见同目录的 `例外与兼容说明.md`。扫描不再把「不读文件内容、2000 篇 ≤ 200ms」当作验收门。

---

## 仓库与构建产物

插件源码在本仓库。加载到 Obsidian 时只需要根目录下的三个文件：`main.js`、`manifest.json`、`styles.css`。本仓库根目录的 `main.js` 是 0.6.1 已核验的生产构建；请勿用一次本地 `npm run build` 的输出直接替换后，当作同一核验包发布。
