/**
 * 任务行 Hover 快捷操作（0.8）：改期 / 改象限 / 改项目 / 启动计时。
 *
 * 所有写回都走 `TendRepository.updateTask`；浮层菜单挂在行内，
 * 视图壳清理时调用 controller.destroy() 移除浮层、文档监听与计时器订阅。
 */
import type { Project, Task } from '../model/types';
import type { TendRepository, TaskUpdatePatch } from '../model/repository';
import { QUADRANTS } from '../model/types';
import { addDays, isDateString, todayLocal } from '../storage/date';
import { addWeeks, startOfIsoWeek } from '../model/week';
import { applyCssStyles, createDivIn, createElIn, createSpanIn, setIcon } from './dom';
import type { FocusTimerController } from './focusTimer';
import { t } from '../i18n';

const CALENDAR_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<rect x="3.5" y="5" width="17" height="15" rx="2.4"/><path d="M3.5 9.5h17M8 3.5v3M16 3.5v3"/></svg>';

const FLAG_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M6 21V4M6 4h11l-2 4 2 4H6"/></svg>';

const FOLDER_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.2h7a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>';

const PLAY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M8 5.5l10 6.5-10 6.5z"/></svg>';

const STOP_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>';

export type QuickActionKind = 'date' | 'quadrant' | 'project' | 'timer';

export interface TaskQuickActionsOptions {
  doc: Document;
  repository: TendRepository;
  projects?: readonly Project[] | (() => readonly Project[]);
  today?: string | (() => string);
  focusTimer?: FocusTimerController;
  toast?(message: string): void;
  /** 写回成功后通知视图刷新（仓库 onChange 之外的显式兜底）。 */
  onChanged?(): void;
}

export interface TaskQuickActionsController {
  attach(row: HTMLElement, task: Task): void;
  closeMenu(): void;
  /** 清空全部行绑定并关闭已打开的子菜单（重建整份任务列表前调用）。 */
  reset(): void;
  /** 只移除位于 container 内部的旧行绑定（局部重建时保留其它列表）。 */
  pruneWithin(container: Node): void;
  destroy(): void;
}

interface TimerBinding {
  button: HTMLButtonElement;
  row: HTMLElement;
  lastActive: boolean;
  lastRunning: boolean;
  /**
   * 行是否曾经挂到文档上。视图都是先 attach 再把行 append 进列表，
   * 所以「尚未连接」不等于「已脱离」；只有连接过又断开的行才算旧行。
   */
  seenConnected: boolean;
}

