/**
 * 壳层专注计时器（0.8）：顶栏实时计时胶囊 + 暂停 / 继续 / 结束。
 *
 * - 计时完全走壳层全局时钟，不额外创建 setInterval；
 * - 结束时把秒数累加到 `addTimerSeconds` 并恢复 `timerStatus = idle`；
 * - destroy 时取消时钟订阅、移除节点并静默清理状态。
 */
import type { TendClock } from './clock';
import type { TendPluginHost } from '../host';
import { createDivIn, createElIn, createSpanIn, setIcon } from './dom';
import { t } from '../i18n';

export type FocusTimerStatus = 'idle' | 'running' | 'paused';

export interface FocusTimerTask {
  id: string;
  title: string;
}

export interface FocusTimerOptions {
  doc: Document;
  clock: TendClock;
  host?: Pick<TendPluginHost, 'setTimerStatus' | 'addTimerSeconds'>;
  toast?(message: string): void;
}

export interface FocusTimerController {
  readonly element: HTMLElement;
  start(task: FocusTimerTask): void;
  stop(silent?: boolean): number;
  togglePause(): void;
  toggle(task: FocusTimerTask): void;
  isActive(taskId?: string): boolean;
  isRunning(taskId?: string): boolean;
  getStatus(): FocusTimerStatus;
  getCurrentTaskId(): string | null;
  getCurrentTitle(): string;
  getElapsedSeconds(): number;
  subscribe(listener: () => void): () => void;
  destroy(): void;
}

const PLAY_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 5.5l10 6.5-10 6.5z"/></svg>';

const PAUSE_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><path d="M8.5 6v12M15.5 6v12"/></svg>';

const STOP_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" ' +
  'stroke-linecap="round" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="2"/></svg>';

