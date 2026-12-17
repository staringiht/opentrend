/**
 * 「更新内容说明」的结构化多语言数据。
 *
 * 版本分组顺序固定为从新到旧；每个版本的条目在所有 12 种语言里一一对应。
 * 文案与界面字典分开维护，便于单测直接校验 12 种语言、每个版本、每条说明
 * 都非空且没有缺漏。
 */
import type { Language } from '../i18n';

export interface ReleaseNotesSection {
  /** 版本号或版本区间，例如 `0.7.1` / `0.6.8–0.6.10`。 */
  version: string;
  /** 该版本的新增功能说明（按展示顺序）。 */
  items: readonly string[];
}

export interface ReleaseNotesGroupSpec {
  version: string;
  count: number;
}

/** 版本分组（从新到旧）与每组条目数。 */
export const RELEASE_NOTES_GROUPS: readonly ReleaseNotesGroupSpec[] = [
  { version: '0.7.1', count: 4 },
  { version: '0.6.13', count: 2 },
  { version: '0.6.12', count: 2 },
  { version: '0.6.8–0.6.10', count: 2 },
  { version: '0.6.7', count: 2 },
  { version: '0.6.4–0.6.6', count: 2 },
  { version: '0.6.0–0.6.2', count: 2 },
  { version: '0.5.0', count: 1 },
] as const;

/** 所有版本条目总数。 */
export const RELEASE_NOTES_ITEM_COUNT = RELEASE_NOTES_GROUPS.reduce(
  (total, group) => total + group.count,
  0,
);

