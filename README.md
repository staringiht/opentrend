# Tend

Tend is a **task and planning plugin for Obsidian**. It turns the Markdown task lines already in your vault into views for today, the week, the month, and the year, plus a four-quadrant to-do list, projects and goals, recurring tasks, a calendar, and a life grid. Tasks stay ordinary Markdown lines in your notes, and Tend does not keep a separate database.

## What problem does Tend solve?

Obsidian is good at keeping notes, but tasks written in those notes are spread across many files, and it is hard to see what is due today, what is overdue, and what has not been planned yet.

Tend reads the Markdown task lines (`- [ ]` / `- [x]`) across your vault and gathers them into one workspace. You can capture a task quickly, sort it by importance and urgency, give it a scheduled date or a due date, link it to a project, and review what you finished, without moving your tasks out of Markdown.

When you change a task in Tend, the change is written back to the original task line. If Tend cannot identify exactly one target line, it refuses to write instead of guessing.

## Who is Tend for?

Tend is for Obsidian users who want day-to-day planning to live in their vault:

- People who write tasks as checkboxes in notes and want to see them by day, week, month, and year.
- People who like to prioritize with an important / urgent four-quadrant list.
- People who plan larger work as projects with goals and milestones.
- People who want recurring responsibilities, a calendar overview, and a long-term view of completed work.

## Core features

### Home

Home shows a greeting card with a time-of-day greeting, the date, the number of tasks completed this month and this year, and a motto you can change in settings. Below it is a 24-hour note timeline. Double-click an empty spot to create a note, and drag a note card to change its start time (snapped to 15 minutes).

When the vault opens, a summary banner reports what is due today and what is overdue, and chips show the counts for due today, overdue, and inbox items. When there is room, the banner also lists inbox items that have no scheduled date yet and offers a way to plan them.

### To-do List

The To-do List groups tasks into four quadrants by important and urgent. You can write new tasks, check tasks off, drag tasks between quadrants, and edit an existing task's title, description, linked note, scheduled date, due date, estimate, project, and quadrant. Deleting a task removes only that task line from its source note; the note itself is not deleted.

Next to the quadrants, the To-do List also has an **Unassigned tasks** area for tasks that are not in a quadrant, and smart lists:

- **Inbox**: unfinished tasks in the inbox file.
- **Today**: unfinished tasks scheduled for today, or due today when no scheduled date is set.
- **This week**: unfinished tasks scheduled or due Monday through Sunday of this week.
- **Overdue**: unfinished tasks due before today.
- **No date**: unfinished tasks with no scheduled or due date, excluding the inbox.

The quick-add input accepts short syntax such as `/q1` for a quadrant, `/30m` for an estimate, and `#project` to link a project, along with date phrases such as `tomorrow`.

### Daily, Weekly, Monthly, and Yearly Tasks

- **Daily Tasks** shows today's task timeline, progress, and a summary of completion. You can start and stop a focus timer, record a result for a task, and carry overdue and due-today tasks over to today in one step. The **Review** button creates or opens the daily review note.
- **Weekly Tasks** shows a seven-day board. Columns use the scheduled date, or the due date when there is no scheduled date. You can add a task in a day column and drag a task to another day to reschedule it. The **Review** button creates or opens the weekly review note.
- **Monthly Tasks** shows a full month calendar with each day's tasks, and lets you click a day to see its tasks.
- **Yearly Tasks** shows the twelve months of a year with completed and overdue counts, and lets you open a month in Monthly Tasks.

Daily review notes are saved as `{Tend root}/回顾/YYYY-MM-DD.md` and weekly review notes as `{Tend root}/回顾/YYYY-Www.md`. When a review note is generated again, only the generated section is refreshed, and text you wrote outside that section is kept.

### Projects and goals

Projects shows a project list that can be filtered by All, Active, Archived, Closed, and To review. Each project has three tabs:

- **Task view**: a task canvas with a Gantt view of goals, and a task table that is collapsed by default and can be expanded.
- **Goals**: goals broken down by level, from milestone to yearly, quarterly, monthly, and weekly goals, with progress.
- **Info**: the project name, status, color, start and planned end dates, project goal, task progress, and an optional recurring review interval.

Renaming a project changes only its display name; the project ID and task links stay the same. Deleting a project moves the project note to the trash and does not change project tags in task lines.

### Recurring tasks

Recurring tasks are saved as rule notes. You can choose a frequency such as daily, weekly, monthly, quarterly, or yearly, set an optional end date and estimate, pause and resume rules, skip the next occurrence, and act on several rules at once.

