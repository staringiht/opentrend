/**
 * 0.6.13 新增 10 种语言 + 繁体中文的自然语言日期。
 *
 * 固定「今天」= 2026-03-04（周三）：本周一 = 03-02，下周一 = 03-09，
 * 3 天后 = 03-07。每种语言都覆盖今天 / 明天 / 后天 / 昨天 / 本周某一天 /
 * 下周某一天 / N 天后 / 截止说法，并验证快速添加的独立片段与失败不猜。
 */
import { describe, expect, it } from 'vitest';
import {
  extractQuickDates,
  parseNaturalDateInput,
  parseNaturalDatePhrase,
} from '../src/model/naturalDate';
import { INTL_AMBIGUOUS_PHRASES } from '../src/model/naturalDateIntl';
import { parseQuickTask } from '../src/model/todo';
import type { Project } from '../src/model/types';

const TODAY = '2026-03-04'; // 周三

interface LanguageSpec {
  name: string;
  code: string;
  today: string;
  tomorrow: string;
  afterTomorrow: string;
  yesterday: string;
  thisWeek: string;
  nextWeek: string;
  inDays: string;
  due: string;
  /** 快速添加：标题 + 日期片段。 */
  quickInput: string;
  quickTitle: string;
  quickDate: string;
}

const LANGUAGES: LanguageSpec[] = [
  {
    name: 'Turkish',
    code: 'tr',
    today: 'bugün',
    tomorrow: 'yarın',
    afterTomorrow: 'öbür gün',
    yesterday: 'dün',
    thisWeek: 'bu Pazartesi',
    nextWeek: 'gelecek Pazartesi',
    inDays: '3 gün sonra',
    due: 'son tarih yarın',
    quickInput: 'Rapor yarın',
    quickTitle: 'Rapor',
    quickDate: '2026-03-05',
  },
  {
    name: 'German',
    code: 'de',
    today: 'heute',
    tomorrow: 'morgen',
    afterTomorrow: 'übermorgen',
    yesterday: 'gestern',
    thisWeek: 'diesen Montag',
    nextWeek: 'nächsten Montag',
    inDays: 'in 3 Tagen',
    due: 'Frist morgen',
    quickInput: 'Bericht morgen',
    quickTitle: 'Bericht',
    quickDate: '2026-03-05',
  },
  {
    name: 'French',
    code: 'fr',
    today: "aujourd'hui",
    tomorrow: 'demain',
    afterTomorrow: 'après-demain',
    yesterday: 'hier',
    thisWeek: 'ce lundi',
    nextWeek: 'lundi prochain',
    inDays: 'dans 3 jours',
    due: 'échéance demain',
    quickInput: 'Rapport demain',
    quickTitle: 'Rapport',
    quickDate: '2026-03-05',
  },
  {
    name: 'Spanish',
    code: 'es',
    today: 'hoy',
    tomorrow: 'mañana',
    afterTomorrow: 'pasado mañana',
    yesterday: 'ayer',
    thisWeek: 'este lunes',
    nextWeek: 'próximo lunes',
    inDays: 'en 3 días',
    due: 'fecha límite mañana',
    quickInput: 'Informe mañana',
    quickTitle: 'Informe',
    quickDate: '2026-03-05',
  },
  {
    name: 'Traditional Chinese',
    code: 'zh-TW',
    today: '今天',
    tomorrow: '明天',
    afterTomorrow: '後天',
    yesterday: '昨天',
    thisWeek: '本週一',
    nextWeek: '下週一',
    inDays: '3天後',
    due: '截止明天',
    quickInput: '簡報 後天',
    quickTitle: '簡報',
    quickDate: '2026-03-06',
  },
  {
    name: 'Japanese',
    code: 'ja',
    today: '今日',
    tomorrow: '明日',
    afterTomorrow: '明後日',
    yesterday: '昨日',
    thisWeek: '今週月曜日',
    nextWeek: '来週月曜日',
    inDays: '3日後',
    due: '締切 明日',
    quickInput: '資料 明日',
    quickTitle: '資料',
    quickDate: '2026-03-05',
  },
  {
    name: 'Russian',
    code: 'ru',
    today: 'сегодня',
    tomorrow: 'завтра',
    afterTomorrow: 'послезавтра',
    yesterday: 'вчера',
    thisWeek: 'этот понедельник',
    nextWeek: 'следующий понедельник',
    inDays: 'через 3 дня',
    due: 'срок завтра',
    quickInput: 'Отчёт завтра',
    quickTitle: 'Отчёт',
    quickDate: '2026-03-05',
  },
  {
    name: 'Italian',
    code: 'it',
    today: 'oggi',
    tomorrow: 'domani',
    afterTomorrow: 'dopodomani',
    yesterday: 'ieri',
    thisWeek: 'questo lunedì',
    nextWeek: 'lunedì prossimo',
    inDays: 'tra 3 giorni',
    due: 'scadenza domani',
    quickInput: 'Rapporto domani',
    quickTitle: 'Rapporto',
    quickDate: '2026-03-05',
  },
  {
    name: 'Brazilian Portuguese',
    code: 'pt-BR',
    today: 'hoje',
    tomorrow: 'amanhã',
    afterTomorrow: 'depois de amanhã',
    yesterday: 'ontem',
    thisWeek: 'esta segunda-feira',
    nextWeek: 'próxima segunda-feira',
    inDays: 'em 3 dias',
    due: 'prazo amanhã',
    quickInput: 'Relatório amanhã',
    quickTitle: 'Relatório',
    quickDate: '2026-03-05',
  },
  {
    name: 'Korean',
    code: 'ko',
    today: '오늘',
    tomorrow: '내일',
    afterTomorrow: '모레',
    yesterday: '어제',
    thisWeek: '이번 주 월요일',
    nextWeek: '다음 주 월요일',
    inDays: '3일 후',
    due: '마감 내일',
    quickInput: '보고서 내일',
    quickTitle: '보고서',
    quickDate: '2026-03-05',
  },
];