/** 12 种语言的更新日志条目，顺序与 `RELEASE_NOTES_GROUPS` 完全对应。 */
export const RELEASE_NOTES_TEXTS: Record<Language, readonly string[]> = {
  zh: [
    '新增主页 Dashboard：支持关键指标统计、近 14 日完成量柱状图（带柱顶数值）与接下来 7 天分布，悬停查看详情、双击跳转对应视图或日历',
    '新增 Tend 任务表与甘特图：任务表支持筛选、分组、搜索以及全部单元格下方左对齐下拉/编辑',
    '新增 Classic 皮肤主题；任务支持皮肤强调色、自定义取色、任务图标与无默认值的自定义类型标签',
    '首页与便签独立菜单；四象限任务行显示颜色小竖条与图标；日历页头显示日期并聚合截止日、计划日与完成日；支持同文件同名任务精准完成与删除',
    '完整支持 12 种界面语言（简/繁中文、英、土、德、法、西、日、俄、意、巴西葡、韩），自动跟随 Obsidian 语言',
    '12 种语言自然语言日期解析与截止/到期标记（待办清单、周视图快速新增、任务编辑与收件箱安排均可用）',
    '补齐完整英文界面',
    '优化插件代码与安全规范',
    '支持中文自然语言日期解析（如「明天」「下周一」「周五截止」等）',
    '项目详情页支持直接点击重命名项目并同步更新关联任务',
    '待办清单新增智能列表（收件箱、今日、逾期、无日期、本周）与扫描范围配置',
    '项目页新增项目回顾与批量收件箱安排',
    '循环任务支持「完成后生成下一次」、跳过当次与设置结束日期',
    '任务支持描述与关联笔记；新增轻量日回顾与周回顾',
    '顶栏新增「消息」提醒胶囊，汇总今日到期、逾期与未安排收件箱任务',
    '待办清单新增计划日与待分配任务列；支持每日任务按天归档、自定义目录与多选批量删除',
    '首个完整工作台版本：首页便签与 24 小时时间线、四象限待办、日/周/月/年规划、项目与目标、循环任务、日历与人生热力图，全量纯 Markdown 安全写回',
  ],
  'zh-TW': [
    '新增首頁 Dashboard：支援關鍵指標統計、近 14 日完成量長條圖（附柱頂數值）與接下來 7 天分布，滑鼠移入查看詳情、雙擊跳轉對應檢視或日曆',
    '新增 Tend 任務表與甘特圖：任務表支援篩選、分組、搜尋，以及所有儲存格下方靠左對齊的下拉／編輯',
    '新增 Classic 面板主題；任務支援面板強調色、自訂取色、任務圖示與無預設值的自訂類型標籤',
    '首頁與便箋獨立選單；四象限任務列顯示顏色小直條與圖示；日曆頁首顯示日期並彙整截止日、計畫日與完成日；支援同檔案同名任務精準完成與刪除',
    '完整支援 12 種介面語言（簡／繁中文、英、土、德、法、西、日、俄、義、巴西葡、韓），自動跟隨 Obsidian 語言',
    '12 種語言的自然語言日期解析與截止／到期標記（待辦清單、週檢視快速新增、任務編輯與收件匣安排皆可用）',
    '補齊完整英文介面',
    '最佳化外掛程式碼與安全規範',
    '支援中文自然語言日期解析（如「明天」「下週一」「週五截止」等）',
    '專案詳情頁支援直接點擊重新命名專案，並同步更新關聯任務',
    '待辦清單新增智慧清單（收件匣、今日、逾期、無日期、本週）與掃描範圍設定',
    '專案頁新增專案回顧與批次收件匣安排',
    '循環任務支援「完成後產生下一次」、略過當次與設定結束日期',
    '任務支援描述與關聯筆記；新增輕量日回顧與週回顧',
    '頂欄新增「訊息」提醒膠囊，彙整今日到期、逾期與未安排收件匣任務',
    '待辦清單新增計畫日與待分配任務欄；支援每日任務按天歸檔、自訂目錄與多選批次刪除',
    '首個完整工作台版本：首頁便箋與 24 小時時間軸、四象限待辦、日／週／月／年規劃、專案與目標、循環任務、日曆與人生熱力圖，全量純 Markdown 安全寫回',
  ],
  en: [
    "New home Dashboard: key metrics, a 14-day completion bar chart with values on top, and a 7-day upcoming distribution — hover for details, double-click to jump to the matching view or calendar",
    "New Tend task table and Gantt chart: the task table supports filtering, grouping, search, and left-aligned dropdowns and editing beneath every cell",
    "New Classic skin theme; tasks now support the skin accent color, custom color picking, task icons, and custom type labels with no default value",
    "Separate menus for Home and Notes; quadrant task rows show a small color bar and icon; the calendar header shows the date and combines due, scheduled, and completed dates; complete and delete identically named tasks in the same file precisely",
    "Full support for 12 interface languages (Simplified/Traditional Chinese, English, Turkish, German, French, Spanish, Japanese, Russian, Italian, Brazilian Portuguese, Korean), automatically following Obsidian's language",
    "Natural-language date parsing and due/deadline markers in all 12 languages (available in the to-do list, weekly quick add, task editor, and inbox planning)",
    "Completed the full English interface",
    "Improved plugin code quality and security practices",
    "Chinese natural-language date parsing (such as “tomorrow”, “next Monday”, “due Friday”)",
    "Project details can be renamed directly by clicking the project name, with linked tasks updated in sync",
    "Smart lists in the to-do list (Inbox, Today, Overdue, No date, This week) and scan range configuration",
    "Project reviews and batch inbox planning on the project page",
    "Recurring tasks support “generate next after completion”, skipping an occurrence, and setting an end date",
    "Tasks support descriptions and linked notes; added lightweight daily and weekly reviews",
    "New “Messages” reminder chip in the top bar summarizing tasks due today, overdue tasks, and unscheduled inbox tasks",
    "New Scheduled and Unassigned columns in the to-do list; daily tasks can be archived by day, use a custom folder, and be deleted in bulk via multi-select",
    "First complete workspace release: home notes with a 24-hour timeline, four-quadrant to-dos, day/week/month/year planning, projects and goals, recurring tasks, calendar and life grid, all safely written back as plain Markdown",
  ],
  tr: [
    "Yeni ana sayfa Dashboard: temel ölçüm istatistikleri, son 14 günün tamamlanma sütun grafiği (sütun üstü değerlerle) ve önümüzdeki 7 günün dağılımı; ayrıntılar için üzerine gelin, ilgili görünüme veya takvime gitmek için çift tıklayın",
    "Yeni Tend görev tablosu ve Gantt şeması: görev tablosu filtrelemeyi, gruplamayı, aramayı ve tüm hücrelerin altında sola hizalı açılır menü/düzenlemeyi destekler",
    "Yeni Classic tema; görevler artık tema vurgu rengini, özel renk seçimini, görev simgelerini ve varsayılanı olmayan özel tür etiketlerini destekler",
    "Ana sayfa ve notlar için ayrı menüler; dört kadranlı görev satırlarında küçük renk çubuğu ve simge görünür; takvim başlığı tarihi gösterir ve bitiş, planlanan ve tamamlanma tarihlerini bir araya getirir; aynı dosyadaki aynı adlı görevler hassas biçimde tamamlanabilir ve silinebilir",
    "12 arayüz diline tam destek (Basitleştirilmiş/Geleneksel Çince, İngilizce, Türkçe, Almanca, Fransızca, İspanyolca, Japonca, Rusça, İtalyanca, Brezilya Portekizcesi, Korece); Obsidian dilini otomatik takip eder",
    "12 dilde doğal dil tarih ayrıştırma ile bitiş/son tarih işaretleri (yapılacaklar listesi, haftalık hızlı ekleme, görev düzenleyici ve gelen kutusu planlamasında kullanılabilir)",
    "Tam İngilizce arayüz tamamlandı",
    "Eklenti kodu ve güvenlik uygulamaları iyileştirildi",
    "Çince doğal dil tarih ayrıştırma desteği (ör. “yarın”, “gelecek pazartesi”, “cuma teslimi”)",
    "Proje ayrıntı sayfasında proje adına doğrudan tıklayıp yeniden adlandırabilirsiniz; bağlı görevler de eşzamanlı güncellenir",
    "Yapılacaklar listesine akıllı listeler (Gelen Kutusu, Bugün, Gecikmiş, Tarihsiz, Bu Hafta) ve tarama kapsamı ayarları eklendi",
    "Proje sayfasına proje incelemesi ve toplu gelen kutusu planlaması eklendi",
    "Yinelenen görevler “tamamlandıktan sonra sonrakini oluştur”, bu seferi atla ve bitiş tarihi belirle seçeneklerini destekler",
    "Görevler açıklama ve bağlantılı not destekler; hafif günlük ve haftalık inceleme eklendi",
    "Üst çubuğa bugün teslimi olan, gecikmiş ve gelen kutusunda planlanmamış görevleri özetleyen yeni “Mesajlar” hatırlatma etiketi eklendi",
    "Yapılacaklar listesine Planlanan Tarih ve Atanmamış Görevler sütunları eklendi; günlük görevler güne göre arşivlenebilir, özel klasör kullanılabilir ve çoklu seçimle toplu silinebilir",
    "İlk eksiksiz çalışma alanı sürümü: ana sayfa notları ve 24 saatlik zaman çizelgesi, dört kadranlı yapılacaklar, gün/hafta/ay/yıl planlama, projeler ve hedefler, yinelenen görevler, takvim ve yaşam ısı haritası; tümü düz Markdown olarak güvenle geri yazılır",
  ],
  de: [
    "Neues Startseiten-Dashboard: Kennzahlen, Balkendiagramm der Abschlüsse der letzten 14 Tage (mit Werten auf den Balken) und Verteilung der nächsten 7 Tage – Details per Hover, Doppelklick springt zur passenden Ansicht oder zum Kalender",
    "Neue Tend-Aufgabentabelle und neues Gantt-Diagramm: Die Tabelle unterstützt Filtern, Gruppieren, Suchen sowie linksbündige Dropdowns/Bearbeitung unter jeder Zelle",
    "Neues Classic-Design; Aufgaben unterstützen jetzt die Akzentfarbe des Designs, eigene Farbwahl, Aufgabensymbole und eigene Typbezeichnungen ohne Standardwert",
    "Getrennte Menüs für Startseite und Notizen; Aufgabenzeilen in den vier Quadranten zeigen einen kleinen Farbstrich und ein Symbol; der Kalenderkopf zeigt das Datum und führt Fälligkeits-, Planungs- und Abschlussdaten zusammen; gleichnamige Aufgaben in derselben Datei lassen sich gezielt abschließen und löschen",
    "Vollständige Unterstützung für 12 Oberflächensprachen (vereinfachtes/traditionelles Chinesisch, Englisch, Türkisch, Deutsch, Französisch, Spanisch, Japanisch, Russisch, Italienisch, brasilianisches Portugiesisch, Koreanisch), automatisch der Obsidian-Sprache folgend",
    "Natürlichsprachliche Datumserkennung und Fälligkeits-/Terminmarkierungen in 12 Sprachen (verfügbar in Aufgabenliste, Schnelleingabe der Wochenansicht, Aufgabenbearbeitung und Posteingangsplanung)",
    "Vollständige englische Oberfläche ergänzt",
    "Plugin-Code und Sicherheitspraktiken verbessert",
    "Unterstützung für chinesische natürliche Datumsangaben (z. B. „morgen“, „nächsten Montag“, „Freitag fällig“)",
    "Projektdetails lassen sich per Klick auf den Projektnamen direkt umbenennen; verknüpfte Aufgaben werden synchron aktualisiert",
    "Intelligente Listen in der Aufgabenliste (Posteingang, Heute, Überfällig, Ohne Datum, Diese Woche) und Einstellungen für den Scanbereich",
    "Projektüberprüfung und Stapel-Posteingangsplanung auf der Projektseite",
    "Wiederkehrende Aufgaben unterstützen „Nach Abschluss nächste erstellen“, Überspringen und ein Enddatum",
    "Aufgaben unterstützen Beschreibungen und verknüpfte Notizen; leichte Tages- und Wochenrückblicke hinzugefügt",
    "Neue „Nachrichten“-Erinnerungsmarke in der Kopfzeile, die heute fällige, überfällige und ungeplante Posteingangsaufgaben zusammenfasst",
    "Neue Spalten für Planungsdatum und nicht zugewiesene Aufgaben in der Aufgabenliste; tägliche Aufgaben lassen sich tageweise archivieren, in einem eigenen Ordner ablegen und per Mehrfachauswahl gebündelt löschen",
    "Erste vollständige Arbeitsbereich-Version: Startseitennotizen mit 24-Stunden-Zeitleiste, Vier-Quadranten-Aufgaben, Tages-/Wochen-/Monats-/Jahresplanung, Projekte und Ziele, wiederkehrende Aufgaben, Kalender und Lebensraster – alles sicher als reines Markdown zurückgeschrieben",
  ],
  fr: [
    "Nouveau tableau de bord sur l'accueil : indicateurs clés, graphique à barres des tâches terminées sur 14 jours (valeurs en haut des barres) et répartition des 7 prochains jours — survolez pour les détails, double-cliquez pour ouvrir la vue ou le calendrier correspondant",
    "Nouveau tableau de tâches Tend et diagramme de Gantt : le tableau prend en charge le filtrage, le regroupement, la recherche ainsi que les listes déroulantes et l'édition alignées à gauche sous chaque cellule",
    "Nouveau thème Classic ; les tâches prennent en charge la couleur d'accent du thème, la sélection personnalisée des couleurs, les icônes de tâche et des étiquettes de type personnalisées sans valeur par défaut",
    "Menus distincts pour l'accueil et les notes ; les lignes de tâches des quatre quadrants affichent une petite barre de couleur et une icône ; l'en-tête du calendrier affiche la date et regroupe les dates d'échéance, de planification et d'achèvement ; les tâches de même nom dans un même fichier peuvent être terminées et supprimées avec précision",
    "Prise en charge complète de 12 langues d'interface (chinois simplifié/traditionnel, anglais, turc, allemand, français, espagnol, japonais, russe, italien, portugais du Brésil, coréen), en suivant automatiquement la langue d'Obsidian",
    "Analyse des dates en langage naturel et marqueurs d'échéance/limite dans 12 langues (disponibles dans la liste de tâches, l'ajout rapide hebdomadaire, l'éditeur de tâches et la planification de la boîte de réception)",
    "Interface anglaise entièrement complétée",
    "Code du plugin et pratiques de sécurité améliorés",
    "Analyse des dates en chinois en langage naturel (par ex. « demain », « lundi prochain », « échéance vendredi »)",
    "La page de détails du projet permet de renommer le projet en cliquant directement sur son nom, avec mise à jour synchronisée des tâches liées",
    "Listes intelligentes dans la liste de tâches (Boîte de réception, Aujourd'hui, En retard, Sans date, Cette semaine) et configuration de la plage d'analyse",
    "Bilan de projet et planification par lot de la boîte de réception sur la page du projet",
    "Les tâches récurrentes prennent en charge « générer la suivante après l'achèvement », le report d'une occurrence et la définition d'une date de fin",
    "Les tâches prennent en charge les descriptions et les notes liées ; ajout de bilans quotidiens et hebdomadaires légers",
    "Nouvelle pastille de rappel « Messages » dans la barre supérieure, résumant les tâches à échéance aujourd'hui, en retard et non planifiées dans la boîte de réception",
    "Nouvelles colonnes Date planifiée et Tâches non assignées dans la liste de tâches ; les tâches quotidiennes peuvent être archivées par jour, rangées dans un dossier personnalisé et supprimées en lot par sélection multiple",
    "Première version complète de l'espace de travail : notes d'accueil et chronologie sur 24 heures, tâches en quatre quadrants, planification jour/semaine/mois/année, projets et objectifs, tâches récurrentes, calendrier et grille de vie, le tout réenregistré en toute sécurité en Markdown brut",
  ],
  es: [
    "Nuevo panel de inicio: indicadores clave, gráfico de barras de las tareas completadas en los últimos 14 días (con valores en la parte superior) y distribución de los próximos 7 días; pasa el cursor para ver detalles y haz doble clic para ir a la vista o al calendario correspondiente",
    "Nueva tabla de tareas de Tend y diagrama de Gantt: la tabla admite filtros, agrupación, búsqueda y menús desplegables/edición alineados a la izquierda bajo todas las celdas",
    "Nuevo tema Classic; las tareas admiten el color de acento del tema, selección de color personalizada, iconos de tarea y etiquetas de tipo personalizadas sin valor predeterminado",
    "Menús independientes para Inicio y Notas; las filas de tareas de los cuatro cuadrantes muestran una pequeña barra de color y un icono; el encabezado del calendario muestra la fecha y reúne las fechas de vencimiento, planificación y finalización; las tareas con el mismo nombre en el mismo archivo se pueden completar y eliminar con precisión",
    "Compatibilidad completa con 12 idiomas de interfaz (chino simplificado/tradicional, inglés, turco, alemán, francés, español, japonés, ruso, italiano, portugués de Brasil y coreano), siguiendo automáticamente el idioma de Obsidian",
    "Análisis de fechas en lenguaje natural y marcadores de vencimiento/plazo en 12 idiomas (disponible en la lista de tareas, el alta rápida semanal, el editor de tareas y la planificación de la bandeja de entrada)",
    "Interfaz en inglés completada",
    "Se mejoró el código del complemento y las prácticas de seguridad",
    "Compatibilidad con fechas en chino en lenguaje natural (como «mañana», «el próximo lunes», «vencimiento el viernes»)",
    "La página de detalles del proyecto permite renombrar el proyecto haciendo clic directamente en su nombre y actualiza en sincronía las tareas vinculadas",
    "Listas inteligentes en la lista de tareas (Bandeja de entrada, Hoy, Vencidas, Sin fecha, Esta semana) y configuración del rango de escaneo",
    "Revisión de proyecto y planificación masiva de la bandeja de entrada en la página del proyecto",
    "Las tareas recurrentes admiten «generar la siguiente al completar», omitir una ocurrencia y establecer una fecha de finalización",
    "Las tareas admiten descripciones y notas vinculadas; se añadieron revisiones diarias y semanales ligeras",
    "Nueva cápsula de recordatorio «Mensajes» en la barra superior, que resume las tareas con vencimiento hoy, vencidas y las de la bandeja de entrada sin programar",
    "Nuevas columnas de Fecha planificada y Tareas sin asignar en la lista de tareas; las tareas diarias se pueden archivar por día, usar una carpeta personalizada y eliminarse en lote con selección múltiple",
    "Primera versión completa del espacio de trabajo: notas de inicio con línea de tiempo de 24 horas, tareas en cuatro cuadrantes, planificación diaria/semanal/mensual/anual, proyectos y objetivos, tareas recurrentes, calendario y cuadrícula de vida, todo reescrito de forma segura en Markdown puro",
  ],
  ja: [
    "ホームに Dashboard を追加：主要指標の統計、直近 14 日間の完了数棒グラフ（棒の上に数値付き）、今後 7 日間の分布に対応。ホバーで詳細表示、ダブルクリックで対応するビューやカレンダーへ移動できます",
    "Tend タスク表とガントチャートを追加：タスク表はフィルター、グループ化、検索、および全セルの下に左揃えで表示されるドロップダウン／編集に対応",
    "Classic テーマを追加。タスクはテーマのアクセントカラー、カスタムカラー選択、タスクアイコン、既定値のないカスタム種類タグに対応",
    "ホームとメモを個別メニューに分離。四象限のタスク行に色の小バーとアイコンを表示。カレンダーのヘッダーに日付を表示し、締切日・予定日・完了日を集約。同じファイル内の同名タスクを正確に完了・削除できます",
    "12 言語のインターフェースに完全対応（簡体字／繁体字中国語、英語、トルコ語、ドイツ語、フランス語、スペイン語、日本語、ロシア語、イタリア語、ブラジルポルトガル語、韓国語）し、Obsidian の言語に自動追従",
    "12 言語の自然言語日付解析と締切／期限マーカー（タスク一覧、週表示のクイック追加、タスク編集、受信トレイの計画で利用可能）",
    "英語インターフェースを完全に整備",
    "プラグインコードとセキュリティ規範を改善",
    "中国語の自然言語日付解析に対応（「明日」「来週月曜日」「金曜日締切」など）",
    "プロジェクト詳細ページでプロジェクト名を直接クリックして名前変更でき、関連タスクも同期更新",
    "タスク一覧にスマートリスト（受信トレイ、今日、期限切れ、日付なし、今週）とスキャン範囲の設定を追加",
    "プロジェクトページにプロジェクト振り返りと受信トレイの一括計画を追加",
    "繰り返しタスクが「完了後に次回を生成」、今回分のスキップ、終了日の設定に対応",
    "タスクが説明と関連ノートに対応。軽量な日次・週次振り返りを追加",
    "上部バーに「メッセージ」リマインダーカプセルを追加し、今日が期限のタスク、期限切れ、未計画の受信トレイタスクを集約",
    "タスク一覧に予定日と未割り当てタスクの列を追加。デイリータスクの日別アーカイブ、カスタムフォルダー、複数選択による一括削除に対応",
    "初の完全なワークスペース版：ホームメモと 24 時間タイムライン、四象限タスク、日／週／月／年計画、プロジェクトと目標、繰り返しタスク、カレンダー、人生ヒートマップ、すべて純粋な Markdown として安全に書き戻し",
  ],
  ru: [
    "Новая главная панель Dashboard: ключевые показатели, столбчатая диаграмма выполненных задач за последние 14 дней (со значениями над столбцами) и распределение на следующие 7 дней — наведите для подробностей, дважды щёлкните для перехода к нужному представлению или календарю",
    "Новая таблица задач Tend и диаграмма Ганта: таблица поддерживает фильтрацию, группировку, поиск, а также выпадающие списки и редактирование с выравниванием по левому краю под каждой ячейкой",
    "Новая тема Classic; задачи поддерживают акцентный цвет темы, собственный выбор цвета, значки задач и пользовательские метки типов без значения по умолчанию",
    "Отдельные меню для главной и заметок; строки задач в четырёх квадрантах показывают небольшую цветную полосу и значок; в заголовке календаря отображается дата и объединяются сроки, плановые даты и даты выполнения; одноимённые задачи в одном файле можно точно завершать и удалять",
    "Полная поддержка 12 языков интерфейса (упрощённый/традиционный китайский, английский, турецкий, немецкий, французский, испанский, японский, русский, итальянский, бразильский португальский, корейский) с автоматическим следованием языку Obsidian",
    "Разбор дат на естественном языке и отметки сроков/дедлайнов на 12 языках (доступно в списке задач, быстром добавлении в недельном представлении, редакторе задач и планировании входящих)",
    "Полностью завершён английский интерфейс",
    "Улучшены код плагина и практики безопасности",
    "Поддержка дат на китайском естественном языке (например, «завтра», «в следующий понедельник», «срок в пятницу»)",
    "На странице проекта можно переименовать проект, щёлкнув прямо по его названию; связанные задачи обновляются синхронно",
    "Умные списки в списке задач (Входящие, Сегодня, Просрочено, Без даты, На этой неделе) и настройка области сканирования",
    "Обзор проекта и пакетное планирование входящих на странице проекта",
    "Повторяющиеся задачи поддерживают «создать следующую после выполнения», пропуск текущего повторения и установку даты окончания",
    "Задачи поддерживают описания и связанные заметки; добавлены лёгкие ежедневные и еженедельные обзоры",
    "Новая плашка-напоминание «Сообщения» в верхней панели, объединяющая задачи со сроком сегодня, просроченные и нераспланированные задачи входящих",
    "Новые столбцы плановой даты и неназначенных задач в списке задач; ежедневные задачи можно архивировать по дням, размещать в пользовательской папке и удалять пакетно через множественный выбор",
    "Первая полноценная версия рабочего пространства: заметки на главной с 24-часовой шкалой, задачи по четырём квадрантам, планирование на день/неделю/месяц/год, проекты и цели, повторяющиеся задачи, календарь и тепловая карта жизни — всё безопасно записывается обратно в чистый Markdown",
  ],
  it: [
    "Nuova dashboard nella home: statistiche chiave, grafico a barre dei completamenti degli ultimi 14 giorni (con valori sopra le barre) e distribuzione dei prossimi 7 giorni; passa il mouse per i dettagli, fai doppio clic per andare alla vista o al calendario corrispondente",
    "Nuova tabella attività Tend e diagramma di Gantt: la tabella supporta filtri, raggruppamento, ricerca e menu a discesa/modifica allineati a sinistra sotto ogni cella",
    "Nuovo tema Classic; le attività supportano il colore d'accento del tema, la scelta personalizzata del colore, le icone delle attività e etichette di tipo personalizzate senza valore predefinito",
    "Menu separati per Home e Note; le righe delle attività nei quattro quadranti mostrano una piccola barra colorata e un'icona; l'intestazione del calendario mostra la data e riunisce scadenze, date pianificate e date di completamento; attività con lo stesso nome nello stesso file possono essere completate ed eliminate con precisione",
    "Supporto completo per 12 lingue dell'interfaccia (cinese semplificato/tradizionale, inglese, turco, tedesco, francese, spagnolo, giapponese, russo, italiano, portoghese brasiliano, coreano), seguendo automaticamente la lingua di Obsidian",
    "Analisi delle date in linguaggio naturale e indicatori di scadenza/termine in 12 lingue (disponibili nell'elenco attività, nell'aggiunta rapida settimanale, nell'editor attività e nella pianificazione della posta in arrivo)",
    "Completata l'interfaccia inglese",
    "Migliorati il codice del plugin e le pratiche di sicurezza",
    "Supporto alle date in cinese in linguaggio naturale (ad es. «domani», «lunedì prossimo», «scadenza venerdì»)",
    "La pagina dei dettagli del progetto consente di rinominare il progetto facendo clic direttamente sul nome, aggiornando in sincrono le attività collegate",
    "Elenchi intelligenti nell'elenco attività (Posta in arrivo, Oggi, Scadute, Senza data, Questa settimana) e configurazione dell'intervallo di scansione",
    "Revisione del progetto e pianificazione in blocco della posta in arrivo nella pagina del progetto",
    "Le attività ricorrenti supportano «genera la successiva al completamento», salta questa occorrenza e imposta una data di fine",
    "Le attività supportano descrizioni e note collegate; aggiunte leggere revisioni giornaliere e settimanali",
    "Nuova capsula di promemoria «Messaggi» nella barra superiore, che riassume attività in scadenza oggi, scadute e non pianificate nella posta in arrivo",
    "Nuove colonne Data pianificata e Attività non assegnate nell'elenco attività; le attività giornaliere possono essere archiviate per giorno, usare una cartella personalizzata ed essere eliminate in blocco con selezione multipla",
    "Prima versione completa dell'area di lavoro: note della home con timeline di 24 ore, attività in quattro quadranti, pianificazione giorno/settimana/mese/anno, progetti e obiettivi, attività ricorrenti, calendario e griglia della vita, tutto riscritto in modo sicuro come puro Markdown",
  ],
  'pt-BR': [
    "Novo painel na página inicial: indicadores principais, gráfico de barras das conclusões dos últimos 14 dias (com valores no topo das barras) e distribuição dos próximos 7 dias — passe o mouse para ver detalhes, clique duas vezes para ir à visualização ou ao calendário correspondente",
    "Nova tabela de tarefas do Tend e gráfico de Gantt: a tabela oferece filtro, agrupamento, busca e menus suspensos/edição alinhados à esquerda abaixo de todas as células",
    "Novo tema Classic; as tarefas agora aceitam a cor de destaque do tema, seleção de cor personalizada, ícones de tarefa e rótulos de tipo personalizados sem valor padrão",
    "Menus separados para Início e Notas; as linhas de tarefas dos quatro quadrantes mostram uma pequena barra colorida e um ícone; o cabeçalho do calendário mostra a data e reúne datas de vencimento, planejadas e de conclusão; tarefas com o mesmo nome no mesmo arquivo podem ser concluídas e excluídas com precisão",
    "Suporte completo a 12 idiomas da interface (chinês simplificado/tradicional, inglês, turco, alemão, francês, espanhol, japonês, russo, italiano, português do Brasil e coreano), acompanhando automaticamente o idioma do Obsidian",
    "Análise de datas em linguagem natural e marcadores de prazo/vencimento em 12 idiomas (disponíveis na lista de tarefas, na adição rápida semanal, no editor de tarefas e no planejamento da caixa de entrada)",
    "Interface em inglês totalmente concluída",
    "Código do plugin e práticas de segurança aprimorados",
    "Suporte à análise de datas em chinês em linguagem natural (como “amanhã”, “próxima segunda-feira”, “vence na sexta-feira”)",
    "A página de detalhes do projeto permite renomear o projeto clicando diretamente no nome, atualizando em sincronia as tarefas vinculadas",
    "Listas inteligentes na lista de tarefas (Caixa de entrada, Hoje, Atrasadas, Sem data, Esta semana) e configuração do intervalo de varredura",
    "Revisão de projeto e planejamento em lote da caixa de entrada na página do projeto",
    "Tarefas recorrentes aceitam “gerar a próxima após concluir”, pular a ocorrência atual e definir data de término",
    "Tarefas aceitam descrições e notas vinculadas; adicionadas revisões diárias e semanais leves",
    "Novo chip de lembrete “Mensagens” na barra superior, reunindo tarefas com vencimento hoje, atrasadas e não agendadas da caixa de entrada",
    "Novas colunas de Data planejada e Tarefas não atribuídas na lista de tarefas; tarefas diárias podem ser arquivadas por dia, usar uma pasta personalizada e ser excluídas em lote com seleção múltipla",
    "Primeira versão completa do espaço de trabalho: notas iniciais com linha do tempo de 24 horas, tarefas em quatro quadrantes, planejamento diário/semanal/mensal/anual, projetos e metas, tarefas recorrentes, calendário e grade da vida, tudo reescrito com segurança em Markdown puro",
  ],
  ko: [
    "홈 Dashboard 추가: 핵심 지표 통계, 최근 14일 완료량 막대그래프(막대 위 수치 포함), 향후 7일 분포를 지원하며 마우스를 올리면 상세 정보를, 두 번 클릭하면 해당 뷰나 캘린더로 이동합니다",
    "Tend 작업 표와 간트 차트 추가: 작업 표는 필터, 그룹화, 검색과 모든 셀 아래 왼쪽 정렬 드롭다운/편집을 지원합니다",
    "Classic 스킨 테마 추가; 작업이 스킨 강조색, 사용자 지정 색상 선택, 작업 아이콘, 기본값 없는 사용자 지정 유형 태그를 지원합니다",
    "홈과 메모 메뉴 분리; 사분면 작업 행에 색상 막대와 아이콘 표시; 캘린더 헤더에 날짜를 표시하고 마감일, 계획일, 완료일을 집계; 같은 파일의 같은 이름 작업을 정확하게 완료 및 삭제할 수 있습니다",
    "12개 인터페이스 언어 완벽 지원(간체/번체 중국어, 영어, 터키어, 독일어, 프랑스어, 스페인어, 일본어, 러시아어, 이탈리아어, 브라질 포르투갈어, 한국어), Obsidian 언어 자동 추종",
    "12개 언어 자연어 날짜 파싱과 마감/기한 표시(할 일 목록, 주간 뷰 빠른 추가, 작업 편집, 받은편지함 계획에서 사용 가능)",
    "영어 인터페이스 완성",
    "플러그인 코드와 보안 규범 최적화",
    "중국어 자연어 날짜 파싱 지원(예: “내일”, “다음 주 월요일”, “금요일 마감”)",
    "프로젝트 상세 페이지에서 프로젝트 이름을 직접 클릭해 이름을 바꿀 수 있으며 연결된 작업도 동기화됩니다",
    "할 일 목록에 스마트 목록(받은편지함, 오늘, 기한 지남, 날짜 없음, 이번 주)과 스캔 범위 설정 추가",
    "프로젝트 페이지에 프로젝트 회고와 일괄 받은편지함 계획 추가",
    "반복 작업이 “완료 후 다음 회차 생성”, 이번 회차 건너뛰기, 종료 날짜 설정을 지원합니다",
    "작업이 설명과 연결 노트를 지원하며 간단한 일간/주간 회고 추가",
    "상단 바에 오늘 마감, 기한 지남, 미계획 받은편지함 작업을 요약하는 “메시지” 알림 캡슐 추가",
    "할 일 목록에 계획일과 미배정 작업 열 추가; 매일 작업의 일별 보관, 사용자 지정 폴더, 다중 선택 일괄 삭제 지원",
    "첫 번째 완전한 작업 공간 버전: 홈 메모와 24시간 타임라인, 사분면 할 일, 일/주/월/년 계획, 프로젝트와 목표, 반복 작업, 캘린더와 인생 히트맵, 전체를 순수 Markdown으로 안전하게 되돌려 저장",
  ],
};

/** 取指定语言的版本分组（从新到旧）。 */
export function getReleaseNotes(lang: Language): ReleaseNotesSection[] {
  const texts = RELEASE_NOTES_TEXTS[lang] ?? RELEASE_NOTES_TEXTS.en;
  let index = 0;
  return RELEASE_NOTES_GROUPS.map((group) => {
    const items = texts.slice(index, index + group.count);
    index += group.count;
    return { version: group.version, items };
  });
}

/** 12 种语言各自展开后的版本分组（便于完整性校验）。 */
export const RELEASE_NOTES: Record<Language, ReleaseNotesSection[]> = {
  zh: getReleaseNotes('zh'),
  'zh-TW': getReleaseNotes('zh-TW'),
  en: getReleaseNotes('en'),
  tr: getReleaseNotes('tr'),
  de: getReleaseNotes('de'),
  fr: getReleaseNotes('fr'),
  es: getReleaseNotes('es'),
  ja: getReleaseNotes('ja'),
  ru: getReleaseNotes('ru'),
  it: getReleaseNotes('it'),
  'pt-BR': getReleaseNotes('pt-BR'),
  ko: getReleaseNotes('ko'),
};
