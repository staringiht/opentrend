/**
 * 首页 · 小便签（F-13–F-22）。
 *
 * 左：问候卡（时段问候 / 实时日期 / 本月·本年完成数 / 格言）。
 * 右：24 小时便签时间轴（今日列、当前时间线、便签卡、空态、双击新建、拖拽改时间）。
 *
 * 数据边界：便签与任务全部走 `TendRepository`，订阅 onChange 刷新；
 * 时间由壳的全局时钟驱动，视图卸载时取消订阅。
 */
import { setIcon, setIconText, createDivIn, createElIn, createSpanIn } from '../ui/dom';
import { t } from '../i18n';
import type { ViewRenderer } from './types';
import { createLoadingState, peekNotes, peekTasks } from './loading';
import type { Note, Task } from '../model/types';
import { takeHomeNoteJump } from '../model/jumpIntent';
import {
  DAY_HEIGHT,
  NOTE_COLORS,
  clampNoteDuration,
  completionSummary,
  formatChineseDate,
  formatMonthDay,
  formatNoteMeta,
  greetingText,
  hourLabels,
  minutesToPercent,
  minutesToTime,
  normalizeNoteColor,
  noteLayout,
  noteTitle,
  notesForDate,
  nowLabel,
  nowLinePercent,
  pointToMinutes,
  snapMinutes,
  timeToMinutes,
  todayOf,
} from '../model/home';

const PENCIL_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4 20h4.2L19 9.2a2 2 0 0 0 0-2.8l-1.4-1.4a2 2 0 0 0-2.8 0L4 15.8V20z"/>' +
  '<path d="M13.6 6.6l3.8 3.8"/></svg>';

const TRASH_ICON =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path d="M4.6 7.2h14.8"/><path d="M9.4 7.2V5.4a1.4 1.4 0 0 1 1.4-1.4h2.4a1.4 1.4 0 0 1 1.4 1.4v1.8"/>' +
  '<path d="M6.8 7.2l.8 11.2a1.6 1.6 0 0 0 1.6 1.5h5.6a1.6 1.6 0 0 0 1.6-1.5l.8-11.2"/>' +
  '<path d="M10.4 10.6v5.6M13.6 10.6v5.6"/></svg>';