function project(name: string): Project {
  return {
    id: `Tend/项目/${name}.md`,
    filePath: `Tend/项目/${name}.md`,
    name,
    slug: name,
    status: 'active',
  };
}

const PROJECTS = [project('晨间工作台')];

describe.each(LANGUAGES)('$name（$code）自然语言日期', (spec) => {
  it.each([
    ['今天', spec.today, '2026-03-04'],
    ['明天', spec.tomorrow, '2026-03-05'],
    ['后天', spec.afterTomorrow, '2026-03-06'],
    ['昨天', spec.yesterday, '2026-03-03'],
    ['本周一', spec.thisWeek, '2026-03-02'],
    ['下周一', spec.nextWeek, '2026-03-09'],
    ['N 天后', spec.inDays, '2026-03-07'],
  ])('%s「%s」→ %s', (_label, phrase, expected) => {
    expect(parseNaturalDatePhrase(phrase, TODAY)).toEqual({ ok: true, date: expected });
  });

  it('截止说法写 due 标记，普通说法不写', () => {
    expect(parseNaturalDateInput(spec.due, TODAY)).toEqual({
      ok: true,
      date: '2026-03-05',
      dueMarker: true,
    });
    expect(parseNaturalDateInput(spec.tomorrow, TODAY)).toEqual({
      ok: true,
      date: '2026-03-05',
      dueMarker: false,
    });
  });

  it('快速添加识别独立片段，标题不残留日期词', () => {
    expect(extractQuickDates(spec.quickInput, TODAY)).toEqual({
      ok: true,
      text: spec.quickTitle,
      scheduledDate: spec.quickDate,
      dueDate: undefined,
    });
    const result = parseQuickTask(spec.quickInput, { projects: PROJECTS, today: TODAY });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.task.title).toBe(spec.quickTitle);
    expect(result.task.scheduledDate).toBe(spec.quickDate);
    expect(result.task.dueDate).toBeUndefined();
  });
});