export function createTaskQuickActionsController(
  options: TaskQuickActionsOptions,
): TaskQuickActionsController {
  const { doc } = options;
  let menu: HTMLElement | null = null;
  let menuAnchor: HTMLElement | null = null;
  let activeRow: HTMLElement | null = null;
  let activeTask: Task | null = null;
  const timerBindings = new Map<string, TimerBinding[]>();
  let destroyed = false;

  const currentProjects = (): readonly Project[] => {
    if (typeof options.projects === 'function') return options.projects();
    return options.projects ?? [];
  };
  const currentToday = (): string => {
    if (typeof options.today === 'function') {
      const value = options.today();
      if (isDateString(value)) return value;
    } else if (isDateString(options.today)) {
      return options.today;
    }
    return todayLocal();
  };

  function closeMenu(): void {
    if (menu) {
      menu.classList.remove('tend-action-menu-up');
      applyCssStyles(menu, { 'max-height': '', 'overflow-y': '' });
      menu.remove();
    }
    menu = null;
    menuAnchor = null;
    activeRow?.classList.remove('tend-task-actions-open');
    activeRow = null;
    activeTask = null;
  }

  /** 菜单可能被视口底边或 overflow 裁切祖先（如 .tend-view）裁切，计算可用上下边界。 */
  function menuBounds(row: HTMLElement): { top: number; bottom: number } {
    const win = doc.defaultView;
    let top = 0;
    let bottom = win?.innerHeight || 768;
    let node: HTMLElement | null = row.parentElement;
    while (node) {
      const view = node.ownerDocument?.defaultView ?? win;
      const style = view?.getComputedStyle?.(node);
      const overflow = `${style?.overflowY ?? ''} ${style?.overflow ?? ''}`;
      if (/(auto|scroll|hidden|clip)/.test(overflow)) {
        const rect = node.getBoundingClientRect();
        if (rect.height > 0) {
          top = Math.max(top, rect.top);
          bottom = Math.min(bottom, rect.bottom);
        }
      }
      node = node.parentElement;
    }
    return { top, bottom };
  }

  function positionMenu(menuEl: HTMLElement, row: HTMLElement): void {
    const bounds = menuBounds(row);
    const rowRect = row.getBoundingClientRect();
    const menuRect = menuEl.getBoundingClientRect();
    const menuHeight = menuRect.height || menuEl.offsetHeight || 0;
    const gap = 6;
    const spaceBelow = Math.max(0, bounds.bottom - rowRect.bottom);
    const spaceAbove = Math.max(0, rowRect.top - bounds.top);
    const fitsBelow = menuHeight === 0 || spaceBelow >= menuHeight + gap;
    const flipUp = menuHeight > 0 && !fitsBelow && spaceAbove > spaceBelow;
    menuEl.classList.toggle('tend-action-menu-up', flipUp);
    if (menuHeight > 0) {
      const available = (flipUp ? spaceAbove : spaceBelow) - gap;
      if (available < menuHeight) {
        applyCssStyles(menuEl, {
          'max-height': `${Math.max(48, Math.floor(available))}px`,
          'overflow-y': 'auto',
        });
      }
    }
  }

  function updateTimerBindings(): void {
    for (const [taskId, bindings] of timerBindings) {
      const active = options.focusTimer?.isActive(taskId) ?? false;
      const running = options.focusTimer?.isRunning(taskId) ?? false;
      const kept: TimerBinding[] = [];
      for (const binding of bindings) {
        if (binding.row.isConnected) binding.seenConnected = true;
        else if (binding.seenConnected) continue;
        kept.push(binding);
        binding.button.classList.toggle('tend-on', active);
        binding.button.classList.toggle('is-running', running);
        binding.button.setAttribute('aria-pressed', active ? 'true' : 'false');
        const label = active ? t('taskActions.timerStop') : t('taskActions.timerStart');
        binding.button.setAttribute('aria-label', label);
        binding.button.setAttribute('title', active ? t('taskActions.timerStop') : t('taskActions.timerStart'));
        if (binding.lastActive !== active) {
          setIcon(binding.button, active ? STOP_ICON : PLAY_ICON);
          binding.lastActive = active;
        }
        binding.lastRunning = running;
      }
      if (kept.length === 0) timerBindings.delete(taskId);
      else if (kept.length !== bindings.length) timerBindings.set(taskId, kept);
    }
  }

  function reset(): void {
    closeMenu();
    timerBindings.clear();
  }

  function pruneWithin(container: Node): void {
    for (const [taskId, bindings] of timerBindings) {
      const kept = bindings.filter((binding) => !container.contains(binding.row));
      if (kept.length === 0) timerBindings.delete(taskId);
      else if (kept.length !== bindings.length) timerBindings.set(taskId, kept);
    }
  }

  const unsubscribeTimer = options.focusTimer?.subscribe(() => updateTimerBindings());

  const onDocumentClick = (event: MouseEvent): void => {
    if (!menu) return;
    const target = event.target as Node | null;
    if (target && (menu.contains(target) || menuAnchor?.contains(target))) return;
    if (target && typeof (target as Element).closest === 'function') {
      const action = (target as Element).closest('[data-tend-action]');
      if (action && activeRow?.contains(action)) return;
    }
    closeMenu();
  };
  const onKeydown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && menu) {
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    }
  };
  doc.addEventListener('click', onDocumentClick);
  doc.addEventListener('keydown', onKeydown);

  async function applyPatch(
    task: Task,
    patch: TaskUpdatePatch,
    message: string,
    onSuccess?: () => void,
  ): Promise<void> {
    try {
      await options.repository.updateTask(task.id, patch, task.raw);
      options.toast?.(message);
      onSuccess?.();
      updateTimerBindings();
      options.onChanged?.();
    } catch (error) {
      options.toast?.(
        t('taskActions.failed', { error: error instanceof Error ? error.message : String(error) }),
      );
      options.onChanged?.();
    }
  }

  function openMenu(row: HTMLElement, anchor: HTMLElement, task: Task, kind: QuickActionKind): void {
    if (kind === 'timer') return;
    if (menu && menuAnchor === anchor && activeTask?.id === task.id) {
      closeMenu();
      return;
    }
    closeMenu();
    activeRow = row;
    activeTask = task;
    menuAnchor = anchor;
    row.classList.add('tend-task-actions-open');
    const menuEl = createDivIn(doc);
    menuEl.className = 'tend-action-menu';
    menuEl.setAttribute('role', 'menu');
    menuEl.setAttribute('data-tend-action-menu', kind);
    const title = createDivIn(doc);
    title.className = 'tend-action-menu-title';
    title.textContent = t(
      kind === 'date'
        ? 'taskActions.menu.date'
        : kind === 'quadrant'
          ? 'taskActions.menu.quadrant'
          : 'taskActions.menu.project',
    );
    menuEl.appendChild(title);

    const addOption = (label: string, current: boolean, attrs: Record<string, string>, run: () => void): void => {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-action-menu-item';
      button.setAttribute('role', 'menuitem');
      if (current) button.classList.add('tend-on');
      for (const [key, value] of Object.entries(attrs)) button.setAttribute(key, value);
      button.textContent = label;
      if (current) {
        const mark = createSpanIn(doc);
        mark.className = 'tend-action-menu-current';
        mark.textContent = t('taskActions.current');
        button.appendChild(mark);
      }
      button.addEventListener('click', (event) => {
        event.preventDefault();
        event.stopPropagation();
        run();
      });
      button.addEventListener('mousedown', (event) => event.stopPropagation());
      menuEl.appendChild(button);
    };

    if (kind === 'date') {
      const today = currentToday();
      const nextMonday = addDays(addWeeks(startOfIsoWeek(today), 1), 0);
      const choices: Array<{ key: string; label: string; date: string | null }> = [
        { key: 'today', label: t('common.today'), date: today },
        { key: 'tomorrow', label: t('common.tomorrow'), date: addDays(today, 1) },
        { key: 'nextMonday', label: t('newTask.date.nextMonday'), date: nextMonday },
        { key: 'clear', label: t('taskActions.date.clear'), date: null },
      ];
      for (const choice of choices) {
        const current = choice.date ? task.scheduledDate === choice.date : !task.scheduledDate;
        addOption(
          choice.label,
          current,
          {
            'data-tend-date-option': choice.key,
            ...(choice.date ? { 'data-tend-date-value': choice.date } : {}),
          },
          () => {
            closeMenu();
            if (choice.date) {
              void applyPatch(
                task,
                { scheduledDate: choice.date },
                t('taskActions.date.updated', { date: choice.date }),
              );
            } else {
              void applyPatch(
                task,
                { scheduledDate: null },
                t('taskActions.date.cleared'),
              );
            }
          },
        );
      }
    } else if (kind === 'quadrant') {
      for (const quadrant of QUADRANTS) {
        addOption(
          `${quadrant} · ${t(`todo.quadrant.${quadrant.toLowerCase() as 'q1' | 'q2' | 'q3' | 'q4'}.title`)}`,
          task.quadrant === quadrant,
          { 'data-tend-quadrant-option': quadrant },
          () => {
            closeMenu();
            const patch: TaskUpdatePatch = { quadrant };
            void applyPatch(
              task,
              patch,
              t('taskActions.quadrant.updated', { quadrant }),
            );
          },
        );
      }
    } else {
      const projects = currentProjects();
      addOption(
        t('taskActions.project.none'),
        !task.projectId,
        { 'data-tend-project-option': '' },
        () => {
          closeMenu();
          void applyPatch(task, { projectId: null }, t('taskActions.project.updated', { name: t('taskActions.project.none') }));
        },
      );
      for (const project of projects) {
        addOption(
          project.name,
          task.projectId === project.slug || task.projectId === project.name,
          { 'data-tend-project-option': project.slug },
          () => {
            closeMenu();
            void applyPatch(
              task,
              { projectId: project.slug },
              t('taskActions.project.updated', { name: project.name }),
            );
          },
        );
      }
    }
    row.appendChild(menuEl);
    menu = menuEl;
    positionMenu(menuEl, row);
  }

  const actionOwners = new WeakMap<HTMLElement, { row: HTMLElement; task: Task }>();
  let delegatedInstalled = false;

  const onDelegatedClick = (event: MouseEvent): void => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const actionsEl = target.closest<HTMLElement>('[data-tend-row-actions]');
    if (!actionsEl) return;
    const owner = actionOwners.get(actionsEl);
    if (!owner) return;
    event.stopPropagation();
    const button = target.closest<HTMLButtonElement>('[data-tend-action]');
    if (!button) return;
    const action = button.getAttribute('data-tend-action') as QuickActionKind | null;
    if (!action) return;
    event.preventDefault();
    if (action === 'timer') {
      if (!options.focusTimer) {
        options.toast?.(t('taskActions.timerUnavailable'));
        return;
      }
      options.focusTimer.toggle({ id: owner.task.id, title: owner.task.title });
      updateTimerBindings();
      return;
    }
    openMenu(owner.row, button, owner.task, action);
  };

  const onDelegatedStop = (event: Event): void => {
    const target = event.target as HTMLElement | null;
    if (!target || typeof target.closest !== 'function') return;
    const actionsEl = target.closest<HTMLElement>('[data-tend-row-actions]');
    if (actionsEl && actionOwners.has(actionsEl)) event.stopPropagation();
  };

  function ensureDelegated(): void {
    if (delegatedInstalled) return;
    delegatedInstalled = true;
    doc.addEventListener('click', onDelegatedClick);
    doc.addEventListener('mousedown', onDelegatedStop);
    doc.addEventListener('pointerdown', onDelegatedStop);
  }

  function attach(row: HTMLElement, task: Task): void {
    if (destroyed) return;
    ensureDelegated();
    row.classList.add('tend-task-actions-host');
    const actions = createDivIn(doc);
    actions.className = 'tend-row-actions';
    actions.setAttribute('data-tend-row-actions', '');
    actionOwners.set(actions, { row, task });

    const makeButton = (
      action: QuickActionKind,
      icon: string,
      label: string,
    ): HTMLButtonElement => {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-action-btn';
      button.setAttribute('data-tend-action', action);
      button.setAttribute('aria-label', label);
      button.setAttribute('title', label);
      setIcon(button, icon);
      return button;
    };

    const dateButton = makeButton('date', CALENDAR_ICON, t('taskActions.reschedule'));
    const quadrantButton = makeButton('quadrant', FLAG_ICON, t('taskActions.quadrant'));
    const projectButton = makeButton('project', FOLDER_ICON, t('taskActions.project'));
    const timerActive = options.focusTimer?.isActive(task.id) ?? false;
    const timerRunning = options.focusTimer?.isRunning(task.id) ?? false;
    const timerButton = makeButton(
      'timer',
      timerActive ? STOP_ICON : PLAY_ICON,
      timerActive ? t('taskActions.timerStop') : t('taskActions.timerStart'),
    );
    timerButton.classList.toggle('tend-on', timerActive);
    timerButton.classList.toggle('is-running', timerRunning);
    timerButton.setAttribute('aria-pressed', timerActive ? 'true' : 'false');
    actions.append(dateButton, quadrantButton, projectButton, timerButton);
    row.appendChild(actions);

    const bindings = timerBindings.get(task.id) ?? [];
    bindings.push({
      button: timerButton,
      row,
      lastActive: timerActive,
      lastRunning: timerRunning,
      seenConnected: row.isConnected,
    });
    timerBindings.set(task.id, bindings);
  }

  return {
    attach,
    closeMenu,
    reset,
    pruneWithin,
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      closeMenu();
      doc.removeEventListener('click', onDocumentClick);
      doc.removeEventListener('keydown', onKeydown);
      if (delegatedInstalled) {
        doc.removeEventListener('click', onDelegatedClick);
        doc.removeEventListener('mousedown', onDelegatedStop);
        doc.removeEventListener('pointerdown', onDelegatedStop);
        delegatedInstalled = false;
      }
      unsubscribeTimer?.();
      timerBindings.clear();
      coordinatorCleanup();
    },
  };

  function coordinatorCleanup(): void {
    // 占位：视图销毁时行节点本身随 root.remove() 清理；这里防止未来新增资源遗漏。
  }
}

/** 单行挂载便捷入口：返回清理函数（适合一次性测试或独立组件）。 */
export function attachTaskQuickActions(
  row: HTMLElement,
  task: Task,
  options: TaskQuickActionsOptions,
): () => void {
  const controller = createTaskQuickActionsController(options);
  controller.attach(row, task);
  return () => controller.destroy();
}