Tend does not run rules in the background. It fills in occurrences up to today when Obsidian opens, or when you run the **Generate recurring task instances** command. By default, missed planned dates are caught up to today; a rule can instead count the next date from the day you complete it.

### Calendar

Calendar brings tasks, notes, and milestones together in month, week, and day modes, and lets you open the source note of an item.

### Life Grid

Life Grid shows completed tasks as weekly cells, with one row per year; darker cells mean more completions in that week. You can set the start date in settings. If it is empty, the grid starts from week 1 of the year of the earliest completion, or from week 1 of this year if nothing has been completed. Tend never uses anyone's birthday as the default.

### Inbox

Tasks created in Tend go to the inbox by default (default `Tend/收件箱.md`), unless you choose another destination in settings. The **Plan inbox** panel lets you give unplanned items a scheduled date and move them out of the inbox. Items with a project move to the project note; items without one go to `YYYY-MM-DD.md` in the daily task folder.

### Natural-language dates

Date fields accept `YYYY-MM-DD` or a date phrase in Simplified or Traditional Chinese, English, Turkish, German, French, Spanish, Japanese, Russian, Italian, Brazilian Portuguese, or Korean, such as `tomorrow`, `next Monday`, `in 3 days`, `明天`, or `下周一`. Date phrases are not tied to the interface language, so you can type any of these phrases in any interface.

Supported phrases cover today, tomorrow, the day after tomorrow, yesterday, weekdays of this week and next week, and a number of days ahead. A phrase sets the **scheduled date** by default; it sets the **due date** only when it clearly says due or deadline. Dates are written as `YYYY-MM-DD`. If a phrase cannot be understood, Tend does not guess a date. Clock times are not supported.

### Interface languages

The interface follows Obsidian's language and supports **twelve languages**: English, Turkish, German, French, Spanish, Simplified Chinese, Traditional Chinese, Japanese, Russian, Italian, Brazilian Portuguese, and Korean. Traditional Chinese (`zh-TW`, `zh-HK`, `zh-MO`, and `zh-Hant`) shows Traditional Chinese. A language that is not listed shows English, and European Portuguese (`pt-PT`) is treated as not listed. If the language cannot be read, the interface shows Simplified Chinese. Tend has no language switcher of its own.

Command names, settings, navigation, buttons, dialogs, and notices follow the same rule. Task titles, project names, and notes that you wrote are never translated.

### Search, commands, and appearance

- Search tasks from the top bar with `Cmd` / `Ctrl` + `K`, and jump to another view.
- Commands include **Open workspace**, **Quick add task**, **Jump to today**, **New note**, **Create or open daily review**, **Create or open weekly review**, **Generate recurring task instances**, and **Undo last write**, which rolls back the most recent task-line write (up to 20 steps).
- Choose a skin mode (follow Obsidian, force light, or force dark) and a color palette.

## Compatibility and Requirements

Tend requires **Obsidian 1.5.0 or newer** and is not desktop-only, so it can be installed on desktop and mobile.

Install Tend from Obsidian's Community Plugins, then enable it. Open it from the seedling icon in the left ribbon or with the **Open workspace** command.

Tasks are ordinary Markdown task lines. Tend can read and write the date, priority, recurrence, and estimate emoji used by the [Obsidian Tasks](https://publish.obsidian.md/tasks) plugin. This is syntax compatibility only; the Tasks plugin is not required, and you can turn off writing emoji for new tasks in settings.

## Where data lives

Tend has no separate database and no hidden index file.

- **Tasks** are ordinary task lines in your notes. Tend reads task lines across the vault; you can limit or exclude paths with the scan settings.
- **Projects, goals, notes, and recurrence rules** are ordinary Markdown notes under the Tend root folder (default `Tend/`). They are marked with a `tend:` field in frontmatter, and the note body is left for you.
- **Daily task notes** go to the daily task folder, which defaults to the `任务` folder under the Tend root.
- **Plugin settings** such as appearance and timer state are stored in the plugin's `data.json`. Task text is not stored there.

Deleting a project, goal, note, or recurrence rule moves it to Obsidian's trash instead of deleting it permanently. If you disable or uninstall Tend, your notes remain standard Markdown and can be opened with other tools.

## License

Tend is proprietary software. Copyright © 2026 Eason Li. All rights reserved. The public repository being visible does not make Tend open source. See [LICENSE](LICENSE) for the full license terms.

The tip option in the settings is voluntary support. It is not a purchase.