describe('新增语言：不猜日期 / 范围 / 跨语言歧义', () => {
  it('只写周几或只写周的说法失败，其余文字不动', () => {
    for (const input of [
      'Bericht Montag',
      'Rapport lundi',
      'Informe lunes',
      'Rapporto lunedì',
      'Отчёт понедельник',
      '보고서 월요일',
      '資料 月曜日',
      '簡報 週一',
      'Rapor pazar',
      '此文件 本週',
    ]) {
      const result = extractQuickDates(input, TODAY);
      expect(result.ok, input).toBe(false);
    }
  });

  it('只写 N + 天/日/일 的未完成说法失败，不猜日期', () => {
    for (const input of [
      'Bericht 3 Tage',
      'Rapport 3 jours',
      'Informe 3 días',
      'Rapporto 3 giorni',
      'Rapor 3 gün',
      'Отчёт 3 дня',
      '資料 3日',
      '보고서 3일',
      '簡報 3天',
    ]) {
      expect(extractQuickDates(input, TODAY).ok, input).toBe(false);
    }
  });

  it('N 天后越界不猜日期', () => {
    for (const phrase of ['in 367 Tagen', '367 gün sonra', 'dans 367 jours', '367日後', '367天後', 'через 367 дней', 'em 367 dias']) {
      expect(parseNaturalDatePhrase(phrase, TODAY).ok, phrase).toBe(false);
    }
    for (const phrase of ['in 0 Tagen', '0 gün sonra', '0天後']) {
      expect(parseNaturalDatePhrase(phrase, TODAY).ok, phrase).toBe(false);
    }
  });

  it('同写法在不同语言里算出同一天时照常解析（domingo = 周日）', () => {
    expect(parseNaturalDatePhrase('este domingo', TODAY)).toEqual({
      ok: true,
      date: '2026-03-08',
    });
    expect(parseNaturalDatePhrase('próximo domingo', TODAY)).toEqual({
      ok: true,
      date: '2026-03-15',
    });
  });

  it('日期说法不跟界面语言绑定：中文界面也能解析德语与俄语', () => {
    expect(parseNaturalDateInput('übermorgen', TODAY)).toMatchObject({ date: '2026-03-06' });
    expect(parseNaturalDateInput('через 3 дня', TODAY)).toMatchObject({ date: '2026-03-07' });
  });

  it('截止标记放在日期后面也识别', () => {
    for (const [input, expected] of [
      ['morgen Frist', '2026-03-05'],
      ['明日締切', '2026-03-05'],
      ['내일까지', '2026-03-05'],
      ['amanhã prazo', '2026-03-05'],
      ['yarın son tarih', '2026-03-05'],
      ['demain échéance', '2026-03-05'],
      ['mañana fecha límite', '2026-03-05'],
      ['завтра срок', '2026-03-05'],
      ['domani scadenza', '2026-03-05'],
      ['後天截止', '2026-03-06'],
      ['hasta mañana', '2026-03-05'],
      ['vence mañana', '2026-03-05'],
      ['bis morgen', '2026-03-05'],
      ["d'ici demain", '2026-03-05'],
      ['avant demain', '2026-03-05'],
      ['до завтра', '2026-03-05'],
      ['vence amanhã', '2026-03-05'],
      ['son gün yarın', '2026-03-05'],
    ] as const) {
      expect(parseNaturalDateInput(input, TODAY), input).toMatchObject({
        ok: true,
        date: expected,
        dueMarker: true,
      });
    }
    expect(extractQuickDates('Bericht morgen Frist', TODAY)).toMatchObject({
      ok: true,
      text: 'Bericht',
      dueDate: '2026-03-05',
      scheduledDate: undefined,
    });
  });

  it('没有会算出不同日期的跨语言同写法；若有则解析直接失败', () => {
    expect(INTL_AMBIGUOUS_PHRASES).toEqual([]);
  });

  it('常见性别 / 格变化也接受（意大利语 domenica、葡语 domingo、俄语 среда）', () => {
    for (const [phrase, expected] of [
      ['questa domenica', '2026-03-08'],
      ['domenica prossima', '2026-03-15'],
      ['prossima domenica', '2026-03-15'],
      ['este domingo', '2026-03-08'],
      ['próximo domingo', '2026-03-15'],
      ['эта среда', '2026-03-04'],
      ['в эту среду', '2026-03-04'],
      ['следующая среда', '2026-03-11'],
      ['в следующую среду', '2026-03-11'],
      ['это воскресенье', '2026-03-08'],
      ['в следующее воскресенье', '2026-03-15'],
    ] as const) {
      expect(parseNaturalDatePhrase(phrase, TODAY), phrase).toEqual({ ok: true, date: expected });
    }
  });

  it('常见的「N 天之后」与「下周几」变体也接受', () => {
    for (const [phrase, expected] of [
      ['3 Tage später', '2026-03-07'],
      ['3 jours après', '2026-03-07'],
      ['3 días después', '2026-03-07'],
      ['3 giorni dopo', '2026-03-07'],
      ['tra 1 giorno', '2026-03-05'],
      ['3 dias depois', '2026-03-07'],
      ['3일 뒤', '2026-03-07'],
      ['3天之後', '2026-03-07'],
      ['下禮拜一', '2026-03-09'],
      ['lunes que viene', '2026-03-09'],
      ['segunda-feira que vem', '2026-03-09'],
    ] as const) {
      expect(parseNaturalDatePhrase(phrase, TODAY), phrase).toEqual({ ok: true, date: expected });
    }
  });

  it('计划日 + 截止日可以同时写，各归各的框', () => {
    expect(parseNaturalDateInput('morgen', TODAY)).toMatchObject({ date: '2026-03-05' });
    expect(parseNaturalDateInput('Frist übermorgen', TODAY)).toMatchObject({
      date: '2026-03-06',
      dueMarker: true,
    });
  });
});