export function formatFocusClock(totalSeconds: number): string {
  const seconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const rest = seconds % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
  return `${String(minutes).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
}

interface TimerState {
  task: FocusTimerTask;
  status: 'running' | 'paused';
  baseMs: number;
  startedAt: number;
}

export function createFocusTimer(options: FocusTimerOptions): FocusTimerController {
  const { doc, clock } = options;
  let state: TimerState | null = null;
  let destroyed = false;
  let unsubscribeClock: (() => void) | null = null;
  const listeners = new Set<() => void>();

  const element = createDivIn(doc);
  element.className = 'tend-focus-timer timer-capsule';
  element.setAttribute('data-tend-focus-timer', '');
  element.setAttribute('role', 'status');
  element.setAttribute('aria-live', 'off');
  element.hidden = true;

  const icon = createSpanIn(doc);
  icon.className = 'tend-focus-timer-icon';
  icon.textContent = '⏱';
  const name = createSpanIn(doc);
  name.className = 'tend-focus-timer-name';
  name.setAttribute('data-tend-timer-name', '');
  const clockEl = createSpanIn(doc);
  clockEl.className = 'tend-focus-timer-clock';
  clockEl.setAttribute('data-tend-timer-clock', '');
  const pauseButton = createElIn(doc, 'button');
  pauseButton.type = 'button';
  pauseButton.className = 'tend-focus-timer-btn';
  pauseButton.setAttribute('data-tend-timer-pause', '');
  pauseButton.setAttribute('aria-label', t('focusTimer.pause'));
  pauseButton.setAttribute('title', t('focusTimer.pause'));
  setIcon(pauseButton, PAUSE_ICON);
  const stopButton = createElIn(doc, 'button');
  stopButton.type = 'button';
  stopButton.className = 'tend-focus-timer-btn';
  stopButton.setAttribute('data-tend-timer-stop', '');
  stopButton.setAttribute('aria-label', t('focusTimer.stop'));
  stopButton.setAttribute('title', t('focusTimer.stop'));
  setIcon(stopButton, STOP_ICON);
  element.append(icon, name, clockEl, pauseButton, stopButton);

  const nowMs = (): number => clock.now().getTime();

  function elapsedMs(): number {
    if (!state) return 0;
    return Math.max(0, state.baseMs + (state.status === 'running' ? nowMs() - state.startedAt : 0));
  }

  function emit(): void {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch (error) {
        console.error(error);
      }
    }
  }

  let lastRenderedStatus: string | null = null;
  let lastRenderedTaskId: string | null = null;
  let lastRenderedTitle: string | null = null;

  function ensureClockSubscription(): void {
    if (unsubscribeClock) return;
    unsubscribeClock = clock.subscribe(() => {
      if (destroyed || !state) return;
      if (state.status === 'running') {
        clockEl.textContent = formatFocusClock(elapsedMs() / 1000);
      }
    });
  }

  function stopClockSubscription(): void {
    unsubscribeClock?.();
    unsubscribeClock = null;
  }

  function render(): void {
    if (destroyed) return;
    if (!state) {
      element.hidden = true;
      element.classList.remove('is-paused', 'is-running');
      element.removeAttribute('title');
      element.removeAttribute('aria-label');
      name.removeAttribute('title');
      lastRenderedStatus = null;
      lastRenderedTaskId = null;
      lastRenderedTitle = null;
      return;
    }
    element.hidden = false;
    clockEl.textContent = formatFocusClock(elapsedMs() / 1000);
    const title = state.task.title || t('todo.untitled');
    if (lastRenderedTitle !== title) {
      lastRenderedTitle = title;
      name.textContent = title;
      name.setAttribute('title', title);
      element.setAttribute('title', title);
      element.setAttribute('aria-label', title);
    }
    if (lastRenderedStatus !== state.status) {
      lastRenderedStatus = state.status;
      const paused = state.status === 'paused';
      element.classList.toggle('is-paused', paused);
      element.classList.toggle('is-running', !paused);
      pauseButton.setAttribute('aria-label', t(paused ? 'focusTimer.resume' : 'focusTimer.pause'));
      pauseButton.setAttribute('title', t(paused ? 'focusTimer.resume' : 'focusTimer.pause'));
      setIcon(pauseButton, paused ? PLAY_ICON : PAUSE_ICON);
      element.setAttribute('data-tend-timer-status', state.status);
    }
    if (lastRenderedTaskId !== state.task.id) {
      lastRenderedTaskId = state.task.id;
      element.setAttribute('data-tend-timer-task', state.task.id);
    }
  }

  function callHost(action: () => void | Promise<void> | undefined): void {
    try {
      void Promise.resolve(action()).catch(() => undefined);
    } catch {
      // 宿主可选方法失败不影响计时器界面。
    }
  }

  function accumulateCurrent(): number {
    if (!state) return 0;
    const seconds = Math.floor(elapsedMs() / 1000);
    if (state.status === 'running') {
      state.baseMs += nowMs() - state.startedAt;
      state.startedAt = nowMs();
    }
    return seconds;
  }

  const controller: FocusTimerController = {
    element,
    start(task: FocusTimerTask): void {
      if (destroyed) return;
      if (state && state.task.id === task.id) {
        if (state.status === 'paused') controller.togglePause();
        return;
      }
      if (state) controller.stop(true);
      state = {
        task: { id: task.id, title: task.title },
        status: 'running',
        baseMs: 0,
        startedAt: nowMs(),
      };
      ensureClockSubscription();
      callHost(() => options.host?.setTimerStatus?.('running'));
      options.toast?.(t('focusTimer.started', { title: task.title || t('todo.untitled') }));
      render();
      emit();
    },
    stop(silent = false): number {
      if (!state) return 0;
      const seconds = Math.floor(elapsedMs() / 1000);
      const task = state.task;
      state = null;
      stopClockSubscription();
      callHost(() => {
        if (seconds > 0) return options.host?.addTimerSeconds?.(seconds);
        return undefined;
      });
      callHost(() => options.host?.setTimerStatus?.('idle'));
      render();
      if (!silent) {
        options.toast?.(
          seconds > 0
            ? t('focusTimer.ended', { title: task.title || t('todo.untitled'), time: formatFocusClock(seconds) })
            : t('focusTimer.endedEmpty', { title: task.title || t('todo.untitled') }),
        );
      }
      emit();
      return seconds;
    },
    togglePause(): void {
      if (!state || destroyed) return;
      if (state.status === 'running') {
        state.baseMs = accumulateCurrent();
        state.status = 'paused';
        stopClockSubscription();
        callHost(() => options.host?.setTimerStatus?.('paused'));
        options.toast?.(t('focusTimer.paused'));
      } else {
        state.startedAt = nowMs();
        state.status = 'running';
        ensureClockSubscription();
        callHost(() => options.host?.setTimerStatus?.('running'));
        options.toast?.(t('focusTimer.resumed'));
      }
      render();
      emit();
    },
    toggle(task: FocusTimerTask): void {
      if (state && state.task.id === task.id) {
        controller.stop(false);
      } else {
        controller.start(task);
      }
    },
    isActive(taskId?: string): boolean {
      if (!state) return false;
      return taskId === undefined ? true : state.task.id === taskId;
    },
    isRunning(taskId?: string): boolean {
      if (!state || state.status !== 'running') return false;
      return taskId === undefined ? true : state.task.id === taskId;
    },
    getStatus(): FocusTimerStatus {
      return state ? state.status : 'idle';
    },
    getCurrentTaskId(): string | null {
      return state?.task.id ?? null;
    },
    getCurrentTitle(): string {
      return state?.task.title ?? '';
    },
    getElapsedSeconds(): number {
      return Math.floor(elapsedMs() / 1000);
    },
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    destroy(): void {
      if (destroyed) return;
      destroyed = true;
      state = null;
      listeners.clear();
      stopClockSubscription();
      element.remove();
    },
  };

  pauseButton.addEventListener('click', (event) => {
    event.stopPropagation();
    controller.togglePause();
  });
  stopButton.addEventListener('click', (event) => {
    event.stopPropagation();
    controller.stop(false);
  });

  render();
  return controller;
}