/** 渲染首页。 */
export const render: ViewRenderer = (container, ctx) => {
  const doc = container.ownerDocument;
  let pendingNoteId = takeHomeNoteJump();
  let noteLocateTimer: number | null = null;
  const state = {
    notes: [] as Note[],
    tasks: [] as Task[],
    /** 正在拖拽的便签 id，防止 onChange 重绘把拖拽节点换掉。 */
    dragging: false,
    disposed: false,
    /** 首次加载完成后滚动到当前时间。 */
    scrolled: false,
    /** 当前渲染的日期，跨天时用来触发重绘。 */
    lastDate: todayOf(ctx.clock.now()),
  };

  const root = createDivIn(doc);
  root.className = 'tend-home';
  container.appendChild(root);
  const loadingState = createLoadingState(root, doc);

  // ---- 左：问候卡 ----
  const greet = createElIn(doc, 'section');
  greet.className = 'tend-greet';
  greet.setAttribute('aria-label', t('home.aria.greeting'));

  const greetRow = createDivIn(doc);
  greetRow.className = 'tend-greet-hi';
  const greetText = createSpanIn(doc);
  greetText.className = 'tend-greet-text';
  greetRow.append(greetText);

  const greetDate = createDivIn(doc);
  greetDate.className = 'tend-greet-date';

  const duo = createDivIn(doc);
  duo.className = 'tend-greet-duo';
  const monthBox = metricBox(doc, t('home.metric.month'));
  const yearBox = metricBox(doc, t('home.metric.year'));
  duo.append(monthBox.box, yearBox.box);

  const motto = createElIn(doc, 'p');
  motto.className = 'tend-greet-motto';

  greet.append(greetRow, greetDate, duo, motto);

  // ---- 右：便签时间轴（F-18–F-22） ----
  const timeline = createElIn(doc, 'section');
  timeline.className = 'tend-tl';
  timeline.setAttribute('aria-label', t('home.aria.timeline'));

  const tlHead = createElIn(doc, 'h2');
  tlHead.className = 'tend-tl-head';
  const tlHeadDot = createElIn(doc, 'i');
  const tlHeadLabel = createSpanIn(doc);
  tlHeadLabel.textContent = t('home.timeline');
  tlHead.append(tlHeadDot, tlHeadLabel);

  const canvas = createDivIn(doc);
  canvas.className = 'tend-tl-canvas';

  const hours = createDivIn(doc);
  hours.className = 'tend-hours';

  const labels = createDivIn(doc);
  labels.className = 'tend-hrs';
  labels.setAttribute('aria-hidden', 'true');
  for (const label of hourLabels()) {
    const cell = createDivIn(doc);
    cell.className = 'tend-hr';
    cell.textContent = label;
    labels.appendChild(cell);
  }

  const grid = createDivIn(doc);
  grid.className = 'tend-grid';
  grid.setAttribute('data-tend-grid', '');
  grid.style.height = `${DAY_HEIGHT}px`;

  const dayCol = createDivIn(doc);
  dayCol.className = 'tend-daycol';
  dayCol.setAttribute('aria-hidden', 'true');

  const nowline = createDivIn(doc);
  nowline.className = 'tend-nowline';
  nowline.style.top = `${nowLinePercent(ctx.clock.now())}%`;
  const nowlineLabel = createSpanIn(doc);
  nowlineLabel.className = 'tend-nowline-label';
  nowlineLabel.textContent = nowLabel(ctx.clock.now());
  nowline.appendChild(nowlineLabel);

  const cardLayer = createDivIn(doc);
  cardLayer.className = 'tend-stickies';
  cardLayer.setAttribute('data-tend-stickies', '');

  const empty = createDivIn(doc);
  empty.className = 'tend-tl-empty';
  empty.hidden = true;
  const emptyIcon = createDivIn(doc);
  emptyIcon.className = 'tend-tl-empty-icon';
  setIcon(emptyIcon, PENCIL_ICON);
  const emptyTitle = createDivIn(doc);
  emptyTitle.className = 'tend-tl-empty-title';
  emptyTitle.textContent = t('home.empty.title');
  const emptyHint = createDivIn(doc);
  emptyHint.className = 'tend-tl-empty-hint';
  emptyHint.textContent = t('home.empty.hint');
  empty.append(emptyIcon, emptyTitle, emptyHint);

  const dayLabel = createDivIn(doc);
  dayLabel.className = 'tend-daylbl';

  grid.append(dayCol, nowline, cardLayer, empty, dayLabel);
  hours.append(labels, grid);
  canvas.appendChild(hours);
  timeline.append(tlHead, canvas);

  root.append(greet, timeline);

  // ---- 数据加载与渲染 ----

  const updateHeader = (now: Date): void => {
    greetText.textContent = greetingText(now, ctx.plugin.settings.nickname);
    greetDate.textContent = formatChineseDate(now);
    motto.textContent = `「${ctx.plugin.settings.motto}」`;
    dayLabel.textContent = formatMonthDay(now);
  };

  const renderStats = (): void => {
    const summary = completionSummary(state.tasks, ctx.clock.now());
    setMetric(monthBox, summary.month.done, summary.month.total);
    setMetric(yearBox, summary.year.done, summary.year.total);
  };

  const renderNotes = (): void => {
    if (state.dragging) return;
    const today = todayOf(ctx.clock.now());
    const notes = notesForDate(state.notes, today);
    cardLayer.textContent = '';
    for (const note of notes) cardLayer.appendChild(buildNoteCard(note));
    empty.hidden = notes.length > 0;
    timeline.classList.toggle('tend-tl-has-notes', notes.length > 0);
  };

  const paintAll = (): void => {
    if (state.disposed) return;
    updateHeader(ctx.clock.now());
    renderStats();
    renderNotes();
  };

  const refresh = async (): Promise<void> => {
    const repository = ctx.plugin.repository;
    // 极端情况（宿主替换了数据源）下不能让首页崩掉
    if (typeof repository?.listNotes !== 'function' || typeof repository.listTasks !== 'function') {
      loadingState.clear();
      return;
    }
    try {
      const [notes, tasks] = await Promise.all([
        repository.listNotes(),
        repository.listTasks(),
      ]);
      if (state.disposed) return;
      state.notes = notes;
      state.tasks = tasks;
      paintAll();
      locatePendingNote();
      if (!state.scrolled) {
        state.scrolled = true;
        // 打开首页时把视口挪到当前时间附近，省得每次手动滚
        const target = (nowLinePercent(ctx.clock.now()) / 100) * DAY_HEIGHT - canvas.clientHeight / 2;
        canvas.scrollTop = Math.max(0, target);
      }
    } catch (error) {
      ctx.toast.show(t('home.loadFailed', { error: (error as Error).message }));
    } finally {
      loadingState.clear();
    }
  };

  // ---- Dashboard 双击便签跳转：让目标便签可见 ----
  function locatePendingNote(): void {
    if (!pendingNoteId) return;
    const id = pendingNoteId;
    pendingNoteId = null;
    const card = [...root.querySelectorAll<HTMLElement>('[data-tend-note]')].find(
      (item) => item.getAttribute('data-tend-note') === id,
    );
    if (!card) return;
    card.scrollIntoView?.({ block: 'center' });
    card.classList.add('tend-note-located');
    if (noteLocateTimer !== null) window.clearTimeout(noteLocateTimer);
    noteLocateTimer = window.setTimeout(() => {
      noteLocateTimer = null;
      card.classList.remove('tend-note-located');
    }, 2000);
  }

  // ---- 便签卡 ----

  function buildNoteCard(note: Note): HTMLElement {
    const card = createElIn(doc, 'article');
    card.className = 'tend-sticky';
    card.setAttribute('data-tend-note', note.id);
    card.setAttribute('data-tend-color', normalizeNoteColor(note.color));
    card.tabIndex = 0;
    card.setAttribute('role', 'button');
    card.setAttribute('aria-label', t('home.editAria', { title: noteTitle(note.content) }));

    const layout = noteLayout(note);
    card.style.top = `${layout.top}%`;
    card.style.height = `${Math.max(layout.height, 4)}%`;

    const title = createDivIn(doc);
    title.className = 'tend-sticky-title';
    title.textContent = noteTitle(note.content);
    const meta = createElIn(doc, 'small');
    meta.className = 'tend-sticky-meta';
    meta.textContent = formatNoteMeta(note);
    card.append(title, meta);

    // 单击（不是拖拽）打开编辑
    card.addEventListener('click', (event) => {
      if (state.dragging) return;
      event.stopPropagation();
      openNoteEditor(note);
    });
    card.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        openNoteEditor(note);
      }
    });
    card.addEventListener('dblclick', (event) => event.stopPropagation());

    // 拖拽改 start（吸附 15 分钟）
    card.addEventListener('mousedown', (event) => beginDrag(event, note, card));
    card.addEventListener('dragstart', (event) => event.preventDefault());
    return card;
  }

  function beginDrag(event: MouseEvent, note: Note, card: HTMLElement): void {
    if (event.button !== 0) return;
    // 不阻止默认行为的话，文字会被选中；这里只在真正开始拖动后阻止
    const startY = event.clientY;
    const baseMinutes = snapMinutes(timeToMinutes(note.startTime));
    const gridHeight = grid.getBoundingClientRect().height || DAY_HEIGHT;
    let moved = false;
    let nextMinutes = baseMinutes;
    const doc = card.ownerDocument;

    const onMove = (move: MouseEvent): void => {
      const delta = move.clientY - startY;
      if (!moved && Math.abs(delta) < 3) return;
      moved = true;
      state.dragging = true;
      card.classList.add('tend-sticky-drag');
      const deltaMinutes = (delta / gridHeight) * 24 * 60;
      nextMinutes = snapMinutes(baseMinutes + deltaMinutes);
      card.style.top = `${minutesToPercent(nextMinutes)}%`;
      card.style.height = `${Math.max(noteLayout({ ...note, startTime: minutesToTime(nextMinutes) }).height, 4)}%`;
      const meta = card.querySelector<HTMLElement>('.tend-sticky-meta');
      if (meta) meta.textContent = `${minutesToTime(nextMinutes)} · ${t('note.minutes', { minutes: clampNoteDuration(note.durationMinutes) })}`;
      move.preventDefault();
    };

    const finish = (): void => {
      doc.removeEventListener('mousemove', onMove);
      doc.removeEventListener('mouseup', onUp);
      card.classList.remove('tend-sticky-drag');
      if (!moved) {
        // 没有位移：交给 click 打开编辑
        return;
      }
      const startTime = minutesToTime(nextMinutes);
      // 等这一轮事件走完再解除 dragging，避免 click 紧跟着打开编辑
      window.setTimeout(() => {
        state.dragging = false;
        if (startTime === note.startTime) return;
        void ctx.plugin.repository
          .updateNote(note.id, { startTime })
          .then(() => {
            ctx.toast.show(t('home.moveDone', { time: startTime }));
            void refresh();
          })
          .catch((error: Error) => {
            ctx.toast.show(t('home.moveFailed', { error: error.message }));
            void refresh();
          });
      }, 0);
    };

    const onUp = (): void => finish();

    doc.addEventListener('mousemove', onMove);
    doc.addEventListener('mouseup', onUp);
  }

  // ---- 新建：双击空白处（F-22） ----

  // 命令「新建便签」：打开与双击时间轴相同的表单，开始时间取当前时刻并吸附 15 分钟。
  const onNewNoteIntent = (): void => {
    if (state.disposed) return;
    const start = minutesToTime(snapMinutes(timeToMinutes(nowLabel(ctx.clock.now()))));
    openNoteEditor(null, start);
  };
  ctx.root.addEventListener('tend:home-new-note', onNewNoteIntent);

  grid.addEventListener('dblclick', (event) => {
    if ((event.target as HTMLElement).closest('.tend-sticky')) return;
    const rect = grid.getBoundingClientRect();
    const height = rect.height || DAY_HEIGHT;
    const minutes = snapMinutes(pointToMinutes(event.clientY, rect.top, height));
    openNoteEditor(null, minutesToTime(minutes));
  });

  // ---- 编辑 / 新建模态 ----

  function openNoteEditor(note: Note | null, startTime?: string): void {
    const isNew = note === null;
    const initialStart = startTime ?? note?.startTime ?? nowLabel(ctx.clock.now());
    const initialDuration = note ? clampNoteDuration(note.durationMinutes) : 60;
    const initialColor = normalizeNoteColor(note?.color);

    const body = createDivIn(doc);
    body.className = 'tend-note-form';

    const titleLabel = createElIn(doc, 'label');
    titleLabel.className = 'tend-field';
    const titleSpan = createSpanIn(doc);
    titleSpan.className = 'tend-field-label';
    titleSpan.textContent = t('home.note.content');
    const titleInput = createElIn(doc, 'textarea');
    titleInput.className = 'tend-input tend-textarea';
    titleInput.rows = 3;
    titleInput.value = note?.content ?? '';
    titleInput.placeholder = t('home.note.placeholder');
    titleInput.setAttribute('aria-label', t('home.note.content'));
    titleLabel.append(titleSpan, titleInput);

    const row = createDivIn(doc);
    row.className = 'tend-note-form-row';

    const durationLabel = createElIn(doc, 'label');
    durationLabel.className = 'tend-field';
    const durationSpan = createSpanIn(doc);
    durationSpan.className = 'tend-field-label';
    durationSpan.textContent = t('home.note.duration');
    const durationInput = createElIn(doc, 'input');
    durationInput.type = 'number';
    durationInput.className = 'tend-input';
    durationInput.min = '5';
    durationInput.max = '1440';
    durationInput.step = '5';
    durationInput.value = String(initialDuration);
    durationInput.setAttribute('aria-label', t('home.note.duration'));
    durationLabel.append(durationSpan, durationInput);

    const startLabel = createElIn(doc, 'label');
    startLabel.className = 'tend-field';
    const startSpan = createSpanIn(doc);
    startSpan.className = 'tend-field-label';
    startSpan.textContent = t('home.note.start');
    const startInput = createElIn(doc, 'input');
    startInput.type = 'time';
    startInput.className = 'tend-input';
    startInput.step = '900';
    startInput.value = initialStart;
    startInput.setAttribute('aria-label', t('home.note.startAria'));
    startLabel.append(startSpan, startInput);

    row.append(durationLabel, startLabel);

    const colorField = createDivIn(doc);
    colorField.className = 'tend-field';
    const colorSpan = createSpanIn(doc);
    colorSpan.className = 'tend-field-label';
    colorSpan.textContent = t('home.note.color');
    const swatches = createDivIn(doc);
    swatches.className = 'tend-swatches';
    let selectedColor = initialColor;
    const colorButtons = new Map<string, HTMLButtonElement>();
    for (const color of NOTE_COLORS) {
      const button = createElIn(doc, 'button');
      button.type = 'button';
      button.className = 'tend-swatch';
      button.setAttribute('data-tend-color', color.id);
      button.setAttribute('aria-label', color.label);
      button.setAttribute('aria-pressed', color.id === initialColor ? 'true' : 'false');
      button.addEventListener('click', () => {
        selectedColor = color.id;
        colorButtons.forEach((element, id) => {
          element.setAttribute('aria-pressed', id === color.id ? 'true' : 'false');
        });
      });
      colorButtons.set(color.id, button);
      swatches.appendChild(button);
    }
    colorField.append(colorSpan, swatches);
    body.append(titleLabel, row, colorField);

    const submit = (): boolean => {
      const content = titleInput.value.trim();
      if (!content) {
        titleInput.focus();
        titleInput.classList.add('tend-input-error');
        return false;
      }
      const duration = clampNoteDuration(Number(durationInput.value));
      const start = minutesToTime(snapMinutes(timeToMinutes(startInput.value)));
      if (isNew) {
        void ctx.plugin.repository
          .createNote({
            content,
            date: todayOf(ctx.clock.now()),
            startTime: start,
            durationMinutes: duration,
            color: selectedColor,
          })
          .then(() => {
            ctx.toast.show(t('home.note.created', { time: start }));
            void refresh();
          })
          .catch((error: Error) => ctx.toast.show(t('home.note.createFailed', { error: error.message })));
      } else {
        void ctx.plugin.repository
          .updateNote(note.id, {
            content,
            startTime: start,
            durationMinutes: duration,
            color: selectedColor,
          })
          .then(() => {
            ctx.toast.show(t('home.note.updated'));
            void refresh();
          })
          .catch((error: Error) => ctx.toast.show(t('home.note.saveFailed', { error: error.message })));
      }
      return true;
    };

    const buttons = [
      { label: t('common.cancel') },
      {
        label: isNew ? t('home.note.create') : t('common.save'),
        primary: true,
        onClick: submit,
      },
    ];

    if (!isNew) {
      const handle = ctx.openModal({
        title: t('home.note.editTitle'),
        subtitle: initialStart,
        body,
        buttons,
      });
      // 删除放按钮栏最左，与「取消 / 保存」拉开距离
      const deleteButton = createElIn(doc, 'button');
      deleteButton.type = 'button';
      deleteButton.className = 'tend-modal-btn tend-modal-btn-danger tend-modal-btn-start';
      setIconText(deleteButton, TRASH_ICON, t('common.delete'));
      deleteButton.addEventListener('click', () => {
        handle.close();
        void removeNote(note);
      });
      handle.card.querySelector('.tend-modal-foot')?.prepend(deleteButton);
      return;
    }

    ctx.openModal({ title: t('home.note.newTitle'), subtitle: initialStart, body, buttons });
  }

  async function removeNote(note: Note): Promise<void> {
    const confirmed = await ctx.confirm({
      title: t('home.note.deleteTitle'),
      message: t('home.note.deleteMessage', { title: noteTitle(note.content) }),
      confirmLabel: t('home.note.trash'),
      cancelLabel: t('common.cancel'),
      danger: true,
    });
    if (!confirmed) return;
    try {
      await ctx.plugin.repository.deleteNote(note.id);
      ctx.toast.show(t('home.note.trashed'));
      await refresh();
    } catch (error) {
      ctx.toast.show(t('home.note.deleteFailed', { error: (error as Error).message }));
    }
  }

  // ---- 订阅 ----

  const unsubscribeRepository =
    typeof ctx.plugin.repository?.onChange === 'function'
      ? ctx.plugin.repository.onChange(() => {
          void refresh();
        })
      : () => {};

  const unsubscribeClock = ctx.clock.subscribe((now) => {
    if (state.disposed) return;
    updateHeader(now);
    nowline.style.top = `${nowLinePercent(now)}%`;
    nowlineLabel.textContent = nowLabel(now);
    // 跨天时重算「今日」列与完成数
    const today = todayOf(now);
    if (today !== state.lastDate) {
      state.lastDate = today;
      renderStats();
      renderNotes();
    }
  });

  const unsubscribeSettings = ctx.plugin.subscribe(() => {
    if (state.disposed) return;
    updateHeader(ctx.clock.now());
  });

  ctx.onDispose(() => {
    state.disposed = true;
    if (noteLocateTimer !== null) {
      window.clearTimeout(noteLocateTimer);
      noteLocateTimer = null;
    }
    unsubscribeRepository();
    unsubscribeClock();
    unsubscribeSettings();
    ctx.root.removeEventListener('tend:home-new-note', onNewNoteIntent);
    root.remove();
  });

  const tasksSnapshot = peekTasks(ctx.plugin.repository);
  const notesSnapshot = peekNotes(ctx.plugin.repository);
  if (tasksSnapshot !== null) state.tasks = tasksSnapshot;
  if (notesSnapshot !== null) state.notes = notesSnapshot;
  if (tasksSnapshot !== null || notesSnapshot !== null) {
    paintAll();
  } else {
    updateHeader(ctx.clock.now());
    loadingState.show();
  }
  void refresh();
};

interface MetricBox {
  box: HTMLElement;
  done: HTMLElement;
  total: HTMLElement;
}

function metricBox(doc: Document, label: string): MetricBox {
  const box = createDivIn(doc);
  box.className = 'tend-metric';
  const caption = createElIn(doc, 'small');
  caption.className = 'tend-metric-label';
  caption.textContent = label;
  const value = createElIn(doc, 'p');
  value.className = 'tend-metric-value';
  const done = createElIn(doc, 'b');
  done.textContent = '0';
  const slash = createSpanIn(doc);
  slash.textContent = ' / ';
  const total = createSpanIn(doc);
  total.textContent = '0';
  value.append(done, slash, total);
  box.append(caption, value);
  return { box, done, total };
}

function setMetric(box: MetricBox, done: number, total: number): void {
  box.done.textContent = String(done);
  box.total.textContent = String(total);
}
