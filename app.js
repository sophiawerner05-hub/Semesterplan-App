/* =========================================================
   UNTERPROGRAMM 6: HAUPTSTEUERUNG, DAUERHAFTES AUFGABEN-LÖSCHEN,
   WIEDERHERSTELLEN, ZEITERFASSUNG (TAGESGENAUE TIMELOGS),
   POMODORO-FÜLLUHR, UNABHÄNGIGER AUFGABEN-TIMER (HINTERGRUND-SICHER),
   DOPPEL-WOCHENKREIS, VERTIKALE TAGES- & WOCHENBALKEN,
   VORGEARBEITET-/NACHGEARBEITET-ANALYSE (NUR IN #viewTime),
   AUFGABEN-ORDNER & GERÄTE-VARIANTEN (app.js)
   ========================================================= */
var draggedTaskInfo = null;
var searchDebounceTimer = null;

var activeTaskTimer = null; // { weekIdx, shortName, itemIdx, startedAt }
var taskTimerTickerId = null;
var trackingMode = 'none'; // 'none' | 'pomodoro' | 'stopwatch' | 'custom_timer'

var lastDayArrowClickTime = 0;
var lastDayArrowClickDir = 0;
var dayArrowSingleClickTimer = null;

var tabScrollPositions = {
  table: 0,
  time: 0,
  focus: 0,
  docs: 0,
  email: 0
};
var isRestoringTabScroll = false;
var tabScrollUnlockTimer = null;

const WORKED_AHEAD_COLOR = '#7c3aed';
const WORKED_BEHIND_COLOR = '#0284c7';

const POMODORO_PRESETS = {
  '25_5':  { label: '25 / 5 Min. (Klassisch)',   focusMin: 25, shortMin: 5,  longMin: 15 },
  '50_10': { label: '50 / 10 Min. (Deep Work)',  focusMin: 50, shortMin: 10, longMin: 20 },
  '15_3':  { label: '15 / 3 Min. (Kurz-Sprint)', focusMin: 15, shortMin: 3,  longMin: 10 },
  '45_15': { label: '45 / 15 Min. (Intensiv)',   focusMin: 45, shortMin: 15, longMin: 25 }
};

var pomodoroState = {
  mode: 'focus',
  presetKey: '25_5',
  remainingSec: 25 * 60,
  running: false,
  lastTickAt: 0,
  intervalId: null,
  linkedTaskKey: '',
  cycleCount: 1
};

var customTimerState = {
  active: false,
  running: false,
  expired: false,
  paused: false,
  durationSec: 20 * 60,
  remainingSec: 20 * 60,
  overtimeSec: 0,
  lastTickAt: 0,
  linkedTaskKey: '',
  intervalId: null
};

var devicePreviewMode = 'desktop'; // 'desktop' | 'iphone' | 'ipad'

/* =========================================================
   TAGESGENAUES ZEITPROTOKOLL (timeLogs: { "YYYY-MM-DD": Sekunden })
   ========================================================= */
function getLocalIsoDate(dateObj = new Date()) {
  if (typeof dateObj === 'string' && /^\d{4}-\d{2}-\d{2}/.test(dateObj)) {
    return dateObj.slice(0, 10);
  }
  const d = (dateObj instanceof Date && !isNaN(dateObj.getTime())) ? dateObj : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getTaskFallbackDateIso(item, taskWeekIdx) {
  if (item && item.dueDate && /^\d{4}-\d{2}-\d{2}/.test(String(item.dueDate))) {
    return String(item.dueDate).slice(0, 10);
  }
  if (taskWeekIdx >= 0 && typeof getWeekMondayDateString === 'function') {
    return getWeekMondayDateString(taskWeekIdx);
  }
  return getLocalIsoDate(new Date());
}

function getTaskEffectiveTimeLogs(item, taskWeekIdx, shortName = '', itemIdx = -1, includeLiveStopwatch = true) {
  const map = {};
  if (item && item.timeLogs && typeof item.timeLogs === 'object') {
    for (const [isoDay, val] of Object.entries(item.timeLogs)) {
      const cleanSec = Math.max(0, Math.floor(Number(val) || 0));
      if (cleanSec > 0 && /^\d{4}-\d{2}-\d{2}$/.test(isoDay)) {
        map[isoDay] = (map[isoDay] || 0) + cleanSec;
      }
    }
  }
  const loggedSum = Object.values(map).reduce((s, v) => s + v, 0);
  const flatSec = Math.max(0, Math.floor(Number(item?.elapsedSec) || 0));
  if (flatSec > loggedSum) {
    const fallbackIso = getTaskFallbackDateIso(item, taskWeekIdx);
    map[fallbackIso] = (map[fallbackIso] || 0) + (flatSec - loggedSum);
  }
  if (
    includeLiveStopwatch && activeTaskTimer && trackingMode === 'stopwatch' &&
    activeTaskTimer.weekIdx === taskWeekIdx && shortName &&
    activeTaskTimer.shortName === shortName && activeTaskTimer.itemIdx === itemIdx
  ) {
    const liveDelta = Math.max(0, Math.floor((Date.now() - activeTaskTimer.startedAt) / 1000));
    if (liveDelta > 0) {
      const todayIso = getLocalIsoDate(new Date());
      map[todayIso] = (map[todayIso] || 0) + liveDelta;
    }
  }
  return map;
}

function materializeTaskTimeLogs(item, taskWeekIdx) {
  if (!item) return {};
  const effective = getTaskEffectiveTimeLogs(item, taskWeekIdx, '', -1, false);
  item.timeLogs = effective;
  item.elapsedSec = Object.values(effective).reduce((s, v) => s + v, 0);
  return item.timeLogs;
}

function syncTaskElapsedFromLogs(item) {
  if (!item) return 0;
  let total = 0;
  if (item.timeLogs && typeof item.timeLogs === 'object') {
    for (const [k, v] of Object.entries(item.timeLogs)) {
      const cleanSec = Math.max(0, Math.floor(Number(v) || 0));
      if (cleanSec > 0 && /^\d{4}-\d{2}-\d{2}$/.test(k)) {
        item.timeLogs[k] = cleanSec;
        total += cleanSec;
      } else {
        delete item.timeLogs[k];
      }
    }
  } else {
    item.timeLogs = {};
  }
  item.elapsedSec = total;
  return total;
}

function addSecondsToTask(item, deltaSec, taskWeekIdx = -1, dateObj = new Date()) {
  const add = Math.max(0, Math.floor(Number(deltaSec) || 0));
  if (!item || add <= 0) return;
  materializeTaskTimeLogs(item, taskWeekIdx);
  const isoDay = getLocalIsoDate(dateObj);
  item.timeLogs[isoDay] = (Number(item.timeLogs[isoDay]) || 0) + add;
  syncTaskElapsedFromLogs(item);
}

function getWeekDateRangeIso(weekIdx) {
  const week = appState?.weeks?.[weekIdx];
  if (!week || typeof parseWeekDates !== 'function') return null;
  const parsed = parseWeekDates(week.weekLabel);
  if (!parsed) return null;
  return {
    monIso: getLocalIsoDate(parsed.weekMon),
    sunIso: getLocalIsoDate(parsed.weekSun),
    monDate: parsed.weekMon
  };
}

function getTaskSecondsInWeek(item, taskWeekIdx, targetWeekIdx, shortName = '', itemIdx = -1) {
  const range = getWeekDateRangeIso(targetWeekIdx);
  if (!range) return { totalSec: 0, byDay: [0, 0, 0, 0, 0, 0, 0] };

  const logs = getTaskEffectiveTimeLogs(item, taskWeekIdx, shortName, itemIdx, true);
  const byDay = [0, 0, 0, 0, 0, 0, 0];
  let totalSec = 0;
  const monMs = new Date(`${range.monIso}T12:00:00`).getTime();

  for (const [isoDay, sec] of Object.entries(logs)) {
    if (isoDay >= range.monIso && isoDay <= range.sunIso) {
      const dayMs = new Date(`${isoDay}T12:00:00`).getTime();
      const diffDays = Math.round((dayMs - monMs) / 86400000);
      if (diffDays >= 0 && diffDays <= 6) {
        byDay[diffDays] += sec;
        totalSec += sec;
      }
    }
  }
  return { totalSec, byDay };
}

function formatWorkedDaysShort(byDay, dayShortNames = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So']) {
  const labels = [];
  for (let i = 0; i < 7; i++) {
    if ((byDay?.[i] || 0) > 0) labels.push(dayShortNames[i]);
  }
  return labels.join(', ');
}

function isTaskOverdue(weekIdx, item) {
  if (!item || item.done) return false;
  const currentWeekIdx = typeof findWeekIndexByDate === 'function'
    ? findWeekIndexByDate(new Date())
    : -1;
  if (currentWeekIdx === -1) return false;
  return Number(weekIdx) < Number(currentWeekIdx);
}

function getTaskVisualStatusClass(weekIdx, item) {
  if (!item) return '';
  if (item.done) return 'done';
  const classes = [];
  if (item.inProgress) classes.push('in-progress');
  if (isTaskOverdue(weekIdx, item)) classes.push('task-overdue');
  return classes.join(' ');
}

/* =========================================================
   UNABHÄNGIGES SCROLL-MANAGEMENT PRO ANSICHT (MIT SPERRE)
   ========================================================= */
function getAppScrollTop() {
  if (typeof window.scrollY === 'number' && window.scrollY > 0) return Math.round(window.scrollY);
  if (document.scrollingElement && document.scrollingElement.scrollTop > 0) return Math.round(document.scrollingElement.scrollTop);
  if (document.documentElement && document.documentElement.scrollTop > 0) return Math.round(document.documentElement.scrollTop);
  if (document.body && document.body.scrollTop > 0) return Math.round(document.body.scrollTop);
  const mainEl = document.querySelector('main');
  if (mainEl && mainEl.scrollTop > 0) return Math.round(mainEl.scrollTop);
  return 0;
}

function applyScrollPositionImmediate(targetY = 0) {
  const y = Math.max(0, Math.round(Number(targetY) || 0));
  window.scrollTo(0, y);
  if (document.scrollingElement) document.scrollingElement.scrollTop = y;
  if (document.documentElement) document.documentElement.scrollTop = y;
  if (document.body) document.body.scrollTop = y;
  if (y === 0) {
    document.querySelectorAll('main, section, div, article, aside').forEach(el => {
      if (el.scrollTop > 0 && !el.closest('.modal-backdrop.open')) el.scrollTop = 0;
    });
    if (window.scrollY > 0 && document.body && typeof document.body.scrollIntoView === 'function') {
      document.body.scrollIntoView(true);
    }
  }
}

function setAppScrollTop(targetY = 0, lockDuringRestore = true) {
  const y = Math.max(0, Math.round(Number(targetY) || 0));
  if (lockDuringRestore) {
    isRestoringTabScroll = true;
    if (tabScrollUnlockTimer) clearTimeout(tabScrollUnlockTimer);
  }
  applyScrollPositionImmediate(y);
  requestAnimationFrame(() => {
    applyScrollPositionImmediate(y);
    requestAnimationFrame(() => applyScrollPositionImmediate(y));
  });
  setTimeout(() => applyScrollPositionImmediate(y), 50);
  setTimeout(() => applyScrollPositionImmediate(y), 160);
  if (lockDuringRestore) {
    tabScrollUnlockTimer = setTimeout(() => {
      isRestoringTabScroll = false;
      tabScrollUnlockTimer = null;
    }, 300);
  }
}

function getTimeStudioCardScrollTarget() {
  const studioCard = document.querySelector('#viewTime .pomodoro-studio-card');
  if (!studioCard) return 0;

  const toolbarEl = document.getElementById('mainToolbar');
  const headerEl = document.getElementById('appMainHeader') || document.querySelector('header');
  const bannerEl = document.getElementById('liveTrackingStickyBar');

  let stickyBottom = 0;
  if (toolbarEl && toolbarEl.getBoundingClientRect().height > 0) {
    stickyBottom = toolbarEl.getBoundingClientRect().bottom;
  } else {
    if (headerEl) stickyBottom += headerEl.getBoundingClientRect().height;
    if (bannerEl && bannerEl.classList.contains('active')) stickyBottom += bannerEl.getBoundingClientRect().height;
  }

  const cardDocTop = studioCard.getBoundingClientRect().top + getAppScrollTop();
  return Math.max(0, Math.round(cardDocTop - stickyBottom - 12));
}

function scrollToTimeStudioCard() {
  isRestoringTabScroll = true;
  if (tabScrollUnlockTimer) clearTimeout(tabScrollUnlockTimer);
  const alignNow = () => {
    const targetY = getTimeStudioCardScrollTarget();
    tabScrollPositions.time = targetY;
    applyScrollPositionImmediate(targetY);
  };
  alignNow();
  requestAnimationFrame(() => {
    alignNow();
    requestAnimationFrame(alignNow);
  });
  setTimeout(alignNow, 60);
  setTimeout(alignNow, 180);
  tabScrollUnlockTimer = setTimeout(() => {
    isRestoringTabScroll = false;
    tabScrollUnlockTimer = null;
  }, 300);
}

function scrollAppToTop() {
  if (currentTab && Object.prototype.hasOwnProperty.call(tabScrollPositions, currentTab)) {
    tabScrollPositions[currentTab] = 0;
  }
  setAppScrollTop(0, true);
}

async function initApp() {
  showLoading('Lade Semesterplan & Dokumente...');
  try {
    loadState();
    buildThemeMenuUI();

    const savedTheme = localStorage.getItem(THEME_KEY) || 'rose';
    changeTheme(savedTheme, false);

    const savedDeviceMode = localStorage.getItem('semesterplan_device_mode') ||
      (localStorage.getItem('semesterplan_iphone_view') === 'true' ? 'iphone' : 'desktop');
    setDevicePreviewMode(savedDeviceMode, false);

    populateFocusWeekDropdown();
    populateTimeWeekDropdown();
    populateDocsFilterDropdowns();

    selectCurrentCalendarWeek(false);
    selectCurrentWeekInTimeStudio(false);

    ensureCustomTimerStudioUI();
    ensureCheckboxAndTimeLayoutStyles();
    syncCustomTimerInputsFromState();
    updatePomodoroUI(false);
    updateCustomTimerUI(false);
    updateLiveClockDisplay();
    updateStickyOffsets();
    updateLiveTrackingBanner();
    startTaskTimerTicker();

    renderAll();

    if (typeof refreshDocsCache === 'function') {
      await refreshDocsCache();
      renderAll();
    }

    window.addEventListener('resize', () => {
      updateStickyOffsets();
      updateLiveTrackingBanner();
    });

    window.addEventListener('scroll', () => {
      if (isRestoringTabScroll) return;
      if (currentTab && Object.prototype.hasOwnProperty.call(tabScrollPositions, currentTab)) {
        tabScrollPositions[currentTab] = getAppScrollTop();
      }
    }, { passive: true });

    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        syncRunningTimersWithClock();
        updateLiveClockDisplay();
        updatePomodoroUI(true);
        updateCustomTimerUI(true);
        updateLiveTrackingBanner();
        if (currentTab === 'time' || currentTab === 'table' || currentTab === 'focus') renderAll();
      }
    });

    document.addEventListener('click', (e) => {
      const themeContainer = document.getElementById('themeDropdownContainer');
      const themeMenu = document.getElementById('themeMenu');
      if (themeContainer && themeMenu && !themeContainer.contains(e.target)) themeMenu.classList.add('hidden');
      if (!e.target.closest('.task-menu-wrapper')) closeAllTaskActionMenus();
      if (!e.target.closest('.doc-menu-wrapper') && typeof closeAllDocActionMenus === 'function') closeAllDocActionMenus();
    });
  } catch (err) {
    console.error('Fehler beim Starten der App:', err);
  } finally {
    forceHideLoading();
  }
}

function ensureCheckboxAndTimeLayoutStyles() {
  if (document.getElementById('customTaskCheckboxAndTimeStyles')) return;
  const style = document.createElement('style');
  style.id = 'customTaskCheckboxAndTimeStyles';
  const dm = ':is([data-theme="dark"],[data-theme="obsidian"],[data-theme="cosmos"],[data-theme="amethyst"],[data-theme="espresso"])';
  style.textContent = `
    html, body, #viewTime, #viewTable, #viewFocus, #viewDocs, #viewEmail { overflow-anchor: none !important; scroll-behavior: auto !important; }
    .task-item input.task-checkbox { width: 22px; height: 22px; min-width: 22px; min-height: 22px; cursor: pointer; accent-color: var(--primary, #C66A7A); margin-right: 6px; }
    .task-item, .task-item .task-main-row, .task-item .task-text { cursor: pointer; }
    .task-item.in-progress, .task-item.in-progress.task-overdue { background: #fef3c7 !important; border-left: 4px solid #f59e0b !important; border-color: #f59e0b !important; }
    .task-item.in-progress .task-text, .task-item.in-progress.task-overdue .task-text { color: #78350f !important; font-weight: 600; }
    .task-item.task-overdue:not(.in-progress) { background: #fee2e2 !important; border-left: 4px solid #dc2626 !important; border-color: #ef4444 !important; }
    .task-item.task-overdue:not(.in-progress) .task-text { color: #7f1d1d !important; font-weight: 600; }
    /* Sonderfarben AUSSCHLIESSLICH in der Zeiterfassungs-/Analyseansicht (#viewTime) */
    #viewTime .task-item.task-worked-ahead, #viewTime .ratio-row-ahead { background: #f3e8ff !important; border-left: 4px solid #7c3aed !important; border-color: rgba(124, 58, 237, 0.42) !important; }
    #viewTime .task-item.task-worked-ahead .task-text { color: #4c1d95 !important; font-weight: 600; }
    #viewTime .task-item.task-worked-behind, #viewTime .ratio-row-behind { background: #e0f2fe !important; border-left: 4px solid #0284c7 !important; border-color: rgba(2, 132, 199, 0.4) !important; }
    #viewTime .task-item.task-worked-behind .task-text { color: #0c4a6e !important; font-weight: 600; }
    #viewTime .ratio-row-ahead, #viewTime .ratio-row-behind { padding: 6px 8px; border-radius: 8px; border: 1px solid transparent; }
    .worked-ahead-tag, .worked-behind-tag { display: inline-flex; align-items: center; gap: 3px; padding: 1px 7px; border-radius: 999px; font-size: 0.69rem; font-weight: 700; white-space: nowrap; }
    .worked-ahead-tag { background: #ede9fe; border: 1px solid #c4b5fd; color: #6d28d9; }
    .worked-behind-tag { background: #e0f2fe; border: 1px solid #7dd3fc; color: #0369a1; }
    .mod-legend-rel-chip { display: inline-flex; align-items: center; padding: 0 5px; border-radius: 999px; font-size: 0.66rem; font-weight: 700; margin-left: 4px; }
    .mod-legend-rel-chip.ahead { background: #ede9fe; color: #6d28d9; border: 1px solid #c4b5fd; }
    .mod-legend-rel-chip.behind { background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; }
    .week-donuts-row { display: flex; align-items: center; justify-content: center; gap: 18px; flex-wrap: wrap; margin: 8px 0 4px 0; }
    .week-donut-box { display: flex; flex-direction: column; align-items: center; gap: 4px; }
    .week-donut-box.main .week-donut-svg { width: 176px; height: 176px; display: block; margin: 0; }
    .week-donut-box.sub { cursor: pointer; padding: 6px 8px; border-radius: 12px; transition: background 0.15s, transform 0.15s; }
    .week-donut-box.sub:hover { background: var(--primary-light, #fdf2f4); transform: translateY(-1px); }
    .week-donut-mini-svg { width: 112px; height: 112px; display: block; }
    .week-donut-mini-pct { font-size: 1.02rem; font-weight: 800; fill: var(--primary-dark, #8E3A49); }
    .week-donut-mini-sub { font-size: 0.56rem; font-weight: 700; fill: var(--text-muted, #6b7280); }
    .week-donut-caption { font-size: 0.72rem; font-weight: 700; color: var(--text-muted, #6b7280); }
    .week-mini-donut-legend { display: flex; flex-wrap: wrap; justify-content: center; gap: 6px 10px; font-size: 0.72rem; font-weight: 700; margin: 4px 0 8px 0; }
    .week-mini-legend-pill { display: inline-flex; align-items: center; gap: 4px; padding: 2px 7px; border-radius: 999px; background: var(--primary-light, #fdf2f4); color: var(--text-main); border: 1px solid var(--primary-border); }
    .week-mini-legend-pill.ahead { background: #f3e8ff; color: #6d28d9; border-color: #c4b5fd; }
    .week-mini-legend-pill.behind { background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; }
    .time-relation-legend { display: flex; gap: 8px; flex-wrap: wrap; font-size: 0.74rem; font-weight: 700; margin-bottom: 10px; align-items: center; }
    .time-relation-legend-item { display: inline-flex; align-items: center; gap: 5px; padding: 3px 9px; border-radius: 999px; }
    .time-relation-legend-item.ahead { background: #f3e8ff; color: #6d28d9; border: 1px solid #c4b5fd; }
    .time-relation-legend-item.behind { background: #e0f2fe; color: #0369a1; border: 1px solid #7dd3fc; }
    .ahead-behind-analysis-card { margin-top: 18px; padding: 16px; border: 1px solid var(--primary-border); border-radius: 12px; background: var(--card-bg, #fff); }
    .ahead-behind-stacked-bar { display: flex; width: 100%; height: 14px; border-radius: 999px; overflow: hidden; background: var(--primary-light, #fdf2f4); margin: 10px 0 8px 0; }
    .ahead-behind-stacked-seg { height: 100%; transition: width 0.25s ease; }
    .ahead-behind-summary-row { display: flex; flex-wrap: wrap; gap: 10px; font-size: 0.78rem; font-weight: 700; margin-bottom: 12px; color: var(--text-main); }
    .ahead-behind-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(280px, 1fr)); gap: 14px; }
    .ahead-behind-col { padding: 12px; border-radius: 10px; display: flex; flex-direction: column; gap: 8px; }
    .ahead-behind-col.ahead { background: rgba(124, 58, 237, 0.07); border: 1px solid rgba(124, 58, 237, 0.28); border-left: 4px solid #7c3aed; }
    .ahead-behind-col.behind { background: rgba(2, 132, 199, 0.07); border: 1px solid rgba(2, 132, 199, 0.28); border-left: 4px solid #0284c7; }
    .ahead-behind-col-header { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; font-weight: 800; font-size: 0.88rem; }
    .ahead-behind-col.ahead .ahead-behind-col-header { color: #5b21b6; }
    .ahead-behind-col.behind .ahead-behind-col-header { color: #075985; }
    .ahead-behind-mod-chips { display: flex; flex-wrap: wrap; gap: 5px; }
    .ahead-behind-mod-chip { font-size: 0.7rem; font-weight: 700; padding: 2px 7px; border-radius: 999px; background: var(--card-bg, #fff); border: 1px solid var(--primary-border); display: inline-flex; align-items: center; gap: 4px; }
    .ahead-behind-item-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 8px; background: var(--card-bg, #fff); border: 1px solid var(--primary-border); font-size: 0.79rem; cursor: pointer; }
    .ahead-behind-item-row:hover { border-color: var(--primary, #C66A7A); }
    .ahead-behind-semester-footer { margin-top: 12px; padding-top: 10px; border-top: 1px solid var(--primary-border); font-size: 0.78rem; color: var(--text-muted); display: flex; flex-wrap: wrap; justify-content: space-between; gap: 8px; }
    ${dm} .task-item.in-progress, ${dm} .task-item.in-progress.task-overdue { background: rgba(245, 158, 11, 0.24) !important; border-left-color: #fbbf24 !important; border-color: rgba(251, 191, 36, 0.55) !important; }
    ${dm} .task-item.in-progress .task-text, ${dm} .task-item.in-progress.task-overdue .task-text { color: #fde68a !important; }
    ${dm} .task-item.task-overdue:not(.in-progress) { background: rgba(239, 68, 68, 0.24) !important; border-left-color: #f87171 !important; border-color: rgba(248, 113, 113, 0.55) !important; }
    ${dm} .task-item.task-overdue:not(.in-progress) .task-text { color: #fecaca !important; }
    ${dm} #viewTime .task-item.task-worked-ahead, ${dm} #viewTime .ratio-row-ahead { background: rgba(139, 92, 246, 0.22) !important; border-left-color: #a78bfa !important; border-color: rgba(167, 139, 250, 0.5) !important; }
    ${dm} #viewTime .task-item.task-worked-ahead .task-text, ${dm} .ahead-behind-col.ahead .ahead-behind-col-header { color: #ede9fe !important; }
    ${dm} #viewTime .task-item.task-worked-behind, ${dm} #viewTime .ratio-row-behind { background: rgba(14, 165, 233, 0.22) !important; border-left-color: #38bdf8 !important; border-color: rgba(56, 189, 248, 0.5) !important; }
    ${dm} #viewTime .task-item.task-worked-behind .task-text, ${dm} .ahead-behind-col.behind .ahead-behind-col-header { color: #e0f2fe !important; }
    ${dm} .worked-ahead-tag, ${dm} .mod-legend-rel-chip.ahead, ${dm} .week-mini-legend-pill.ahead { background: rgba(139, 92, 246, 0.3); border-color: #a78bfa; color: #ede9fe; }
    ${dm} .worked-behind-tag, ${dm} .mod-legend-rel-chip.behind, ${dm} .week-mini-legend-pill.behind { background: rgba(14, 165, 233, 0.3); border-color: #38bdf8; color: #e0f2fe; }
    .time-edit-log-row { display: flex; justify-content: space-between; align-items: center; gap: 8px; padding: 6px 9px; border-radius: 7px; background: var(--primary-light, #fdf2f4); border: 1px solid var(--primary-border); font-size: 0.8rem; }
    .time-edit-log-row.active-edit { outline: 2px solid var(--primary, #C66A7A); }
    .time-studio-docs-panel {
      margin-top: 12px;
      padding: 12px 14px;
      border: 1px solid var(--primary-border);
      border-radius: 10px;
      background: var(--card-bg, #fff);
      display: flex;
      flex-direction: column;
      gap: 10px;
    }
    .time-studio-docs-section-title {
      font-size: 0.8rem;
      font-weight: 800;
      color: var(--primary-dark);
      margin-bottom: 4px;
    }
    .time-bar-card {
      padding: 12px 14px;
      border: 1px solid var(--primary-border);
      border-radius: 10px;
      background: var(--card-bg, #fff);
      margin-top: 12px;
    }
    .time-bar-header-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
      flex-wrap: wrap;
    }
    .day-nav-arrows {
      display: inline-flex;
      align-items: center;
      gap: 4px;
    }
    .day-nav-arrow-btn {
      border: 1px solid var(--primary-border);
      background: var(--primary-light, #fdf2f4);
      color: var(--primary-dark);
      border-radius: 6px;
      padding: 2px 7px;
      font-size: 0.76rem;
      font-weight: 700;
      cursor: pointer;
      line-height: 1.2;
    }
    .day-nav-arrow-btn:hover {
      background: var(--primary, #C66A7A);
      color: #fff;
    }
    .vertical-bar-chart {
      display: flex;
      align-items: flex-end;
      justify-content: flex-start;
      gap: 10px;
      height: 185px;
      padding: 12px 8px 6px 8px;
      border-bottom: 1px solid var(--primary-border);
      overflow-x: auto;
    }
    .vertical-bar-col {
      flex: 0 0 auto;
      min-width: 58px;
      height: 100%;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: flex-end;
      gap: 4px;
    }
    .vertical-bar-val {
      font-size: 0.7rem;
      font-weight: 700;
      color: var(--primary-dark);
      white-space: nowrap;
    }
    .vertical-bar-stack {
      width: 34px;
      display: flex;
      flex-direction: column-reverse;
      justify-content: flex-start;
      border-radius: 6px 6px 2px 2px;
      overflow: hidden;
      background: var(--primary-light, #fdf2f4);
      min-height: 6px;
      transition: height 0.2s ease;
    }
    .vertical-bar-seg {
      width: 100%;
      min-height: 4px;
    }
    .vertical-bar-axis-label {
      font-size: 0.7rem;
      font-weight: 700;
      color: var(--text-muted);
      text-align: center;
      white-space: nowrap;
      max-width: 84px;
      overflow: hidden;
      text-overflow: ellipsis;
    }
  `;
  document.head.appendChild(style);
}

function debouncedRenderAll() {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    renderAll();
  }, 160);
}

function updateStickyOffsets() {
  if (typeof updateStickyHeaderOffset === 'function') {
    updateStickyHeaderOffset();
  }
  const toolbarEl = document.getElementById('mainToolbar');
  if (toolbarEl) {
    const h = Math.max(46, Math.round(toolbarEl.getBoundingClientRect().height || 56));
    document.documentElement.style.setProperty('--toolbar-offset', `${h}px`);
  }
}

/* =========================================================
   ECHTZEIT-ABGLEICH FÜR HINTERGRUND-TABS
   ========================================================= */
function syncRunningTimersWithClock() {
  const now = Date.now();

  if (customTimerState.active && !customTimerState.paused && (customTimerState.running || customTimerState.expired)) {
    const deltaSec = Math.floor((now - (customTimerState.lastTickAt || now)) / 1000);
    if (deltaSec >= 1) {
      customTimerState.lastTickAt += deltaSec * 1000;

      if (activeTaskTimer && trackingMode === 'custom_timer') {
        const tItem = appState?.weeks?.[activeTaskTimer.weekIdx]?.cells?.[activeTaskTimer.shortName]?.[activeTaskTimer.itemIdx];
        if (tItem) {
          addSecondsToTask(tItem, deltaSec, activeTaskTimer.weekIdx, new Date(now));
          markTaskStartedIfOpen(tItem);
          activeTaskTimer.startedAt = now;
        }
      }

      if (customTimerState.running) {
        if (customTimerState.remainingSec > deltaSec) {
          customTimerState.remainingSec -= deltaSec;
        } else {
          const overflow = deltaSec - customTimerState.remainingSec;
          customTimerState.remainingSec = 0;
          customTimerState.running = false;
          customTimerState.expired = true;
          customTimerState.overtimeSec = (customTimerState.overtimeSec || 0) + overflow;
          if (activeTaskTimer) {
            showToast('⏰ Timer abgelaufen – Zeiterfassung für die Aufgabe läuft weiter, bis du bestätigst!');
          } else {
            showToast('⏰ Eigener Timer ist abgelaufen!');
          }
        }
      } else if (customTimerState.expired) {
        customTimerState.overtimeSec = (customTimerState.overtimeSec || 0) + deltaSec;
      }
    }
  }

  if (pomodoroState.running) {
    const deltaSec = Math.floor((now - (pomodoroState.lastTickAt || now)) / 1000);
    if (deltaSec >= 1) {
      pomodoroState.lastTickAt += deltaSec * 1000;

      if (pomodoroState.mode === 'focus' && activeTaskTimer && trackingMode === 'pomodoro') {
        const appliedSec = Math.min(deltaSec, pomodoroState.remainingSec);
        const tItem = appState?.weeks?.[activeTaskTimer.weekIdx]?.cells?.[activeTaskTimer.shortName]?.[activeTaskTimer.itemIdx];
        if (tItem && appliedSec > 0) {
          addSecondsToTask(tItem, appliedSec, activeTaskTimer.weekIdx, new Date(now));
          markTaskStartedIfOpen(tItem);
          activeTaskTimer.startedAt = now;
        }
      }

      pomodoroState.remainingSec = Math.max(0, pomodoroState.remainingSec - deltaSec);
      if (pomodoroState.remainingSec === 0) {
        const finishedMode = pomodoroState.mode;
        pausePomodoroTimer(false);
        if (finishedMode === 'focus') {
          pomodoroState.cycleCount += 1;
          setPomodoroMode('shortBreak');
          showToast(`Fokus-Runde fertig · Jetzt Zyklus #${pomodoroState.cycleCount} (Kurze Pause).`);
        } else {
          setPomodoroMode('focus');
          showToast(`Pause vorbei · Bereit für Zyklus #${pomodoroState.cycleCount}.`);
        }
        saveState();
      }
    }
  }
}

/* =========================================================
   GERÄTE-VARIANTE (DESKTOP / IPHONE / IPAD)
   ========================================================= */
function setDevicePreviewMode(mode, showFeedback = true) {
  const valid = ['desktop', 'iphone', 'ipad'].includes(mode) ? mode : 'desktop';
  devicePreviewMode = valid;
  localStorage.setItem('semesterplan_device_mode', valid);
  localStorage.setItem('semesterplan_iphone_view', valid !== 'desktop' ? 'true' : 'false');

  document.body.classList.toggle('iphone-view-mode', valid !== 'desktop');
  document.body.classList.toggle('ipad-device-mode', valid === 'ipad');
  if (valid === 'desktop') {
    document.body.classList.remove('landscape-mode');
  }

  const sel = document.getElementById('deviceVariantSelect');
  if (sel) sel.value = valid;

  if (typeof updateIphoneBtnState === 'function') updateIphoneBtnState();
  updateStickyOffsets();
  updateLiveTrackingBanner();

  if (showFeedback) {
    const labelMap = {
      desktop: '🖥️ Desktop-Variante aktiv',
      iphone: '📱 iPhone-Variante aktiv',
      ipad: '💻 iPad-Variante aktiv'
    };
    showToast(labelMap[valid]);
  }
}

function cycleDevicePreviewMode() {
  const order = ['desktop', 'iphone', 'ipad'];
  const next = order[(order.indexOf(devicePreviewMode) + 1) % order.length];
  setDevicePreviewMode(next, true);
}

/* =========================================================
   MODULFARBEN (DEUTLICHERE UNTERSCHEIDUNG JE FARBSCHEMA) & NUANCEN
   ========================================================= */
function getModuleBaseColor(modIndex) {
  const varName = `--mod-${(modIndex % 5) + 1}`;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || '#C66A7A';
  const shiftMap = [-24, 14, -40, 28, -8];
  const shift = shiftMap[modIndex % shiftMap.length];
  return adjustHexColor(raw, shift);
}

function classifyTaskType(taskText) {
  const t = String(taskText || '').toLowerCase();
  if (/(testat|selfassessment|praktikum|klausur)/i.test(t)) return 'testat';
  if (/(übung|\büb\b|hörsaalübung|\bhsü\b|aufgabensammlung)/i.test(t)) return 'uebung';
  if (/(vorlesung|\bv\d+|\ble\s*\d+|\b2-\d{2})/i.test(t)) return 'vorlesung';
  return 'sonstige';
}

function getTaskTypeNuanceLabel(typeKey) {
  if (typeKey === 'vorlesung') return 'Vorlesung';
  if (typeKey === 'uebung') return 'Übung / HSÜ';
  if (typeKey === 'testat') return 'Testat / Test';
  return 'Sonstige';
}

function adjustHexColor(hex, percent) {
  const clean = String(hex || '').replace('#', '');
  if (clean.length !== 6) return hex || '#C66A7A';
  const num = parseInt(clean, 16);
  const amt = Math.round(2.55 * percent);
  const r = Math.min(255, Math.max(0, (num >> 16) + amt));
  const g = Math.min(255, Math.max(0, ((num >> 8) & 0x00FF) + amt));
  const b = Math.min(255, Math.max(0, (num & 0x0000FF) + amt));
  return `#${((1 << 24) + (r << 16) + (g << 8) + b).toString(16).slice(1)}`;
}

function getNuancedTaskColor(baseHex, typeKey) {
  if (typeKey === 'vorlesung') return baseHex;
  if (typeKey === 'uebung') return adjustHexColor(baseHex, 20);
  if (typeKey === 'testat') return adjustHexColor(baseHex, -20);
  return adjustHexColor(baseHex, 34);
}

/* =========================================================
   DIGITALE HH:MM-UHR, LIVE-BANNER, ZEITERFASSUNG, POMODORO & EIGENER TIMER
   ========================================================= */
function updateLiveClockDisplay() {
  const now = new Date();
  const hrs = String(now.getHours()).padStart(2, '0');
  const mins = String(now.getMinutes()).padStart(2, '0');
  const hmEl = document.getElementById('digitalHoursMinutesDisplay');
  if (hmEl) hmEl.textContent = `${hrs}:${mins}`;
}

function formatClockMMSS(totalSec) {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const mins = String(Math.floor(safe / 60)).padStart(2, '0');
  const secs = String(safe % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function parseTaskKey(taskKey) {
  if (!taskKey || typeof taskKey !== 'string') return null;
  const parts = taskKey.split('::');
  if (parts.length !== 3) return null;
  const wIdx = parseInt(parts[0], 10);
  const sName = parts[1];
  const iIdx = parseInt(parts[2], 10);
  if (isNaN(wIdx) || !sName || isNaN(iIdx)) return null;
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return null;
  return { weekIdx: wIdx, shortName: sName, itemIdx: iIdx, item };
}

function getTaskLabelByKey(taskKey, fallbackText = 'Keine Aufgabe (läuft frei)') {
  const resolved = parseTaskKey(taskKey);
  if (!resolved) return fallbackText;
  const wkShort = appState.weeks[resolved.weekIdx].weekLabel.split('\n')[0].trim();
  const cleanTxt = stripModuleBracketsFromText(resolved.item.text, resolved.shortName);
  return `📌 ${resolved.shortName} (${wkShort}): ${cleanTxt}`;
}

function updateLiveTrackingBanner() {
  updateStickyOffsets();
  const bar = document.getElementById('liveTrackingStickyBar');
  const statusEl = document.getElementById('liveTrackingStatusText');
  const taskEl = document.getElementById('liveTrackingTaskName');
  if (!bar) return;

  const isRunning = Boolean(activeTaskTimer) || Boolean(pomodoroState.running) || Boolean(customTimerState.active);
  if (!isRunning) {
    bar.classList.remove('active');
    document.documentElement.style.setProperty('--live-banner-offset', '0px');
    updateStickyOffsets();
    return;
  }

  bar.classList.add('active');
  const bannerH = Math.max(40, Math.round(bar.getBoundingClientRect().height || 44));
  document.documentElement.style.setProperty('--live-banner-offset', `${bannerH}px`);
  updateStickyOffsets();

  if (customTimerState.active) {
    const stateLabel = customTimerState.paused
      ? `Pausiert (${formatClockMMSS(customTimerState.remainingSec)})`
      : (customTimerState.expired
        ? `Überzeit +${formatClockMMSS(customTimerState.overtimeSec)} (Aufgabe läuft weiter)`
        : `Restzeit ${formatClockMMSS(customTimerState.remainingSec)}`);
    const resolvedTask = parseTaskKey(customTimerState.linkedTaskKey);
    if (resolvedTask) {
      const cleanTxt = stripModuleBracketsFromText(resolvedTask.item.text, resolvedTask.shortName);
      const sec = getTaskElapsedSeconds(resolvedTask.item, resolvedTask.weekIdx, resolvedTask.shortName, resolvedTask.itemIdx);
      if (statusEl) statusEl.textContent = `⏳ Eigener Timer · ${stateLabel} · Aufgabe: ${formatDurationHM(sec)}`;
      if (taskEl) taskEl.textContent = `${resolvedTask.shortName}: ${cleanTxt}`;
    } else {
      if (statusEl) statusEl.textContent = `⏳ Eigener Timer · ${stateLabel}`;
      if (taskEl) taskEl.textContent = 'Ohne Aufgabe aktiv';
    }
    return;
  }

  const m = String(Math.floor(pomodoroState.remainingSec / 60)).padStart(2, '0');
  const s = String(pomodoroState.remainingSec % 60).padStart(2, '0');

  if (activeTaskTimer) {
    const { weekIdx, shortName, itemIdx } = activeTaskTimer;
    const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
    const cleanTxt = item ? stripModuleBracketsFromText(item.text, shortName) : '';
    const sec = item ? getTaskElapsedSeconds(item, weekIdx, shortName, itemIdx) : 0;
    const pomoPart = pomodoroState.running ? ` · 🍅 ${m}:${s} (Zyklus #${pomodoroState.cycleCount})` : '';
    if (statusEl) statusEl.textContent = `⏱️ Arbeitszeit: ${formatDurationHM(sec)}${pomoPart}`;
    if (taskEl) taskEl.textContent = `${shortName}: ${cleanTxt}`;
  } else {
    const modeLabel = pomodoroState.mode === 'focus' ? '🍅 Pomodoro Fokus' : '☕ Pomodoro Pause';
    if (statusEl) statusEl.textContent = `${modeLabel} · ${m}:${s} · Zyklus #${pomodoroState.cycleCount}`;
    if (taskEl) taskEl.textContent = getLinkedTaskDisplayText();
  }
}

function updateLiveTaskTimeBadgesInPlace() {
  if (!activeTaskTimer || !appState?.weeks) return;
  const { weekIdx, shortName, itemIdx } = activeTaskTimer;
  const item = appState.weeks[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;
  const totalSec = getTaskElapsedSeconds(item, weekIdx, shortName, itemIdx);
  const key = `${weekIdx}::${shortName}::${itemIdx}`;
  document.querySelectorAll('[data-live-task-time]').forEach(el => {
    if (el.getAttribute('data-live-task-time') === key) {
      el.textContent = `⏱️ ${formatDurationHM(totalSec)}`;
    }
  });
  const timeSel = document.getElementById('timeWeekSelect');
  if (timeSel) {
    const selWeekIdx = parseInt(timeSel.value, 10) || 0;
    const wkSec = getTaskSecondsInWeek(item, weekIdx, selWeekIdx, shortName, itemIdx).totalSec;
    document.querySelectorAll('[data-live-week-time]').forEach(el => {
      if (el.getAttribute('data-live-week-time') === key) {
        el.textContent = `⏱️ ${formatDurationHM(wkSec)}`;
      }
    });
  }
}

function startTaskTimerTicker() {
  if (taskTimerTickerId) clearInterval(taskTimerTickerId);
  updateLiveClockDisplay();
  updateLiveTrackingBanner();
  taskTimerTickerId = setInterval(() => {
    syncRunningTimersWithClock();
    updateLiveClockDisplay();
    updateLiveTrackingBanner();
    if (activeTaskTimer || pomodoroState.running || customTimerState.active) {
      updatePomodoroUI(true);
      updateCustomTimerUI(true);
      updateLiveTaskTimeBadgesInPlace();
    }
  }, 1000);
}

function getTaskElapsedSeconds(item, weekIdx, shortName, itemIdx) {
  let sec = Number(item?.elapsedSec) || 0;
  if (
    activeTaskTimer &&
    trackingMode === 'stopwatch' &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx
  ) {
    sec += Math.floor((Date.now() - activeTaskTimer.startedAt) / 1000);
  }
  return Math.max(0, sec);
}

function commitActiveTaskTimerElapsed() {
  if (!activeTaskTimer) return 0;
  const { weekIdx, shortName, itemIdx, startedAt } = activeTaskTimer;
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  const elapsed = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (item && trackingMode === 'stopwatch' && elapsed > 0) addSecondsToTask(item, elapsed, weekIdx, new Date());
  activeTaskTimer.startedAt = Date.now();
  return elapsed;
}

function markTaskStartedIfOpen(item) {
  if (item && !item.done) {
    item.inProgress = true;
  }
}

/* =========================================================
   AUFGABENZEIT-MODAL (MIT DATUM & TAGESPROTOKOLL-LISTE)
   ========================================================= */
function ensureEditTaskTimeModalExists() {
  let modalEl = document.getElementById('editTaskTimeModal');
  if (!modalEl) {
    document.body.insertAdjacentHTML('beforeend', `
      <div class="modal-backdrop" id="editTaskTimeModal">
        <div class="modal">
          <div class="modal-header">
            <h3>✏️⏱️ Aufgabenzeit bearbeiten</h3>
            <button type="button" class="modal-close" onclick="hideEditTaskTimeModalDialog()">&times;</button>
          </div>
          <div class="modal-body">
            <input type="hidden" id="timeEditWeekIdx" value="">
            <input type="hidden" id="timeEditShortName" value="">
            <input type="hidden" id="timeEditItemIdx" value="">
            <input type="hidden" id="timeEditOrigDate" value="">
            <p id="timeEditTaskLabel" style="font-weight:700; margin-bottom:12px; color:var(--primary-dark);"></p>
            <div style="display:flex; gap:10px; flex-wrap:wrap; align-items:flex-end;">
              <label style="display:flex; flex-direction:column; gap:4px; font-size:0.82rem; font-weight:700;">Datum (Lernzeit-Tag)<input type="date" id="timeEditDateInput" class="select-box" style="width:155px;"></label>
              <label style="display:flex; flex-direction:column; gap:4px; font-size:0.82rem; font-weight:700;">Stunden<input type="number" id="timeEditHoursInput" min="0" max="999" class="select-box" style="width:82px;"></label>
              <label style="display:flex; flex-direction:column; gap:4px; font-size:0.82rem; font-weight:700;">Minuten<input type="number" id="timeEditMinutesInput" min="0" max="59" class="select-box" style="width:82px;"></label>
              <label style="display:flex; flex-direction:column; gap:4px; font-size:0.82rem; font-weight:700;">Sekunden<input type="number" id="timeEditSecondsInput" min="0" max="59" class="select-box" style="width:82px;"></label>
            </div>
            <div id="timeEditLogsSection" style="margin-top:14px;">
              <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px; flex-wrap:wrap;">
                <span style="font-size:0.8rem; font-weight:700; color:var(--primary-dark);">📅 Verbuchte Tage für diese Aufgabe:</span>
                <button type="button" class="btn btn-outline btn-sm" onclick="prepareNewDateLogInEditModal()">➕ Weiteren Tag eintragen</button>
              </div>
              <div id="timeEditLogsList" style="display:flex; flex-direction:column; gap:6px; max-height:170px; overflow-y:auto;"></div>
            </div>
          </div>
          <div class="modal-footer">
            <button type="button" class="btn btn-danger-outline" style="margin-right:auto;" onclick="resetEditedTaskTimeToZero()">↺ Komplett auf 0</button>
            <button type="button" class="btn btn-outline" onclick="hideEditTaskTimeModalDialog()">Abbrechen</button>
            <button type="button" class="btn btn-primary" onclick="saveEditedTaskTime()">💾 Zeit speichern</button>
          </div>
        </div>
      </div>
    `);
    modalEl = document.getElementById('editTaskTimeModal');
  }

  if (modalEl && !document.getElementById('timeEditOrigDate')) {
    const inp = document.createElement('input');
    inp.type = 'hidden';
    inp.id = 'timeEditOrigDate';
    modalEl.querySelector('.modal-body')?.appendChild(inp);
  }
  if (modalEl && !document.getElementById('timeEditDateInput')) {
    const hoursLbl = document.getElementById('timeEditHoursInput')?.closest('label');
    if (hoursLbl?.parentElement) {
      const dateLbl = document.createElement('label');
      dateLbl.style.cssText = 'display:flex; flex-direction:column; gap:4px; font-size:0.82rem; font-weight:700;';
      dateLbl.innerHTML = 'Datum (Lernzeit-Tag)<input type="date" id="timeEditDateInput" class="select-box" style="width:155px;">';
      hoursLbl.parentElement.insertBefore(dateLbl, hoursLbl);
    }
  }
  if (modalEl && !document.getElementById('timeEditLogsList')) {
    const secDiv = document.createElement('div');
    secDiv.id = 'timeEditLogsSection';
    secDiv.style.marginTop = '14px';
    secDiv.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:6px; flex-wrap:wrap;">
        <span style="font-size:0.8rem; font-weight:700; color:var(--primary-dark);">📅 Verbuchte Tage für diese Aufgabe:</span>
        <button type="button" class="btn btn-outline btn-sm" onclick="prepareNewDateLogInEditModal()">➕ Weiteren Tag eintragen</button>
      </div>
      <div id="timeEditLogsList" style="display:flex; flex-direction:column; gap:6px; max-height:170px; overflow-y:auto;"></div>
    `;
    modalEl.querySelector('.modal-body')?.appendChild(secDiv);
  }
}

function showEditTaskTimeModalDialog() {
  const el = document.getElementById('editTaskTimeModal');
  if (el) {
    el.classList.remove('hidden');
    el.classList.add('open');
    el.style.removeProperty('display');
    el.style.removeProperty('opacity');
    el.style.removeProperty('pointer-events');
    el.style.display = 'flex';
  }
  try {
    if (typeof openModal === 'function') {
      openModal('editTaskTimeModal');
    }
  } catch (e) {
    console.warn('openModal Hinweis:', e);
  }
}

function forceCloseEditTaskTimeModal() {
  try {
    if (typeof closeModal === 'function') {
      closeModal('editTaskTimeModal');
    }
  } catch (e) {
    console.warn('closeModal Hinweis:', e);
  }
  const el = document.getElementById('editTaskTimeModal');
  if (el) {
    el.classList.remove('open', 'active', 'show', 'visible');
    el.classList.add('hidden');
    el.style.setProperty('display', 'none', 'important');
    el.style.setProperty('opacity', '0', 'important');
    el.style.setProperty('pointer-events', 'none', 'important');
  }
}

function hideEditTaskTimeModalDialog() {
  forceCloseEditTaskTimeModal();
}

function renderTimeEditModalLogsList(wIdx, sName, iIdx, activeIsoDate = '') {
  const listEl = document.getElementById('timeEditLogsList');
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!listEl || !item) return;

  const entries = Object.entries(getTaskEffectiveTimeLogs(item, wIdx, sName, iIdx, false)).sort((a, b) => a[0].localeCompare(b[0]));
  if (entries.length === 0) {
    listEl.innerHTML = `<div style="font-size:0.78rem; color:var(--text-muted);">Noch keine Lernzeit verbucht.</div>`;
    return;
  }

  listEl.innerHTML = entries.map(([isoDay, sec]) => {
    const logWkIdx = findWeekIndexByDate(new Date(`${isoDay}T12:00:00`));
    const wkTag = logWkIdx !== -1 ? ` (${getWeekShortName(logWkIdx)})` : '';
    const relTag = (logWkIdx !== -1 && logWkIdx < wIdx)
      ? ` <span class="worked-ahead-tag">⚡ Vorgearbeitet</span>`
      : ((logWkIdx !== -1 && logWkIdx > wIdx) ? ` <span class="worked-behind-tag">↩️ Nachgearbeitet</span>` : '');
    const activeCls = isoDay === activeIsoDate ? ' active-edit' : '';
    return `
      <div class="time-edit-log-row${activeCls}">
        <span><strong>${escapeHtml(formatIsoDateDE(isoDay))}</strong>${escapeHtml(wkTag)} · ${formatDurationHM(sec)}${relTag}</span>
        <span style="display:inline-flex; gap:4px;">
          <button type="button" class="btn btn-outline btn-sm" onclick="loadDateLogIntoEditModal('${escapeAttr(isoDay)}')">✏️</button>
          <button type="button" class="btn btn-danger-outline btn-sm" onclick="deleteDateLogFromEditModal('${escapeAttr(isoDay)}')">🗑️</button>
        </span>
      </div>
    `;
  }).join('');
}

function loadDateLogIntoEditModal(isoDay) {
  const wIdx = parseInt(document.getElementById('timeEditWeekIdx')?.value || '-1', 10);
  const sName = document.getElementById('timeEditShortName')?.value || '';
  const iIdx = parseInt(document.getElementById('timeEditItemIdx')?.value || '-1', 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return;

  const sec = Math.max(0, Math.floor(Number(getTaskEffectiveTimeLogs(item, wIdx, sName, iIdx, false)[isoDay]) || 0));
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
  setVal('timeEditOrigDate', isoDay);
  setVal('timeEditDateInput', isoDay);
  setVal('timeEditHoursInput', Math.floor(sec / 3600));
  setVal('timeEditMinutesInput', Math.floor((sec % 3600) / 60));
  setVal('timeEditSecondsInput', sec % 60);
  renderTimeEditModalLogsList(wIdx, sName, iIdx, isoDay);
}

function prepareNewDateLogInEditModal() {
  const wIdx = parseInt(document.getElementById('timeEditWeekIdx')?.value || '-1', 10);
  const sName = document.getElementById('timeEditShortName')?.value || '';
  const iIdx = parseInt(document.getElementById('timeEditItemIdx')?.value || '-1', 10);
  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v); };
  setVal('timeEditOrigDate', '');
  setVal('timeEditDateInput', getLocalIsoDate(new Date()));
  setVal('timeEditHoursInput', '0');
  setVal('timeEditMinutesInput', '0');
  setVal('timeEditSecondsInput', '0');
  renderTimeEditModalLogsList(wIdx, sName, iIdx, '');
}

function deleteDateLogFromEditModal(isoDay) {
  const wIdx = parseInt(document.getElementById('timeEditWeekIdx')?.value || '-1', 10);
  const sName = document.getElementById('timeEditShortName')?.value || '';
  const iIdx = parseInt(document.getElementById('timeEditItemIdx')?.value || '-1', 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return;

  materializeTaskTimeLogs(item, wIdx);
  delete item.timeLogs[isoDay];
  syncTaskElapsedFromLogs(item);
  saveState();
  renderAll();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();

  const keys = Object.keys(item.timeLogs).sort();
  if (keys.length > 0) loadDateLogIntoEditModal(keys[keys.length - 1]);
  else prepareNewDateLogInEditModal();
  showToast(`🗑️ Eintrag vom ${formatIsoDateDE(isoDay)} entfernt.`);
}

function openEditTaskTimeModal(weekIdx, shortName, itemIdx, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  ensureEditTaskTimeModalExists();
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  if (typeof syncRunningTimersWithClock === 'function') syncRunningTimersWithClock();
  if (
    activeTaskTimer &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx &&
    typeof commitActiveTaskTimerElapsed === 'function'
  ) {
    commitActiveTaskTimerElapsed();
  }

  const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = String(v ?? ''); };
  const setText = (id, t) => { const el = document.getElementById(id); if (el) el.textContent = String(t ?? ''); };

  setVal('timeEditWeekIdx', weekIdx);
  setVal('timeEditShortName', shortName);
  setVal('timeEditItemIdx', itemIdx);
  setText(
    'timeEditTaskLabel',
    `${shortName} (${getWeekShortName(weekIdx)}): ${stripModuleBracketsFromText(item.text, shortName)}`
  );

  const allDates = Object.keys(getTaskEffectiveTimeLogs(item, weekIdx, shortName, itemIdx, false)).sort();
  let targetIso = '';
  if (currentTab === 'time') {
    const selWkIdx = parseInt(document.getElementById('timeWeekSelect')?.value || '0', 10) || 0;
    const range = getWeekDateRangeIso(selWkIdx);
    if (range) {
      const inWk = allDates.filter(d => d >= range.monIso && d <= range.sunIso);
      if (inWk.length > 0) targetIso = inWk[inWk.length - 1];
    }
  }
  if (!targetIso && allDates.length > 0) targetIso = allDates[allDates.length - 1];

  if (targetIso && typeof loadDateLogIntoEditModal === 'function') {
    loadDateLogIntoEditModal(targetIso);
  } else if (typeof prepareNewDateLogInEditModal === 'function') {
    prepareNewDateLogInEditModal();
  } else {
    const totalSec = getTaskElapsedSeconds(item, weekIdx, shortName, itemIdx);
    setVal('timeEditHoursInput', Math.floor(totalSec / 3600));
    setVal('timeEditMinutesInput', Math.floor((totalSec % 3600) / 60));
    setVal('timeEditSecondsInput', totalSec % 60);
  }

  showEditTaskTimeModalDialog();
}

function saveEditedTaskTime() {
  const wIdx = parseInt(document.getElementById('timeEditWeekIdx')?.value || '-1', 10);
  const sName = document.getElementById('timeEditShortName')?.value || '';
  const iIdx = parseInt(document.getElementById('timeEditItemIdx')?.value || '-1', 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) {
    forceCloseEditTaskTimeModal();
    return;
  }

  const hrs = Math.max(0, parseInt(document.getElementById('timeEditHoursInput')?.value || '0', 10) || 0);
  const mins = Math.max(0, Math.min(59, parseInt(document.getElementById('timeEditMinutesInput')?.value || '0', 10) || 0));
  const secs = Math.max(0, Math.min(59, parseInt(document.getElementById('timeEditSecondsInput')?.value || '0', 10) || 0));
  const newSec = hrs * 3600 + mins * 60 + secs;

  const origIso = (document.getElementById('timeEditOrigDate')?.value || '').trim();
  const dateEl = document.getElementById('timeEditDateInput') || document.querySelector('#editTaskTimeModal input[type="date"]');
  const chosenIso = (dateEl?.value || '').trim() || origIso || getTaskFallbackDateIso(item, wIdx);

  try {
    materializeTaskTimeLogs(item, wIdx);
    if (origIso && origIso !== chosenIso && item.timeLogs[origIso]) {
      delete item.timeLogs[origIso];
    }
    if (newSec > 0) item.timeLogs[chosenIso] = newSec;
    else delete item.timeLogs[chosenIso];

    syncTaskElapsedFromLogs(item);
    if (item.elapsedSec > 0 && !item.done) item.inProgress = true;
    if (
      activeTaskTimer &&
      activeTaskTimer.weekIdx === wIdx &&
      activeTaskTimer.shortName === sName &&
      activeTaskTimer.itemIdx === iIdx
    ) {
      activeTaskTimer.startedAt = Date.now();
    }

    saveState();
    renderAll();
    updatePomodoroUI(false);
    updateCustomTimerUI(false);
    updateLiveTrackingBanner();
    showToast(`⏱️ Zeit für ${formatIsoDateDE(chosenIso)} gespeichert (Gesamt: ${formatDurationHM(item.elapsedSec)})`);
  } catch (err) {
    console.error('Fehler beim Speichern der Aufgabenzeit:', err);
  } finally {
    forceCloseEditTaskTimeModal();
  }
}

function resetEditedTaskTimeToZero() {
  const wIdx = parseInt(document.getElementById('timeEditWeekIdx')?.value || '-1', 10);
  const sName = document.getElementById('timeEditShortName')?.value || '';
  const iIdx = parseInt(document.getElementById('timeEditItemIdx')?.value || '-1', 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) {
    forceCloseEditTaskTimeModal();
    return;
  }

  try {
    if (
      activeTaskTimer &&
      activeTaskTimer.weekIdx === wIdx &&
      activeTaskTimer.shortName === sName &&
      activeTaskTimer.itemIdx === iIdx
    ) {
      activeTaskTimer = null;
    }

    item.timeLogs = {};
    item.elapsedSec = 0;

    saveState();
    renderAll();
    updatePomodoroUI(false);
    updateCustomTimerUI(false);
    updateLiveTrackingBanner();
    showToast('↺ Aufgabenzeit komplett auf 0 zurückgesetzt.');
  } catch (err) {
    console.error('Fehler beim Zurücksetzen der Aufgabenzeit:', err);
  } finally {
    forceCloseEditTaskTimeModal();
  }
}

function resetSingleTaskTime(weekIdx, shortName, itemIdx, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  const selWkIdx = parseInt(document.getElementById('timeWeekSelect')?.value || '0', 10) || 0;
  if (currentTab === 'time') {
    const range = getWeekDateRangeIso(selWkIdx);
    if (range) {
      if (
        activeTaskTimer &&
        activeTaskTimer.weekIdx === weekIdx &&
        activeTaskTimer.shortName === shortName &&
        activeTaskTimer.itemIdx === itemIdx
      ) {
        const todayIso = getLocalIsoDate(new Date());
        if (todayIso >= range.monIso && todayIso <= range.sunIso) activeTaskTimer = null;
      }
      materializeTaskTimeLogs(item, weekIdx);
      for (const isoDay of Object.keys(item.timeLogs)) {
        if (isoDay >= range.monIso && isoDay <= range.sunIso) delete item.timeLogs[isoDay];
      }
      syncTaskElapsedFromLogs(item);
      saveState();
      renderAll();
      updateLiveTrackingBanner();
      showToast(`↺ Zeit in ${getWeekShortName(selWkIdx)} für diese Aufgabe auf 0 gesetzt.`);
      return;
    }
  }

  if (
    activeTaskTimer &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx
  ) {
    activeTaskTimer = null;
  }
  item.timeLogs = {};
  item.elapsedSec = 0;
  saveState();
  renderAll();
  updateLiveTrackingBanner();
  showToast('↺ Aufgaben-Zeiterfassung auf 0 zurückgesetzt.');
}

function resetAllWeekTimes() {
  const selWkIdx = parseInt(document.getElementById('timeWeekSelect')?.value || '0', 10) || 0;
  const range = getWeekDateRangeIso(selWkIdx);
  if (!range) return;

  if (activeTaskTimer) {
    const todayIso = getLocalIsoDate(new Date());
    if (todayIso >= range.monIso && todayIso <= range.sunIso) activeTaskTimer = null;
  }

  appState.weeks.forEach((w, wIdx) => {
    appState.modules.forEach(mod => {
      const items = w.cells?.[mod.shortName] || [];
      items.forEach(it => {
        if (!it || (!(it.elapsedSec > 0) && !it.timeLogs)) return;
        materializeTaskTimeLogs(it, wIdx);
        let changed = false;
        for (const isoDay of Object.keys(it.timeLogs)) {
          if (isoDay >= range.monIso && isoDay <= range.sunIso) {
            delete it.timeLogs[isoDay];
            changed = true;
          }
        }
        if (changed) syncTaskElapsedFromLogs(it);
      });
    });
  });

  saveState();
  renderAll();
  updateLiveTrackingBanner();
  showToast(`↺ Alle Zeiten in ${getWeekShortName(selWkIdx)} wurden auf 0 zurückgesetzt.`);
}

/* =========================================================
   TAG- & WOCHEN-NAVIGATION PER PFEIL (EINZELKLICK = 1 TAG, DOPPELKLICK = 1 WOCHE)
   ========================================================= */
function stepWeekByArrow(weekDelta, toastPrefix = 'Woche gewechselt') {
  const select = document.getElementById('timeWeekSelect');
  if (!select || !Array.isArray(appState?.weeks) || appState.weeks.length === 0) return;
  const currentIdx = parseInt(select.value, 10) || 0;
  const nextIdx = Math.max(0, Math.min(appState.weeks.length - 1, currentIdx + weekDelta));
  if (nextIdx === currentIdx) {
    showToast(weekDelta < 0 ? 'Bereits in der ersten Woche.' : 'Bereits in der letzten Woche.');
    return;
  }
  select.value = String(nextIdx);
  renderTimeStudioView();
  const wkOneLine = appState.weeks[nextIdx].weekLabel.replace(/\n/g, ' ');
  showToast(`${toastPrefix}: ${wkOneLine}`);
}

function handleDayNavArrowClick(direction, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const now = Date.now();
  const isFastDoubleClick = (now - lastDayArrowClickTime) <= 320 && lastDayArrowClickDir === direction;
  lastDayArrowClickTime = now;
  lastDayArrowClickDir = direction;

  if (dayArrowSingleClickTimer) {
    clearTimeout(dayArrowSingleClickTimer);
    dayArrowSingleClickTimer = null;
  }

  if (isFastDoubleClick) {
    stepWeekByArrow(direction, direction < 0 ? '⏮️ 1 Woche zurück' : '⏭️ 1 Woche vor');
    lastDayArrowClickTime = 0;
    lastDayArrowClickDir = 0;
    return;
  }

  dayArrowSingleClickTimer = setTimeout(() => {
    stepWeekByArrow(direction, direction < 0 ? '◀ 1 Tag zurück' : '▶ 1 Tag vor');
    dayArrowSingleClickTimer = null;
  }, 220);
}

/* =========================================================
   VON POMODORO UNABHÄNGIGER TIMER & DOKUMENT-PANEL IM ZEITSTUDIO
   ========================================================= */
function ensureCustomTimerStudioUI() {
  const studioCard = document.querySelector('#viewTime .pomodoro-studio-card');
  if (!studioCard) return;

  const clockBox = studioCard.querySelector('.pomodoro-fill-clock-box');
  if (clockBox && !document.getElementById('customTimerClockBox')) {
    const customClockDiv = document.createElement('div');
    customClockDiv.id = 'customTimerClockBox';
    customClockDiv.className = 'pomodoro-fill-clock-box hidden';
    customClockDiv.innerHTML = `
      <svg id="customTimerFillSvg" class="pomodoro-fill-svg" viewBox="0 0 160 160" aria-label="Eigener Timer">
        <circle cx="80" cy="80" r="66" class="pomo-ring-track"></circle>
        <circle id="customTimerFillCircle" cx="80" cy="80" r="66" class="pomo-ring-fill"></circle>
        <text x="80" y="75" text-anchor="middle" class="pomo-ring-countdown" id="customTimerClockCountdown">20:00</text>
        <text x="80" y="95" text-anchor="middle" class="pomo-ring-sub" id="customTimerClockSub">Eigener Timer</text>
      </svg>
    `;
    clockBox.insertAdjacentElement('afterend', customClockDiv);
  }

  const controlsBox = studioCard.querySelector('.pomodoro-studio-controls');
  if (controlsBox && !document.getElementById('customIndependentTimerPanel')) {
    const panel = document.createElement('div');
    panel.id = 'customIndependentTimerPanel';
    panel.style.cssText = 'margin-top:12px; padding:12px 14px; border:1px solid var(--primary-border); border-radius:10px; background:var(--primary-light); display:flex; flex-direction:column; gap:10px;';
    panel.innerHTML = `
      <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
          <span class="pomodoro-badge" id="customTimerStatusBadge">⏳ Eigener Timer (unabhängig)</span>
          <span style="font-size:0.78rem; font-weight:700; color:var(--primary-dark);" id="customTimerTaskDisplay">Ohne Aufgabe (läuft frei)</span>
        </div>
        <button type="button" class="btn btn-outline btn-sm" id="customClearTaskBtn" onclick="clearCustomTimerTask()">✖ Ohne Aufgabe</button>
      </div>

      <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
        <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.82rem; font-weight:700; color:var(--primary-dark);">
          Min.
          <input type="number" id="customTimerMinInput" min="0" max="999" value="20" class="select-box" style="width:74px; padding:6px 8px; text-align:center;" oninput="onCustomTimerInputsChanged()">
        </label>
        <label style="display:inline-flex; align-items:center; gap:6px; font-size:0.82rem; font-weight:700; color:var(--primary-dark);">
          Sek.
          <input type="number" id="customTimerSecInput" min="0" max="59" value="0" class="select-box" style="width:74px; padding:6px 8px; text-align:center;" oninput="onCustomTimerInputsChanged()">
        </label>
        <div style="display:flex; gap:5px; flex-wrap:wrap;">
          <button type="button" class="btn btn-outline btn-sm" onclick="adjustCustomTimerMinutes(-5)">-5m</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="adjustCustomTimerMinutes(5)">+5m</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="adjustCustomTimerMinutes(10)">+10m</button>
          <button type="button" class="btn btn-outline btn-sm" onclick="adjustCustomTimerMinutes(25)">+25m</button>
        </div>
      </div>

      <div style="display:flex; gap:8px; flex-wrap:wrap; align-items:center;">
        <button type="button" class="btn btn-primary btn-sm" id="customTimerStartBtn" onclick="startCustomIndependentTimer()">▶️ Timer starten</button>
        <button type="button" class="btn btn-outline btn-sm" id="customTimerPauseBtn" onclick="pauseCustomIndependentTimer()">⏸️ Pause</button>
        <button type="button" class="btn btn-outline btn-sm" id="customTimerResetBtn" onclick="resetCustomIndependentTimer()">↺ Zurücksetzen</button>
        <button type="button" class="btn btn-primary btn-sm" id="customTimerConfirmStopBtn" style="display:none; background:#16a34a; border-color:#15803d; color:#fff;" onclick="confirmStopTaskWorkFromCustomTimer()">✅ Arbeit an Aufgabe beenden &amp; bestätigen</button>
      </div>
    `;
    controlsBox.appendChild(panel);
  }

  if (controlsBox && !document.getElementById('timeStudioLinkedDocsPanel')) {
    const docsPanel = document.createElement('div');
    docsPanel.id = 'timeStudioLinkedDocsPanel';
    docsPanel.className = 'time-studio-docs-panel';
    controlsBox.appendChild(docsPanel);
  }
}

function renderTimeStudioLinkedDocsPanel() {
  ensureCustomTimerStudioUI();
  const panel = document.getElementById('timeStudioLinkedDocsPanel');
  if (!panel) return;

  const activeKey = customTimerState.active
    ? customTimerState.linkedTaskKey
    : (pomodoroState.linkedTaskKey || customTimerState.linkedTaskKey);
  const resolved = parseTaskKey(activeKey);

  if (!resolved) {
    panel.innerHTML = `<div style="font-size:0.78rem; color:var(--text-muted);">📂 Wähle eine Aufgabe aus, um deren angehängte Dateien und die allgemeinen Modul-Unterlagen direkt hier zu öffnen.</div>`;
    return;
  }

  const cleanTaskText = stripModuleBracketsFromText(resolved.item.text, resolved.shortName);
  const attachedDocs = typeof getDocsForTask === 'function'
    ? getDocsForTask(resolved.weekIdx, resolved.shortName, cleanTaskText)
    : [];
  const generalDocs = typeof getGeneralModuleDocs === 'function'
    ? getGeneralModuleDocs(resolved.shortName)
    : [];

  const attachedHtml = attachedDocs.length > 0 && typeof renderTaskDocChipsHtml === 'function'
    ? renderTaskDocChipsHtml(attachedDocs, `ts_folder_${resolved.weekIdx}_${resolved.shortName.replace(/\s+/g, '')}_${resolved.itemIdx}`)
    : `<div style="font-size:0.76rem; color:var(--text-muted);">Keine Dateien direkt an dieser Aufgabe angehängt.</div>`;

  const generalHtml = generalDocs.length > 0 && typeof renderTaskDocChipsHtml === 'function'
    ? renderTaskDocChipsHtml(generalDocs, `ts_gen_folder_${resolved.shortName.replace(/\s+/g, '')}`)
    : `<div style="font-size:0.76rem; color:var(--text-muted);">Keine allgemeinen Unterlagen für ${escapeHtml(resolved.shortName)} hinterlegt.</div>`;

  panel.innerHTML = `
    <div>
      <div class="time-studio-docs-section-title">📎 Angehängte Dateien zur Aufgabe (${escapeHtml(cleanTaskText)})</div>
      ${attachedHtml}
    </div>
    <div>
      <div class="time-studio-docs-section-title">📌 Allgemeine Unterlagen (${escapeHtml(resolved.shortName)})</div>
      ${generalHtml}
    </div>
  `;
}

function syncCustomTimerInputsFromState() {
  ensureCustomTimerStudioUI();
  const minInp = document.getElementById('customTimerMinInput');
  const secInp = document.getElementById('customTimerSecInput');
  const srcSec = customTimerState.active ? customTimerState.remainingSec : customTimerState.durationSec;
  if (minInp && document.activeElement !== minInp) {
    minInp.value = String(Math.floor(srcSec / 60));
  }
  if (secInp && document.activeElement !== secInp) {
    secInp.value = String(srcSec % 60);
  }
}

function onCustomTimerInputsChanged() {
  const minInp = document.getElementById('customTimerMinInput');
  const secInp = document.getElementById('customTimerSecInput');
  const mins = Math.max(0, Math.min(999, parseInt(minInp?.value || '0', 10) || 0));
  const secs = Math.max(0, Math.min(59, parseInt(secInp?.value || '0', 10) || 0));
  const total = Math.max(1, mins * 60 + secs);
  customTimerState.durationSec = total;
  if (!customTimerState.running && !customTimerState.expired) {
    customTimerState.remainingSec = total;
    customTimerState.overtimeSec = 0;
  }
  updateCustomTimerUI(true);
}

function adjustCustomTimerMinutes(deltaMin) {
  const currentTotal = customTimerState.active ? customTimerState.remainingSec : customTimerState.durationSec;
  const nextTotal = Math.max(60, currentTotal + deltaMin * 60);
  customTimerState.durationSec = nextTotal;
  if (!customTimerState.running && !customTimerState.expired) {
    customTimerState.remainingSec = nextTotal;
    customTimerState.overtimeSec = 0;
  }
  syncCustomTimerInputsFromState();
  updateCustomTimerUI(true);
}

function clearCustomTimerTask() {
  customTimerState.linkedTaskKey = '';
  if (activeTaskTimer && trackingMode === 'custom_timer') {
    activeTaskTimer = null;
  }
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  renderAll();
  showToast('Aufgabenbezug für eigenen Timer entfernt (läuft frei).');
}

function startCustomIndependentTimer() {
  ensureCustomTimerStudioUI();
  if (!customTimerState.paused) {
    onCustomTimerInputsChanged();
  }

  if (pomodoroState.running && pomodoroState.intervalId) {
    clearInterval(pomodoroState.intervalId);
    pomodoroState.intervalId = null;
    pomodoroState.running = false;
  }
  if (activeTaskTimer && trackingMode !== 'custom_timer') {
    commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
  }

  if (!customTimerState.linkedTaskKey && pomodoroState.linkedTaskKey) {
    customTimerState.linkedTaskKey = pomodoroState.linkedTaskKey;
  }

  if (!customTimerState.paused && customTimerState.remainingSec <= 0 && !customTimerState.expired) {
    customTimerState.remainingSec = Math.max(1, customTimerState.durationSec);
  }

  customTimerState.active = true;
  customTimerState.paused = false;
  if (!customTimerState.expired) {
    customTimerState.running = true;
  }
  customTimerState.lastTickAt = Date.now();
  trackingMode = 'custom_timer';

  const resolvedTask = parseTaskKey(customTimerState.linkedTaskKey);
  if (resolvedTask) {
    markTaskStartedIfOpen(resolvedTask.item);
    activeTaskTimer = {
      weekIdx: resolvedTask.weekIdx,
      shortName: resolvedTask.shortName,
      itemIdx: resolvedTask.itemIdx,
      startedAt: Date.now()
    };
  } else {
    activeTaskTimer = null;
  }

  saveState();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  renderAll();
  showToast('⏳ Eigener Timer läuft!');
}

function pauseCustomIndependentTimer() {
  syncRunningTimersWithClock();

  customTimerState.running = false;
  customTimerState.paused = true;
  customTimerState.lastTickAt = Date.now();
  activeTaskTimer = null;

  saveState();
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  renderAll();
  showToast('⏸️ Timer & Zeiterfassung pausiert.');
}

function confirmStopTaskWorkFromCustomTimer() {
  syncRunningTimersWithClock();

  if (customTimerState.intervalId) {
    clearInterval(customTimerState.intervalId);
    customTimerState.intervalId = null;
  }
  activeTaskTimer = null;
  customTimerState.active = false;
  customTimerState.running = false;
  customTimerState.paused = false;
  customTimerState.expired = false;
  customTimerState.overtimeSec = 0;
  customTimerState.remainingSec = Math.max(1, customTimerState.durationSec);
  trackingMode = 'none';

  saveState();
  syncCustomTimerInputsFromState();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  renderAll();
  showToast('✅ Arbeit an Aufgabe bestätigt & beendet.');
}

function resetCustomIndependentTimer() {
  if (customTimerState.intervalId) {
    clearInterval(customTimerState.intervalId);
    customTimerState.intervalId = null;
  }
  activeTaskTimer = null;
  customTimerState.active = false;
  customTimerState.running = false;
  customTimerState.paused = false;
  customTimerState.expired = false;
  customTimerState.overtimeSec = 0;
  customTimerState.remainingSec = Math.max(1, customTimerState.durationSec);
  if (trackingMode === 'custom_timer') trackingMode = 'none';

  saveState();
  syncCustomTimerInputsFromState();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  renderAll();
}

function updateCustomTimerUI(isTick = false) {
  ensureCustomTimerStudioUI();

  const pomoSvg = document.getElementById('pomodoroFillSvg');
  const customClockBox = document.getElementById('customTimerClockBox');
  const showCustomInsteadOfPomo = Boolean(customTimerState.active);

  if (pomoSvg) {
    pomoSvg.classList.toggle('hidden', showCustomInsteadOfPomo);
  }
  if (customClockBox) {
    customClockBox.classList.toggle('hidden', !showCustomInsteadOfPomo);
  }

  const countdownEl = document.getElementById('customTimerClockCountdown');
  const subEl = document.getElementById('customTimerClockSub');
  const circleEl = document.getElementById('customTimerFillCircle');
  const badgeEl = document.getElementById('customTimerStatusBadge');
  const taskDispEl = document.getElementById('customTimerTaskDisplay');
  const confirmBtn = document.getElementById('customTimerConfirmStopBtn');
  const startBtn = document.getElementById('customTimerStartBtn');

  if (countdownEl) {
    countdownEl.textContent = customTimerState.expired
      ? `+${formatClockMMSS(customTimerState.overtimeSec)}`
      : formatClockMMSS(customTimerState.remainingSec);
  }

  const totalDur = Math.max(1, customTimerState.durationSec);
  const elapsedInTimer = Math.min(totalDur, Math.max(0, totalDur - customTimerState.remainingSec));
  const ratio = customTimerState.expired ? 1 : (elapsedInTimer / totalDur);
  if (circleEl) {
    const radius = 66;
    const circumference = 2 * Math.PI * radius;
    circleEl.style.strokeDasharray = circumference.toFixed(2);
    circleEl.style.strokeDashoffset = (circumference * (1 - ratio)).toFixed(2);
  }

  if (subEl) {
    if (customTimerState.paused) {
      subEl.textContent = 'Pausiert';
    } else if (customTimerState.expired) {
      subEl.textContent = activeTaskTimer ? 'Läuft weiter' : 'Abgelaufen';
    } else {
      subEl.textContent = `${Math.round(ratio * 100)}% abgelaufen`;
    }
  }

  if (badgeEl) {
    if (customTimerState.paused) {
      badgeEl.textContent = '⏸️ Eigener Timer pausiert';
    } else if (customTimerState.expired && activeTaskTimer) {
      badgeEl.textContent = '⏱️ Zeit abgelaufen – Aufgabe läuft weiter';
    } else if (customTimerState.running) {
      badgeEl.textContent = '⏳ Eigener Timer läuft';
    } else {
      badgeEl.textContent = '⏳ Eigener Timer (unabhängig)';
    }
  }

  if (startBtn) {
    startBtn.textContent = customTimerState.paused ? '▶️ Weiter' : '▶️ Timer starten';
  }

  if (taskDispEl) {
    taskDispEl.textContent = getTaskLabelByKey(customTimerState.linkedTaskKey, 'Ohne Aufgabe (läuft frei)');
  }

  if (confirmBtn) {
    const showConfirm = Boolean(customTimerState.active && (activeTaskTimer || customTimerState.expired || customTimerState.linkedTaskKey));
    confirmBtn.style.display = showConfirm ? 'inline-flex' : 'none';
  }

  if (!isTick) {
    renderTimeStudioLinkedDocsPanel();
  }
}

function getLinkedTaskDisplayText() {
  const key = customTimerState.active ? customTimerState.linkedTaskKey : pomodoroState.linkedTaskKey;
  return getTaskLabelByKey(key, 'Keine Aufgabe ausgewählt – wähle unten eine Aufgabe aus');
}

function prepareTaskInTimeStudio(weekIdx, shortName, itemIdx, event, preferredMode = 'pomodoro') {
  if (event) {
    if (
      event.target &&
      event.target.closest('button, input, a, .task-menu-wrapper, .drag-handle, .task-docs-row, .task-doc-chip, .doc-folder-box, .doc-folder-toggle')
    ) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
  }
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  const tKey = `${weekIdx}::${shortName}::${itemIdx}`;
  pomodoroState.linkedTaskKey = tKey;
  customTimerState.linkedTaskKey = tKey;

  if (preferredMode === 'pomodoro' && pomodoroState.mode !== 'focus' && !pomodoroState.running) {
    pomodoroState.mode = 'focus';
    pomodoroState.remainingSec = getPresetTotalSeconds();
  }

  const tSel = document.getElementById('timeWeekSelect');
  if (tSel) tSel.value = String(weekIdx);

  try {
    if (currentTab !== 'time') {
      switchTab('time', { focusStudioCard: true });
    } else {
      renderAll();
      updatePomodoroUI(false);
      updateCustomTimerUI(false);
    }
  } finally {
    scrollToTimeStudioCard();
  }

  const cleanTxt = stripModuleBracketsFromText(item.text, shortName);
  showToast(`📌 Ausgewählt: ${shortName} – ${cleanTxt}`);
}

function startSelectedTaskPomodoro() {
  if (!pomodoroState.linkedTaskKey) {
    showToast('Bitte zuerst unten bei einer Aufgabe auswählen.');
    return;
  }
  const parts = pomodoroState.linkedTaskKey.split('::');
  const wIdx = parseInt(parts[0], 10);
  const sName = parts[1];
  const iIdx = parseInt(parts[2], 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return;

  customTimerState.active = false;
  customTimerState.running = false;
  customTimerState.paused = false;
  customTimerState.expired = false;

  if (activeTaskTimer) commitActiveTaskTimerElapsed();
  markTaskStartedIfOpen(item);

  trackingMode = 'pomodoro';
  pomodoroState.mode = 'focus';
  if (pomodoroState.remainingSec <= 0) {
    pomodoroState.remainingSec = getPresetTotalSeconds();
  }
  pomodoroState.running = true;
  pomodoroState.lastTickAt = Date.now();
  activeTaskTimer = { weekIdx: wIdx, shortName: sName, itemIdx: iIdx, startedAt: Date.now() };

  saveState();
  renderAll();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  showToast(`🍅 Pomodoro für „${stripModuleBracketsFromText(item.text, sName)}“ gestartet.`);
}

function startSelectedTaskStopwatch() {
  if (!pomodoroState.linkedTaskKey) {
    showToast('Bitte zuerst unten bei einer Aufgabe auswählen.');
    return;
  }
  const parts = pomodoroState.linkedTaskKey.split('::');
  const wIdx = parseInt(parts[0], 10);
  const sName = parts[1];
  const iIdx = parseInt(parts[2], 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return;

  customTimerState.active = false;
  customTimerState.running = false;
  customTimerState.paused = false;
  customTimerState.expired = false;

  if (activeTaskTimer) commitActiveTaskTimerElapsed();
  pomodoroState.running = false;
  trackingMode = 'stopwatch';

  markTaskStartedIfOpen(item);
  activeTaskTimer = { weekIdx: wIdx, shortName: sName, itemIdx: iIdx, startedAt: Date.now() };
  saveState();
  renderAll();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
  showToast(`⏱️ Zeiterfassung für „${stripModuleBracketsFromText(item.text, sName)}“ gestartet.`);
}

function getPresetTotalSeconds() {
  const preset = POMODORO_PRESETS[pomodoroState.presetKey] || POMODORO_PRESETS['25_5'];
  if (pomodoroState.mode === 'focus') return preset.focusMin * 60;
  if (pomodoroState.mode === 'shortBreak') return preset.shortMin * 60;
  return preset.longMin * 60;
}

function setPomodoroPreset(presetKey) {
  if (!POMODORO_PRESETS[presetKey]) return;
  pausePomodoroTimer(false);
  pomodoroState.presetKey = presetKey;
  pomodoroState.mode = 'focus';
  pomodoroState.remainingSec = POMODORO_PRESETS[presetKey].focusMin * 60;
  ['pomodoroPresetSelect', 'studioPomoPresetSelect'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = presetKey;
  });
  updatePomodoroUI(true);
  updateLiveTrackingBanner();
}

function setPomodoroMode(mode) {
  pausePomodoroTimer(false);
  pomodoroState.mode = mode;
  pomodoroState.remainingSec = getPresetTotalSeconds();
  updatePomodoroUI(true);
  updateLiveTrackingBanner();
}

function togglePomodoroStartPause() {
  if (customTimerState.active) {
    if (customTimerState.running || (!customTimerState.paused && customTimerState.expired)) {
      pauseCustomIndependentTimer();
    } else {
      startCustomIndependentTimer();
    }
    return;
  }
  if (pomodoroState.running || activeTaskTimer) {
    pausePomodoroTimer(true);
  } else if (trackingMode === 'stopwatch') {
    startSelectedTaskStopwatch();
  } else {
    startSelectedTaskPomodoro();
  }
}

function pausePomodoroTimer(showMsg = true) {
  syncRunningTimersWithClock();
  pomodoroState.running = false;
  customTimerState.active = false;
  customTimerState.running = false;
  customTimerState.paused = false;
  customTimerState.expired = false;
  customTimerState.overtimeSec = 0;

  if (activeTaskTimer) {
    const added = commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
    saveState();
    renderAll();
    if (showMsg && added > 0) {
      showToast(`⏸️ Gestoppt (+${formatDurationHM(added)} auf die Aufgabe addiert).`);
    }
  }
  trackingMode = 'none';
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();
}

function resetPomodoroTimer() {
  setPomodoroMode(pomodoroState.mode);
}

function updatePomodoroUI(isTick = false) {
  const m = String(Math.floor(pomodoroState.remainingSec / 60)).padStart(2, '0');
  const s = String(pomodoroState.remainingSec % 60).padStart(2, '0');
  const timeFormatted = `${m}:${s}`;
  const modeText = pomodoroState.mode === 'focus'
    ? '🎯 Fokus-Phase'
    : (pomodoroState.mode === 'shortBreak' ? '☕ Kurze Pause' : '🌿 Lange Pause');
  const cycleText = `🔁 Zyklus #${pomodoroState.cycleCount}`;
  const isActiveAny = Boolean(pomodoroState.running || activeTaskTimer || (customTimerState.active && !customTimerState.paused));
  const linkedText = getLinkedTaskDisplayText();

  let currentTaskSec = 0;
  const activeKey = customTimerState.active ? customTimerState.linkedTaskKey : pomodoroState.linkedTaskKey;
  if (activeKey && appState?.weeks) {
    const parts = activeKey.split('::');
    const wIdx = parseInt(parts[0], 10);
    const sName = parts[1];
    const iIdx = parseInt(parts[2], 10);
    const tItem = appState.weeks[wIdx]?.cells?.[sName]?.[iIdx];
    if (tItem) currentTaskSec = getTaskElapsedSeconds(tItem, wIdx, sName, iIdx);
  }

  const totalSec = Math.max(1, getPresetTotalSeconds());
  const elapsedInPhase = Math.min(totalSec, Math.max(0, totalSec - pomodoroState.remainingSec));
  const fillRatio = elapsedInPhase / totalSec;
  const fillPct = Math.round(fillRatio * 100);

  const circleEl = document.getElementById('pomodoroFillCircle');
  if (circleEl) {
    const radius = 66;
    const circumference = 2 * Math.PI * radius;
    circleEl.style.strokeDasharray = circumference.toFixed(2);
    circleEl.style.strokeDashoffset = (circumference * (1 - fillRatio)).toFixed(2);
  }

  const fillPctLbl = document.getElementById('studioPomoFillPctLabel');
  if (fillPctLbl) fillPctLbl.textContent = `${fillPct}% gefüllt`;

  const disp = document.getElementById('pomodoroDisplay');
  const status = document.getElementById('pomodoroStatusLabel');
  const cycleBadge = document.getElementById('pomodoroCycleBadge');
  const topBtn = document.getElementById('pomodoroStartPauseBtn');
  if (disp) disp.textContent = timeFormatted;
  if (status) status.textContent = modeText;
  if (cycleBadge) cycleBadge.textContent = cycleText;
  if (topBtn) topBtn.textContent = isActiveAny ? '⏸️ Pause' : '▶️ Start';

  const stDisp = document.getElementById('studioPomoCountdown');
  const stStatus = document.getElementById('studioPomoModeBadge');
  const stCycle = document.getElementById('studioPomoCycleBadge');
  const stTaskLbl = document.getElementById('studioPomoLinkedTask');
  const stElapsedInfo = document.getElementById('studioPomoTaskElapsedInfo');

  if (stDisp) stDisp.textContent = timeFormatted;
  if (stStatus) stStatus.textContent = modeText;
  if (stCycle) stCycle.textContent = cycleText;
  if (stTaskLbl) stTaskLbl.textContent = linkedText;
  if (stElapsedInfo) {
    let modeInfo = 'Modus: Bereit zum Starten';
    if (customTimerState.active) {
      modeInfo = customTimerState.paused
        ? 'Modus: Eigener Timer (pausiert)'
        : (customTimerState.expired
          ? `Modus: Eigener Timer abgelaufen · Überzeit +${formatClockMMSS(customTimerState.overtimeSec)} (läuft weiter)`
          : `Modus: Eigener Timer · Rest ${formatClockMMSS(customTimerState.remainingSec)}`);
    } else if (trackingMode === 'stopwatch') {
      modeInfo = 'Modus: Nur Zeiterfassung';
    } else if (trackingMode === 'pomodoro') {
      modeInfo = `Modus: Pomodoro · Zyklus #${pomodoroState.cycleCount}`;
    }
    stElapsedInfo.innerHTML = `<span>⏱️ Arbeitszeit an Aufgabe: ${formatDurationHM(currentTaskSec)}</span><span>${escapeHtml(modeInfo)}</span>`;
  }

  updateCustomTimerUI(isTick);

  ['pomodoroPresetSelect', 'studioPomoPresetSelect'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.value !== pomodoroState.presetKey) el.value = pomodoroState.presetKey;
  });
}

function populateTimeWeekDropdown() {
  const select = document.getElementById('timeWeekSelect');
  if (!select || !appState?.weeks) return;
  const currentVal = select.value;
  select.innerHTML = appState.weeks.map((w, idx) => {
    const labelOneLine = w.weekLabel.replace(/\n/g, ' ');
    return `<option value="${idx}">${escapeHtml(labelOneLine)}</option>`;
  }).join('');
  if (currentVal !== '' && appState.weeks[parseInt(currentVal, 10)]) {
    select.value = currentVal;
  }
}

function selectCurrentWeekInTimeStudio(rerender = true) {
  const select = document.getElementById('timeWeekSelect');
  if (!select) return;
  const nowIdx = findWeekIndexByDate(new Date());
  select.value = nowIdx !== -1 ? String(nowIdx) : '0';
  if (rerender) {
    renderTimeStudioView();
    showToast('📍 Auf momentane Woche in der Zeiterfassung gesprungen!');
  }
}

function polarToCartesian(cx, cy, r, angleDeg) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return {
    x: cx + r * Math.cos(rad),
    y: cy + r * Math.sin(rad)
  };
}

function buildDonutArcPath(cx, cy, rOuter, rInner, startDeg, endDeg) {
  const startOuter = polarToCartesian(cx, cy, rOuter, endDeg);
  const endOuter = polarToCartesian(cx, cy, rOuter, startDeg);
  const startInner = polarToCartesian(cx, cy, rInner, endDeg);
  const endInner = polarToCartesian(cx, cy, rInner, startDeg);
  const largeArc = endDeg - startDeg > 180 ? 1 : 0;

  return [
    `M ${startOuter.x.toFixed(2)} ${startOuter.y.toFixed(2)}`,
    `A ${rOuter} ${rOuter} 0 ${largeArc} 0 ${endOuter.x.toFixed(2)} ${endOuter.y.toFixed(2)}`,
    `L ${endInner.x.toFixed(2)} ${endInner.y.toFixed(2)}`,
    `A ${rInner} ${rInner} 0 ${largeArc} 1 ${startInner.x.toFixed(2)} ${startInner.y.toFixed(2)}`,
    'Z'
  ].join(' ');
}

function buildVerticalStackedBarChartHtml(columns, maxSec) {
  const safeMax = Math.max(1, maxSec);
  const maxBarPx = 120;

  const colsHtml = columns.map(col => {
    const totalHeightPx = col.totalSec > 0
      ? Math.max(14, Math.round((col.totalSec / safeMax) * maxBarPx))
      : 4;
    const segmentsHtml = (col.segments || [])
      .filter(seg => seg.sec > 0)
      .map(seg => {
        const segHeightPx = Math.max(6, Math.round((seg.sec / col.totalSec) * totalHeightPx));
        return `<div class="vertical-bar-seg" style="height:${segHeightPx}px; background:${seg.color};" title="${escapeAttr(seg.label)}: ${formatDurationHM(seg.sec)}"></div>`;
      }).join('');

    return `
      <div class="vertical-bar-col">
        <span class="vertical-bar-val">${formatDurationHM(col.totalSec)}</span>
        <div class="vertical-bar-stack" style="height:${totalHeightPx}px;">
          ${segmentsHtml}
        </div>
        <span class="vertical-bar-axis-label" title="${escapeAttr(col.label)}">${escapeHtml(col.shortLabel || col.label)}</span>
      </div>
    `;
  }).join('');

  return `<div class="vertical-bar-chart">${colsHtml}</div>`;
}

function renderTimeStudioView() {
  const select = document.getElementById('timeWeekSelect');
  if (!select || !appState?.weeks) return;
  if (select.options.length !== appState.weeks.length) {
    populateTimeWeekDropdown();
  }
  const selIdx = parseInt(select.value, 10) || 0;
  const week = appState.weeks[selIdx];
  if (!week) return;

  ensureCustomTimerStudioUI();
  ensureCheckboxAndTimeLayoutStyles();
  updateLiveClockDisplay();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();

  let totalTasks = 0;
  let completedTasks = 0;
  let totalWeekSec = 0;
  let plannedWeekSec = 0;
  let aheadWeekSec = 0;
  let behindWeekSec = 0;
  const aheadEntries = [];
  const behindEntries = [];
  const aheadByMod = {};
  const behindByMod = {};

  const dayNames = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
  const dayShortNames = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const dayModSec = dayNames.map(() => ({ totalSec: 0, byMod: {} }));

  const moduleBreakdown = appState.modules.map((mod, mIdx) => {
    const baseColor = getModuleBaseColor(mIdx);
    const entries = [];
    let modAheadSec = 0;
    let modBehindSec = 0;

    appState.weeks.forEach((srcWeek, wIdx) => {
      const items = srcWeek.cells?.[mod.shortName] || [];
      items.forEach((item, idx) => {
        const isHomeWeek = (wIdx === selIdx);
        if (isHomeWeek) {
          totalTasks++;
          if (item.done) completedTasks++;
        }

        const wkInfo = getTaskSecondsInWeek(item, wIdx, selIdx, mod.shortName, idx);
        if (!isHomeWeek && wkInfo.totalSec <= 0) return;

        const cleanText = stripModuleBracketsFromText(item.text, mod.shortName);
        const typeKey = classifyTaskType(cleanText);
        const segColor = getNuancedTaskColor(baseColor, typeKey);
        const relation = wIdx > selIdx ? 'ahead' : (wIdx < selIdx ? 'behind' : 'planned');
        const sourceWeekShort = srcWeek.weekLabel.split('\n')[0].trim();

        for (let d = 0; d < 7; d++) {
          const dSec = wkInfo.byDay[d] || 0;
          if (dSec > 0) {
            dayModSec[d].totalSec += dSec;
            if (!dayModSec[d].byMod[mod.shortName]) {
              dayModSec[d].byMod[mod.shortName] = { label: mod.shortName, color: baseColor, sec: 0 };
            }
            dayModSec[d].byMod[mod.shortName].sec += dSec;
          }
        }

        const entryObj = {
          item,
          weekIdx: wIdx,
          shortName: mod.shortName,
          itemIdx: idx,
          sec: wkInfo.totalSec,
          totalTaskSec: getTaskElapsedSeconds(item, wIdx, mod.shortName, idx),
          byDay: wkInfo.byDay,
          workedDaysLabel: formatWorkedDaysShort(wkInfo.byDay, dayShortNames),
          cleanText,
          typeKey,
          segColor,
          modColor: baseColor,
          relation,
          sourceWeekShort
        };
        entries.push(entryObj);

        if (relation === 'ahead') {
          aheadWeekSec += wkInfo.totalSec;
          modAheadSec += wkInfo.totalSec;
          aheadEntries.push(entryObj);
          aheadByMod[mod.shortName] = (aheadByMod[mod.shortName] || 0) + wkInfo.totalSec;
        } else if (relation === 'behind') {
          behindWeekSec += wkInfo.totalSec;
          modBehindSec += wkInfo.totalSec;
          behindEntries.push(entryObj);
          behindByMod[mod.shortName] = (behindByMod[mod.shortName] || 0) + wkInfo.totalSec;
        } else {
          plannedWeekSec += wkInfo.totalSec;
        }
      });
    });

    let modSec = 0;
    const typeTotals = { vorlesung: 0, uebung: 0, testat: 0, sonstige: 0 };
    entries.forEach(e => {
      modSec += e.sec;
      typeTotals[e.typeKey] += e.sec;
    });
    totalWeekSec += modSec;

    return {
      shortName: mod.shortName,
      fullName: mod.fullName,
      color: baseColor,
      typeTotals,
      sec: modSec,
      aheadSec: modAheadSec,
      behindSec: modBehindSec,
      entries
    };
  });

  const weekOneLine = week.weekLabel.replace(/\n/g, ' ');

  const ringCard = document.getElementById('timeStudioWeekRingCard');
  if (ringCard) {
    const timeSegments = [];
    if (totalWeekSec > 0) {
      moduleBreakdown.forEach(m => {
        ['vorlesung', 'uebung', 'testat', 'sonstige'].forEach(tKey => {
          const val = m.typeTotals[tKey] || 0;
          if (val > 0) {
            timeSegments.push({
              moduleName: m.shortName,
              label: `${m.shortName} · ${getTaskTypeNuanceLabel(tKey)}`,
              sec: val,
              color: getNuancedTaskColor(m.color, tKey)
            });
          }
        });
      });
    }

    let currentAngle = 0;
    let modPathsHtml = '';
    if (totalWeekSec > 0 && timeSegments.length > 0) {
      timeSegments.forEach((seg, idx) => {
        const sweep = (seg.sec / totalWeekSec) * 360;
        const endAngle = currentAngle + sweep;
        const nextSeg = timeSegments[(idx + 1) % timeSegments.length];
        const isModuleBoundary = sweep < 359.9 && nextSeg && nextSeg.moduleName !== seg.moduleName;
        const strokeAttr = isModuleBoundary ? ' stroke="#FFFFFF" stroke-width="1.8"' : '';
        const pct = Math.round((seg.sec / totalWeekSec) * 100);
        const titleEl = `<title>${escapeHtml(seg.label)}: ${formatDurationHM(seg.sec)} (${pct}%)</title>`;

        if (sweep >= 359.9) {
          modPathsHtml += `<circle cx="90" cy="90" r="71" fill="none" stroke="${seg.color}" stroke-width="24">${titleEl}</circle>`;
        } else {
          modPathsHtml += `<path d="${buildDonutArcPath(90, 90, 83, 59, currentAngle, endAngle)}" fill="${seg.color}"${strokeAttr}>${titleEl}</path>`;
        }
        currentAngle = endAngle;
      });
    } else {
      modPathsHtml = `<circle cx="90" cy="90" r="71" fill="none" stroke="var(--primary-border)" stroke-width="24"></circle>`;
    }

    const relSegments = [
      { key: 'planned', label: 'Planmäßig', sec: plannedWeekSec, color: 'var(--primary, #C66A7A)' },
      { key: 'ahead', label: '⚡ Vorgearbeitet', sec: aheadWeekSec, color: WORKED_AHEAD_COLOR },
      { key: 'behind', label: '↩️ Nachgearbeitet', sec: behindWeekSec, color: WORKED_BEHIND_COLOR }
    ].filter(s => s.sec > 0);

    let relAngle = 0;
    let relPathsHtml = '';
    if (totalWeekSec > 0 && relSegments.length > 0) {
      relSegments.forEach(seg => {
        const sweep = (seg.sec / totalWeekSec) * 360;
        const endAngle = relAngle + sweep;
        const strokeAttr = (relSegments.length > 1 && sweep < 359.9) ? ' stroke="#FFFFFF" stroke-width="1.6"' : '';
        const pct = Math.round((seg.sec / totalWeekSec) * 100);
        const titleEl = `<title>${escapeHtml(seg.label)}: ${formatDurationHM(seg.sec)} (${pct}%)</title>`;

        if (sweep >= 359.9) {
          relPathsHtml += `<circle cx="60" cy="60" r="44" fill="none" stroke="${seg.color}" stroke-width="16">${titleEl}</circle>`;
        } else {
          relPathsHtml += `<path d="${buildDonutArcPath(60, 60, 52, 36, relAngle, endAngle)}" fill="${seg.color}"${strokeAttr}>${titleEl}</path>`;
        }
        relAngle = endAngle;
      });
    } else {
      relPathsHtml = `<circle cx="60" cy="60" r="44" fill="none" stroke="var(--primary-border)" stroke-width="16"></circle>`;
    }

    const extraSec = aheadWeekSec + behindWeekSec;
    const extraPct = totalWeekSec > 0 ? Math.round((extraSec / totalWeekSec) * 100) : 0;
    const planPct = totalWeekSec > 0 ? Math.round((plannedWeekSec / totalWeekSec) * 100) : 0;
    const ahPct = totalWeekSec > 0 ? Math.round((aheadWeekSec / totalWeekSec) * 100) : 0;
    const bhPct = totalWeekSec > 0 ? Math.round((behindWeekSec / totalWeekSec) * 100) : 0;

    const legendHtml = moduleBreakdown.map(m => {
      const timeShare = totalWeekSec > 0 ? Math.round((m.sec / totalWeekSec) * 100) : 0;
      const vorColor = getNuancedTaskColor(m.color, 'vorlesung');
      const uebColor = getNuancedTaskColor(m.color, 'uebung');
      const tstColor = getNuancedTaskColor(m.color, 'testat');
      const relHints =
        (m.aheadSec > 0 ? `<span class="mod-legend-rel-chip ahead" title="Davon vorgearbeitet">⚡ ${formatDurationHM(m.aheadSec)}</span>` : '') +
        (m.behindSec > 0 ? `<span class="mod-legend-rel-chip behind" title="Davon nachgearbeitet">↩️ ${formatDurationHM(m.behindSec)}</span>` : '');
      return `
        <div class="week-type-nuance-item">
          <span style="display:inline-flex; align-items:center; gap:5px; flex-wrap:wrap;">
            <i class="ratio-swatch" style="background:${m.color};"></i>
            <strong>${escapeHtml(m.shortName)}</strong>
            <span style="color:var(--text-muted);">${timeShare}% (${formatDurationHM(m.sec)})</span>
            ${relHints}
          </span>
          <span style="display:inline-flex; align-items:center; gap:3px;" title="Nuancen: Vorlesung / Übung / Testat">
            <i class="ratio-swatch" style="background:${vorColor}; width:8px; height:8px;"></i>
            <i class="ratio-swatch" style="background:${uebColor}; width:8px; height:8px;"></i>
            <i class="ratio-swatch" style="background:${tstColor}; width:8px; height:8px;"></i>
          </span>
        </div>
      `;
    }).join('');

    const dayColumns = dayNames.map((dName, dIdx) => ({
      label: dName,
      shortLabel: dayShortNames[dIdx],
      totalSec: dayModSec[dIdx].totalSec,
      segments: Object.values(dayModSec[dIdx].byMod)
    }));
    const maxDaySec = Math.max(1, ...dayColumns.map(c => c.totalSec));

    ringCard.innerHTML = `
      <div style="font-weight:800; color:var(--primary-dark); font-size:0.95rem;">
        ${escapeHtml(weekOneLine)} · Zeitverteilung
      </div>
      <div class="week-donuts-row">
        <div class="week-donut-box main">
          <svg class="week-donut-svg" viewBox="0 0 180 180" aria-label="Wochen-Kreisstatistik nach Modulen">
            ${modPathsHtml}
            <text x="90" y="96" text-anchor="middle" class="week-donut-center-pct" style="font-size:1.1rem;">${formatDurationHM(totalWeekSec)}</text>
          </svg>
          <span class="week-donut-caption">Nach Modulen</span>
        </div>
        <div class="week-donut-box sub" onclick="document.getElementById('timeStudioAheadBehindAnalysis')?.scrollIntoView({behavior:'smooth', block:'start'})" title="Klicken für Detail-Analyse: Planmäßig / Vorgearbeitet / Nachgearbeitet">
          <svg class="week-donut-mini-svg" viewBox="0 0 120 120" aria-label="Aufteilung Planmäßig, Vorgearbeitet und Nachgearbeitet">
            ${relPathsHtml}
            <text x="60" y="57" text-anchor="middle" class="week-donut-mini-pct">${extraPct}%</text>
            <text x="60" y="72" text-anchor="middle" class="week-donut-mini-sub">Vor / Nach</text>
          </svg>
          <span class="week-donut-caption">Plan / Vor / Nach</span>
        </div>
      </div>
      <div class="week-donut-total-label">⏱️ Gesamte Wochenzeit: ${formatDurationHM(totalWeekSec)}</div>
      <div class="week-mini-donut-legend">
        <span class="week-mini-legend-pill"><i class="ratio-swatch" style="background:var(--primary, #C66A7A);"></i>Plan: ${formatDurationHM(plannedWeekSec)} (${planPct}%)</span>
        <span class="week-mini-legend-pill ahead">⚡ Vor: ${formatDurationHM(aheadWeekSec)} (${ahPct}%)</span>
        <span class="week-mini-legend-pill behind">↩️ Nach: ${formatDurationHM(behindWeekSec)} (${bhPct}%)</span>
      </div>
      <div class="week-type-nuance-legend">${legendHtml}</div>
      <div class="time-bar-card">
        <div class="time-bar-header-row">
          <span style="font-weight:800; color:var(--primary-dark); font-size:0.86rem;">
            📅 Tagesaufteilung (${escapeHtml(weekOneLine)})
          </span>
          <div class="day-nav-arrows" title="1x Klick = 1 Tag (bzw. Nachbarwoche), schneller Doppelklick = 1 ganze Woche">
            <button type="button" class="day-nav-arrow-btn" onclick="handleDayNavArrowClick(-1, event)" title="Klick: 1 Tag zurück · Doppelklick: 1 Woche zurück">◀</button>
            <button type="button" class="day-nav-arrow-btn" onclick="handleDayNavArrowClick(1, event)" title="Klick: 1 Tag vor · Doppelklick: 1 Woche vor">▶</button>
          </div>
        </div>
        ${buildVerticalStackedBarChartHtml(dayColumns, maxDaySec)}
      </div>
    `;
  }

  const totalBadge = document.getElementById('totalWeekTimeBadge');
  if (totalBadge) totalBadge.textContent = `Gesamt: ${formatDurationHM(totalWeekSec)}`;

  const taskRatioEl = document.getElementById('taskTimeRatioContainer');
  if (taskRatioEl) {
    const relLegend = (aheadWeekSec > 0 || behindWeekSec > 0)
      ? `<div class="time-relation-legend">
          ${aheadWeekSec > 0 ? `<span class="time-relation-legend-item ahead">⚡ Vorgearbeitet (zählt im Modul mit)</span>` : ''}
          ${behindWeekSec > 0 ? `<span class="time-relation-legend-item behind">↩️ Nachgearbeitet (zählt im Modul mit)</span>` : ''}
        </div>`
      : '';

    const blocksHtml = moduleBreakdown.map(m => {
      if (m.entries.length === 0) return '';
      const rows = m.entries.map(e => {
        const shareInMod = m.sec > 0 ? Math.round((e.sec / m.sec) * 100) : 0;
        const barColor = e.relation === 'ahead'
          ? WORKED_AHEAD_COLOR
          : (e.relation === 'behind' ? WORKED_BEHIND_COLOR : e.segColor);
        const rowCls = e.relation === 'ahead'
          ? ' ratio-row-ahead'
          : (e.relation === 'behind' ? ' ratio-row-behind' : '');
        const relTag = e.relation === 'ahead'
          ? ` <span class="worked-ahead-tag">⚡ ${escapeHtml(e.sourceWeekShort)}</span>`
          : (e.relation === 'behind' ? ` <span class="worked-behind-tag">↩️ ${escapeHtml(e.sourceWeekShort)}</span>` : '');
        return `
          <div class="ratio-legend-row${rowCls}" style="margin-top:6px;">
            <div class="ratio-legend-top" style="font-size:0.78rem;">
              <span style="display:inline-flex; align-items:center; gap:6px; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                <span class="ratio-swatch" style="background:${barColor};"></span>
                <span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(e.cleanText)}</span>
                ${relTag}
              </span>
              <span style="flex-shrink:0;">${formatDurationHM(e.sec)} (${shareInMod}%)</span>
            </div>
            <div class="subtask-ratio-track">
              <div class="subtask-ratio-fill" style="width:${shareInMod}%; background:${barColor};"></div>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div style="padding:10px 12px; border:1px solid var(--primary-border); border-radius:9px; background:var(--primary-light); margin-bottom:10px; border-left:4px solid ${m.color};">
          <div style="display:flex; justify-content:space-between; font-size:0.83rem; font-weight:800; color:var(--primary-dark);">
            <span>${escapeHtml(m.shortName)}</span>
            <span>Fachsumme: ${formatDurationHM(m.sec)}</span>
          </div>
          ${rows}
        </div>
      `;
    }).join('');

    taskRatioEl.innerHTML = relLegend + (blocksHtml || `<p style="color:var(--text-muted); font-size:0.84rem;">Keine Aufgaben vorhanden.</p>`);
  }

  const tasksHeading = document.getElementById('timeStudioTasksHeading');
  const tasksCountBadge = document.getElementById('timeStudioTasksCountBadge');
  const tasksContainer = document.getElementById('timeStudioTasksContainer');

  if (tasksHeading) tasksHeading.textContent = `📋 Aufgaben in ${weekOneLine}`;
  if (tasksCountBadge) tasksCountBadge.textContent = `${completedTasks}/${totalTasks} erledigt • ${formatDurationHM(totalWeekSec)}`;

  if (tasksContainer) {
    tasksContainer.innerHTML = moduleBreakdown.map(m => {
      const itemsHtml = m.entries.length === 0
        ? `<p style="color:var(--text-muted); font-size:0.8rem;">Keine Aufgaben in diesem Fach.</p>`
        : `<ul class="task-list">${m.entries.map(e => {
            const taskKey = `${e.weekIdx}::${e.shortName}::${e.itemIdx}`;
            const isSelected = pomodoroState.linkedTaskKey === taskKey || customTimerState.linkedTaskKey === taskKey;
            const isRunningThis = activeTaskTimer &&
              activeTaskTimer.weekIdx === e.weekIdx &&
              activeTaskTimer.shortName === e.shortName &&
              activeTaskTimer.itemIdx === e.itemIdx;
            const relBadge = e.relation === 'ahead'
              ? `<span class="worked-ahead-tag">⚡ Vorgearbeitet (${escapeHtml(e.sourceWeekShort)})</span>`
              : (e.relation === 'behind' ? `<span class="worked-behind-tag">↩️ Nachgearbeitet (${escapeHtml(e.sourceWeekShort)})</span>` : '');
            const inProgBadge = (!e.item.done && e.item.inProgress)
              ? `<span class="inprogress-tag">⏳ Angefangen</span>`
              : '';
            const statusCls = e.relation === 'ahead'
              ? 'task-worked-ahead'
              : (e.relation === 'behind' ? 'task-worked-behind' : getTaskVisualStatusClass(e.weekIdx, e.item));
            const statusClass = `${statusCls} ${(isRunningThis || isSelected) ? 'timer-running' : ''}`;
            const totalHint = e.totalTaskSec > e.sec
              ? `<span style="font-size:0.68rem; color:var(--text-muted); font-weight:600;">(Gesamt: ${formatDurationHM(e.totalTaskSec)})</span>`
              : '';

            const taskDocs = typeof getDocsForTask === 'function'
              ? getDocsForTask(e.weekIdx, e.shortName, e.cleanText)
              : [];
            const folderKey = `ts_${e.weekIdx}_${e.shortName.replace(/\s+/g, '')}_${e.itemIdx}`;
            const docsChipsHtml = typeof renderTaskDocChipsHtml === 'function'
              ? renderTaskDocChipsHtml(taskDocs, folderKey)
              : '';

            return `
              <li class="task-item ${statusClass}" onclick="prepareTaskInTimeStudio(${e.weekIdx}, '${escapeAttr(e.shortName)}', ${e.itemIdx}, event, 'pomodoro')">
                <div class="task-main-row">
                  <input type="checkbox" class="task-checkbox" ${e.item.done ? 'checked' : ''} onclick="event.stopPropagation();" onchange="toggleTaskDone(${e.weekIdx}, '${escapeAttr(e.shortName)}', ${e.itemIdx})">
                  <span class="task-text">
                    ${escapeHtml(e.cleanText)} ${relBadge} ${inProgBadge}
                    <span class="task-time-badge" data-live-week-time="${escapeAttr(taskKey)}">⏱️ ${formatDurationHM(e.sec)}</span>
                    ${totalHint}
                  </span>
                  <button type="button"
                          class="btn btn-outline btn-sm"
                          onclick="openEditTaskTimeModal(${e.weekIdx}, '${escapeAttr(e.shortName)}', ${e.itemIdx}, event)">
                    ✏️
                  </button>
                  <button type="button"
                          class="btn btn-danger-outline btn-sm"
                          onclick="resetSingleTaskTime(${e.weekIdx}, '${escapeAttr(e.shortName)}', ${e.itemIdx}, event)">
                    ↺ 0
                  </button>
                </div>
                ${docsChipsHtml}
              </li>
            `;
          }).join('')}</ul>`;

      return `
        <div class="module-focus-card" style="margin-bottom:0; border-left-color:${m.color};">
          <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
            <h4 style="margin-bottom:0;">${escapeHtml(m.shortName)} – ${escapeHtml(m.fullName)}</h4>
            <span style="font-size:0.75rem; font-weight:700; color:var(--primary-dark);">⏱️ ${formatDurationHM(m.sec)}</span>
          </div>
          ${itemsHtml}
        </div>
      `;
    }).join('');
  }

  const viewTimeEl = document.getElementById('viewTime');
  if (viewTimeEl) {
    let aheadBehindEl = document.getElementById('timeStudioAheadBehindAnalysis');
    if (!aheadBehindEl) {
      aheadBehindEl = document.createElement('div');
      aheadBehindEl.id = 'timeStudioAheadBehindAnalysis';
      aheadBehindEl.className = 'ahead-behind-analysis-card';
      viewTimeEl.appendChild(aheadBehindEl);
    }

    let semAheadSec = 0;
    let semBehindSec = 0;
    let semTotalSec = 0;
    appState.weeks.forEach((w, twIdx) => {
      appState.modules.forEach(mod => {
        (w.cells?.[mod.shortName] || []).forEach((it, iIdx) => {
          const logs = getTaskEffectiveTimeLogs(it, twIdx, mod.shortName, iIdx, true);
          for (const [isoDay, s] of Object.entries(logs)) {
            semTotalSec += s;
            const lw = findWeekIndexByDate(new Date(`${isoDay}T12:00:00`));
            if (lw !== -1) {
              if (lw < twIdx) semAheadSec += s;
              else if (lw > twIdx) semBehindSec += s;
            }
          }
        });
      });
    });

    const pPct = totalWeekSec > 0 ? Math.round((plannedWeekSec / totalWeekSec) * 100) : 0;
    const aPct = totalWeekSec > 0 ? Math.round((aheadWeekSec / totalWeekSec) * 100) : 0;
    const bPct = totalWeekSec > 0 ? Math.round((behindWeekSec / totalWeekSec) * 100) : 0;

    const buildModChips = (mapObj) => Object.entries(mapObj).map(([mn, sec]) => {
      const mi = appState.modules.findIndex(mm => mm.shortName === mn);
      return `<span class="ahead-behind-mod-chip"><i class="ratio-swatch" style="background:${getModuleBaseColor(Math.max(0, mi))};"></i>${escapeHtml(mn)}: ${formatDurationHM(sec)}</span>`;
    }).join('');

    const buildRelRows = (arr, dirLbl) => arr.length === 0
      ? `<div style="font-size:0.78rem; color:var(--text-muted);">Keine ${dirLbl} Zeit in dieser Woche.</div>`
      : arr.map(e => `
        <div class="ahead-behind-item-row" onclick="prepareTaskInTimeStudio(${e.weekIdx}, '${escapeAttr(e.shortName)}', ${e.itemIdx}, event, 'pomodoro')">
          <div style="min-width:0;">
            <div style="font-weight:700; color:var(--text-main); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(e.shortName)}: ${escapeHtml(e.cleanText)}</div>
            <div style="font-size:0.71rem; color:var(--text-muted);">aus ${escapeHtml(e.sourceWeekShort)}${e.workedDaysLabel ? ` • Tage: ${escapeHtml(e.workedDaysLabel)}` : ''}</div>
          </div>
          <strong style="flex-shrink:0;">${formatDurationHM(e.sec)}</strong>
        </div>
      `).join('');

    aheadBehindEl.innerHTML = `
      <div style="font-weight:800; color:var(--primary-dark); font-size:0.94rem;">⚖️ Extra-Analyse: Vorgearbeitet &amp; Nachgearbeitet (${escapeHtml(weekOneLine)})</div>
      <div class="ahead-behind-stacked-bar">
        <div class="ahead-behind-stacked-seg" style="width:${pPct}%; background:var(--primary, #C66A7A);" title="Planmäßig: ${formatDurationHM(plannedWeekSec)}"></div>
        <div class="ahead-behind-stacked-seg" style="width:${aPct}%; background:${WORKED_AHEAD_COLOR};" title="Vorgearbeitet: ${formatDurationHM(aheadWeekSec)}"></div>
        <div class="ahead-behind-stacked-seg" style="width:${bPct}%; background:${WORKED_BEHIND_COLOR};" title="Nachgearbeitet: ${formatDurationHM(behindWeekSec)}"></div>
      </div>
      <div class="ahead-behind-summary-row">
        <span><i class="ratio-swatch" style="background:var(--primary, #C66A7A); vertical-align:middle; margin-right:4px;"></i>Planmäßig: ${formatDurationHM(plannedWeekSec)} (${pPct}%)</span>
        <span style="color:#6d28d9;">⚡ Vorgearbeitet: ${formatDurationHM(aheadWeekSec)} (${aPct}%)</span>
        <span style="color:#0369a1;">↩️ Nachgearbeitet: ${formatDurationHM(behindWeekSec)} (${bPct}%)</span>
      </div>
      <div class="ahead-behind-grid">
        <div class="ahead-behind-col ahead">
          <div class="ahead-behind-col-header"><span>⚡ Vorgearbeitet</span><span>${formatDurationHM(aheadWeekSec)} (${aPct}%)</span></div>
          ${aheadEntries.length > 0 ? `<div class="ahead-behind-mod-chips">${buildModChips(aheadByMod)}</div>` : ''}
          ${buildRelRows(aheadEntries, 'vorgearbeitete')}
        </div>
        <div class="ahead-behind-col behind">
          <div class="ahead-behind-col-header"><span>↩️ Nachgearbeitet</span><span>${formatDurationHM(behindWeekSec)} (${bPct}%)</span></div>
          ${behindEntries.length > 0 ? `<div class="ahead-behind-mod-chips">${buildModChips(behindByMod)}</div>` : ''}
          ${buildRelRows(behindEntries, 'nachgearbeitete')}
        </div>
      </div>
      <div class="ahead-behind-semester-footer">
        <span>📊 <strong>Semester gesamt:</strong> ${formatDurationHM(semTotalSec)}</span>
        <span>⚡ Vorgearbeitet gesamt: <strong>${formatDurationHM(semAheadSec)}</strong> · ↩️ Nachgearbeitet gesamt: <strong>${formatDurationHM(semBehindSec)}</strong></span>
      </div>
    `;

    let bottomOverviewEl = document.getElementById('timeStudioAllTrackedWeeksOverview');
    if (!bottomOverviewEl) {
      bottomOverviewEl = document.createElement('div');
      bottomOverviewEl.id = 'timeStudioAllTrackedWeeksOverview';
      bottomOverviewEl.className = 'time-bar-card';
      bottomOverviewEl.style.marginTop = '18px';
      viewTimeEl.appendChild(bottomOverviewEl);
    }

    const trackedWeekColumns = [];
    appState.weeks.forEach((w, twIdx) => {
      let wSec = 0;
      const segments = [];
      appState.modules.forEach((mod, mIdx) => {
        const modColor = getModuleBaseColor(mIdx);
        let mSec = 0;
        appState.weeks.forEach((sw, swIdx) => {
          (sw.cells?.[mod.shortName] || []).forEach((it, iIdx) => {
            mSec += getTaskSecondsInWeek(it, swIdx, twIdx, mod.shortName, iIdx).totalSec;
          });
        });
        if (mSec > 0) {
          wSec += mSec;
          segments.push({ label: mod.shortName, color: modColor, sec: mSec });
        }
      });
      if (wSec > 0) {
        const fullLabel = w.weekLabel.replace(/\n/g, ' ');
        const shortLabel = w.weekLabel.split('\n')[0].trim();
        trackedWeekColumns.push({
          label: fullLabel,
          shortLabel: shortLabel,
          totalSec: wSec,
          segments: segments
        });
      }
    });

    if (trackedWeekColumns.length === 0) {
      bottomOverviewEl.innerHTML = `
        <div style="font-weight:800; color:var(--primary-dark); font-size:0.92rem;">📊 Wochenübersicht aller Wochen mit Zeiterfassung</div>
        <p style="font-size:0.8rem; color:var(--text-muted); margin-top:6px;">Noch in keiner Woche Zeit erfasst. Starte einen Timer oder trage eine Zeit ein, um den Wochenvergleich zu sehen.</p>
      `;
    } else {
      const maxWeekSec = Math.max(1, ...trackedWeekColumns.map(x => x.totalSec));
      bottomOverviewEl.innerHTML = `
        <div style="font-weight:800; color:var(--primary-dark); font-size:0.92rem; margin-bottom:4px;">
          📊 Wochenübersicht aller Wochen mit Zeiterfassung (${trackedWeekColumns.length})
        </div>
        ${buildVerticalStackedBarChartHtml(trackedWeekColumns, maxWeekSec)}
      `;
    }
  }
}

function switchTab(tabName, options = {}) {
  const prevTab = currentTab;
  if (prevTab && prevTab !== tabName && !isRestoringTabScroll && Object.prototype.hasOwnProperty.call(tabScrollPositions, prevTab)) {
    tabScrollPositions[prevTab] = getAppScrollTop();
  }

  isRestoringTabScroll = true;
  if (tabScrollUnlockTimer) {
    clearTimeout(tabScrollUnlockTimer);
    tabScrollUnlockTimer = null;
  }

  const targetY = options.forceTop
    ? 0
    : (Object.prototype.hasOwnProperty.call(tabScrollPositions, tabName) ? tabScrollPositions[tabName] : 0);
  if (options.forceTop && Object.prototype.hasOwnProperty.call(tabScrollPositions, tabName)) {
    tabScrollPositions[tabName] = 0;
  }

  applyScrollPositionImmediate(0);

  currentTab = tabName;
  const isDocsView = (tabName === 'docs');
  const isTimeView = (tabName === 'time');

  document.getElementById('viewTable')?.classList.toggle('hidden', tabName !== 'table');
  document.getElementById('viewTime')?.classList.toggle('hidden', !isTimeView);
  document.getElementById('viewFocus')?.classList.toggle('hidden', tabName !== 'focus');
  document.getElementById('viewDocs')?.classList.toggle('hidden', !isDocsView);
  document.getElementById('viewEmail')?.classList.toggle('hidden', tabName !== 'email');

  const filtersEl = document.getElementById('tableFilters');
  if (filtersEl) {
    filtersEl.classList.remove('hidden');
    filtersEl.classList.toggle('hidden-keep-height', tabName !== 'table');
  }

  document.getElementById('dashboardCards')?.classList.toggle('hidden', isDocsView || isTimeView);
  document.getElementById('topIntegrationStrip')?.classList.toggle('hidden', isDocsView);
  document.getElementById('pomodoroTimerBar')?.classList.toggle('hidden', isDocsView || isTimeView);

  const mobileBanner = document.getElementById('mobileCurrentWeekBanner');
  if (mobileBanner) {
    mobileBanner.style.display = (tabName === 'table') ? '' : 'none';
  }

  ['table', 'time', 'focus', 'docs', 'email'].forEach(t => {
    const cap = t.charAt(0).toUpperCase() + t.slice(1);
    document.getElementById(`tabBtn${cap}`)?.classList.toggle('active', tabName === t);
    document.getElementById(`iosTab${cap}`)?.classList.toggle('active', tabName === t);
    document.getElementById(`drawerTab${cap}`)?.classList.toggle('active', tabName === t);
  });

  updateStickyOffsets();
  renderAll();
  if (options.focusStudioCard && isTimeView) {
    scrollToTimeStudioCard();
  } else {
    setAppScrollTop(targetY, true);
  }
}

function openModuleDocsDirectly(shortName, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const sel = document.getElementById('docsModuleFilter');
  if (sel) sel.value = shortName;
  switchTab('docs', { forceTop: true });
}

function setModuleFilter(shortName) {
  activeModuleFilter = (activeModuleFilter === shortName) ? null : shortName;
  const clearBtn = document.getElementById('clearModuleFilterBtn');
  if (clearBtn) {
    clearBtn.style.display = activeModuleFilter ? 'inline-flex' : 'none';
  }
  if (currentTab !== 'table') {
    switchTab('table');
  } else {
    renderAll();
  }
}

function populateDocsFilterDropdowns() {
  const filterMod = document.getElementById('docsModuleFilter');
  if (filterMod && appState?.modules) {
    filterMod.innerHTML = `<option value="all">Alle Module anzeigen</option>` +
      appState.modules.map(m => `<option value="${escapeAttr(m.shortName)}">${escapeHtml(m.shortName)} – ${escapeHtml(m.fullName)}</option>`).join('');
  }
}

function closeAllTaskActionMenus() {
  document.querySelectorAll('.task-dropdown-menu.open').forEach(el => el.classList.remove('open'));
  document.querySelectorAll('.task-menu-btn.active').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.menu-open-parent, .menu-open-cell, .menu-open-row').forEach(el => {
    el.classList.remove('menu-open-parent', 'menu-open-cell', 'menu-open-row');
  });
}

function toggleTaskActionMenu(event, menuId) {
  event.stopPropagation();
  const menu = document.getElementById(menuId);
  if (!menu) return;
  const isAlreadyOpen = menu.classList.contains('open');
  if (typeof closeAllDocActionMenus === 'function') closeAllDocActionMenus();
  closeAllTaskActionMenus();
  if (!isAlreadyOpen) {
    menu.classList.add('open');
    event.currentTarget.classList.add('active');
    menu.closest('.task-item')?.classList.add('menu-open-parent');
    menu.closest('td')?.classList.add('menu-open-cell');
    menu.closest('tr')?.classList.add('menu-open-row');
  }
}

function buildTaskActionMenuHtml(wIdx, shortName, idx, item, prefix = 'tbl') {
  const menuId = `taskMenu_${prefix}_${wIdx}_${shortName.replace(/\s+/g, '')}_${idx}`;
  const inProgLabel = item.inProgress && !item.done ? '⬜ „Angefangen“ aufheben' : '⏳ Als angefangen markieren';
  const isTrackingThis = activeTaskTimer &&
    activeTaskTimer.weekIdx === wIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === idx;
  const timerLabel = isTrackingThis ? '⏹️ Aufzeichnung stoppen' : '⏱️ Zeiterfassung öffnen';

  return `
    <div class="task-menu-wrapper" onclick="event.stopPropagation();">
      <button type="button" class="task-menu-btn" title="Optionen" onclick="toggleTaskActionMenu(event, '${escapeAttr(menuId)}')">⋮</button>
      <div class="task-dropdown-menu" id="${escapeAttr(menuId)}" onclick="event.stopPropagation()">
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); prepareTaskInTimeStudio(${wIdx}, '${escapeAttr(shortName)}', ${idx}, null, 'pomodoro')">
          <span>⏱️</span> <span>${timerLabel}</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); openEditTaskTimeModal(${wIdx}, '${escapeAttr(shortName)}', ${idx}, event)">
          <span>✏️⏱️</span> <span>Zeit bearbeiten / zurücksetzen</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); openUploadDocForTask(${wIdx}, '${escapeAttr(shortName)}', ${idx}, event)">
          <span>📎</span> <span>Dokument zu dieser Aufgabe hochladen</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); toggleTaskInProgress(${wIdx}, '${escapeAttr(shortName)}', ${idx})">
          <span>${inProgLabel}</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); moveTaskOrder(${wIdx}, '${escapeAttr(shortName)}', ${idx}, -1)">
          <span>↑</span> <span>Nach oben verschieben</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); moveTaskOrder(${wIdx}, '${escapeAttr(shortName)}', ${idx}, 1)">
          <span>↓</span> <span>Nach unten verschieben</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); openEditTaskModal(${wIdx}, '${escapeAttr(shortName)}', ${idx})">
          <span>✏️</span> <span>Aufgabe bearbeiten</span>
        </button>
        <button type="button" class="task-menu-item danger-item" onclick="closeAllTaskActionMenus(); deleteTaskItem(${wIdx}, '${escapeAttr(shortName)}', ${idx})">
          <span>🗑️</span> <span>Aufgabe löschen</span>
        </button>
      </div>
    </div>
  `;
}

function renderAll() {
  if (!appState) return;
  const stats = calculateStats();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveClockDisplay();
  updateLiveTrackingBanner();

  if (currentTab !== 'docs' && currentTab !== 'time') {
    renderDashboard(stats);
  }
  if (currentTab === 'table') {
    renderTable(stats);
  } else if (currentTab === 'time') {
    renderTimeStudioView();
  } else if (currentTab === 'focus') {
    renderFocusView();
  } else if (currentTab === 'docs') {
    renderModuleDocsView();
  } else if (currentTab === 'email') {
    renderEmailPreview();
  }
}

function renderDashboard(stats) {
  const statusEl = document.getElementById('overallStatusText');
  if (statusEl) {
    const inProgInfo = stats.overallInProgress > 0 ? `, ${stats.overallInProgress} angefangen` : '';
    statusEl.textContent = `Gesamtfortschritt: ${stats.overallPct} % (${stats.overallCompleted}/${stats.overallTotal} erledigt${inProgInfo})`;
  }
  const container = document.getElementById('dashboardCards');
  if (!container) return;

  const cw = stats.currentWeekStats;
  const currentWeekCardHtml = cw ? `
    <div class="current-week-progress-card" onclick="switchTab('time', { focusStudioCard: true })" title="Klicken für Zeiterfassung, Pomodoro & Wochenkreis">
      <div class="cw-ring" style="--cw-pct: ${cw.pct};">
        <span>${cw.pct}%</span>
      </div>
      <div class="cw-details">
        <div class="cw-header-row">
          <span>📍 Aktuelle Woche: ${escapeHtml(cw.weekLabel)}</span>
          <span>
            ${cw.completed}/${cw.total} erledigt${cw.inProgress > 0 ? ` • ⏳ ${cw.inProgress}` : ''}
            ${cw.elapsedSec > 0 ? ` • ⏱️ ${formatDurationHM(cw.elapsedSec)}` : ''}
          </span>
        </div>
        <div class="progress-track">
          <div class="progress-fill" style="width: ${cw.pct}%;"></div>
        </div>
      </div>
    </div>
  ` : '';

  const modCardsHtml = appState.modules.map((mod, mIdx) => {
    const s = stats.moduleStats[mod.shortName];
    const isActive = activeModuleFilter === mod.shortName ? 'active-filter' : '';
    const inProgSub = s.inProgress > 0 ? ` • ⏳ ${s.inProgress}` : '';
    const modColor = getModuleBaseColor(mIdx);
    return `
      <div class="stat-card ${isActive}" onclick="setModuleFilter('${escapeAttr(mod.shortName)}')" title="Klicken, um nach ${escapeAttr(mod.fullName)} zu filtern">
        <div>
          <div class="stat-card-header">
            <span class="stat-title" style="color:${modColor};">${escapeHtml(mod.shortName)}</span>
            <span class="stat-pct" style="color:${modColor};">${s.pct}%</span>
          </div>
          <div class="stat-sub">${escapeHtml(mod.fullName)} (${s.completed}/${s.total}${inProgSub})</div>
          <div class="progress-track">
            <div class="progress-fill" style="width: ${s.pct}%; background:${modColor};"></div>
          </div>
        </div>
        <div class="stat-doc-bar">
          <span>📁 ${s.docCount} Datei(en)</span>
          <button type="button" class="stat-doc-btn" onclick="openModuleDocsDirectly('${escapeAttr(mod.shortName)}', event)">Speicher</button>
        </div>
      </div>
    `;
  }).join('');

  container.innerHTML = currentWeekCardHtml + modCardsHtml;
}

function ensureMobileCurrentWeekBanner(currentWeekIdx) {
  const viewTable = document.getElementById('viewTable');
  if (!viewTable) return;
  let banner = document.getElementById('mobileCurrentWeekBanner');
  if (!banner) {
    banner = document.createElement('div');
    banner.id = 'mobileCurrentWeekBanner';
    banner.className = 'mobile-current-week-banner no-print';
    viewTable.parentElement.insertBefore(banner, viewTable);
  }
  banner.style.display = (currentTab === 'table') ? '' : 'none';
  const idx = currentWeekIdx !== -1 ? currentWeekIdx : 0;
  const week = appState.weeks[idx];
  const isCompact = (localStorage.getItem(MOBILE_LAYOUT_KEY) || 'compact') === 'compact';
  const layoutBtnLabel = isCompact ? '📋 Zu Liste' : '📐 Zu Kompakt';
  if (week) {
    const oneLine = week.weekLabel.replace(/\n/g, ' ');
    banner.innerHTML = `
      <span>📍 ${escapeHtml(oneLine)}</span>
      <div style="display:flex; gap:6px; align-items:center;">
        <button type="button" class="btn btn-header btn-sm" id="mobileBannerLayoutBtn" onclick="toggleMobileLayoutStyle()">${layoutBtnLabel}</button>
        <button type="button" class="btn btn-header btn-sm" onclick="handleGooglePrimaryClick()">🔄 Sync</button>
      </div>
    `;
  }
}

function renderTable(stats) {
  const thead = document.getElementById('tableHead');
  const tbody = document.getElementById('tableBody');
  const tfoot = document.getElementById('tableFoot');
  if (!thead || !tbody || !tfoot || !appState || !Array.isArray(appState.weeks)) return;

  updateStickyOffsets();

  const visibleModules = activeModuleFilter
    ? appState.modules.filter(m => m.shortName === activeModuleFilter)
    : appState.modules;

  thead.innerHTML = `
    <tr>
      <th>Semesterwoche</th>
      ${visibleModules.map(m => `<th>${escapeHtml(m.shortName)}<br><small style="font-weight:400; opacity:0.9;">${escapeHtml(m.fullName)}</small></th>`).join('')}
    </tr>
    <tr class="general-docs-row">
      <td>📌 Allgemeine Modul-Unterlagen<br><small style="font-weight:500; opacity:0.8;">(Formelsammlung &amp; Allgemein)</small></td>
      ${visibleModules.map(m => `
        <td data-module="${escapeAttr(m.shortName + ' (Allgemein)')}"
            ondragover="handleCellDragOver(event)"
            ondragleave="handleCellDragLeave(event)"
            ondrop="handleGeneralCellDrop(event, '${escapeAttr(m.shortName)}')">
          ${typeof renderGeneralModuleDocsCellHtml === 'function' ? renderGeneralModuleDocsCellHtml(m.shortName) : ''}
        </td>
      `).join('')}
    </tr>
  `;

  const searchVal = (document.getElementById('searchInput')?.value || '').trim().toLowerCase();
  const statusFilter = document.getElementById('statusFilter')?.value || 'all';
  const currentWeekIdx = findWeekIndexByDate(new Date());
  ensureMobileCurrentWeekBanner(currentWeekIdx);

  let rowsHtml = '';

  appState.weeks.forEach((week, wIdx) => {
    if (!week || !week.cells) return;
    try {
      const isCurrentWeek = (wIdx === currentWeekIdx);
      const rowClass = `${wIdx % 2 === 0 ? 'even-row' : 'odd-row'} ${isCurrentWeek ? 'current-week-row' : ''}`;
      let rowHasMatch = !searchVal && statusFilter === 'all';
      let cellsHtml = '';
      const mondayIso = getWeekMondayDateString(wIdx);
      const mondayDE = formatIsoDateDE(mondayIso);

      visibleModules.forEach(mod => {
        const allItems = Array.isArray(week.cells[mod.shortName]) ? week.cells[mod.shortName] : [];
        const filteredItems = allItems
          .map((item, idx) => ({ item, idx }))
          .filter(({ item }) => {
            if (!item || typeof item.text !== 'string') return false;
            if (statusFilter === 'open' && (item.done || item.inProgress)) return false;
            if (statusFilter === 'in_progress' && (!item.inProgress || item.done)) return false;
            if (statusFilter === 'done' && !item.done) return false;
            if (searchVal && !item.text.toLowerCase().includes(searchVal)) return false;
            return true;
          });

        if (filteredItems.length > 0) rowHasMatch = true;

        const allDone = allItems.length > 0 && allItems.every(i => i.done);
        const cellClass = allItems.length === 0 ? 'empty-cell' : (allDone ? 'completed-cell' : '');
        const dropAttrs = `ondragover="handleCellDragOver(event)" ondragleave="handleCellDragLeave(event)" ondrop="handleCellDrop(event, ${wIdx}, '${escapeAttr(mod.shortName)}')"`;
        const shownDocIds = new Set();

        if (filteredItems.length === 0) {
          const remainingDocs = typeof getRemainingWeekDocs === 'function'
            ? getRemainingWeekDocs(wIdx, mod.shortName, shownDocIds)
            : [];
          const remainingDocsHtml = typeof renderUnassignedWeekDocsHtml === 'function'
            ? renderUnassignedWeekDocsHtml(remainingDocs)
            : '';
          if (remainingDocs.length > 0) rowHasMatch = true;

          cellsHtml += `
            <td class="${cellClass}" data-module="${escapeAttr(mod.shortName)}" ${dropAttrs}>
              <span class="empty-dash">–</span>
              ${remainingDocsHtml}
              <button class="add-task-btn" onclick="openTaskModal(${wIdx}, '${escapeAttr(mod.shortName)}')">+ Aufgabe</button>
            </td>
          `;
        } else {
          const listHtml = filteredItems.map(({ item, idx }) => {
            const cleanItemText = stripModuleBracketsFromText(item.text, mod.shortName);
            const isTestat = /testat\s*\d+/i.test(cleanItemText);
            const badgeHtml = isTestat ? `<span class="testat-tag">TESTAT</span>` : '';
            const inProgBadge = (!item.done && item.inProgress) ? `<span class="inprogress-tag">⏳ Angefangen</span>` : '';
            const elapsedSec = getTaskElapsedSeconds(item, wIdx, mod.shortName, idx);
            const isRunningThis = activeTaskTimer &&
              activeTaskTimer.weekIdx === wIdx &&
              activeTaskTimer.shortName === mod.shortName &&
              activeTaskTimer.itemIdx === idx;
            const taskKey = `${wIdx}::${mod.shortName}::${idx}`;
            const timeBadgeHtml = elapsedSec > 0
              ? `<span class="task-time-badge" data-live-task-time="${escapeAttr(taskKey)}">⏱️ ${formatDurationHM(elapsedSec)}</span>`
              : '';
            const statusCls = getTaskVisualStatusClass(wIdx, item);
            const statusClass = `${statusCls} ${isRunningThis ? 'timer-running' : ''}`;

            const taskDocs = typeof getDocsForTask === 'function'
              ? getDocsForTask(wIdx, mod.shortName, cleanItemText)
              : [];
            taskDocs.forEach(d => {
              if (d && d.id) shownDocIds.add(d.id);
            });

            const folderKey = `tbl_${wIdx}_${mod.shortName.replace(/\s+/g, '')}_${idx}`;
            const docsChipsHtml = typeof renderTaskDocChipsHtml === 'function'
              ? renderTaskDocChipsHtml(taskDocs, folderKey)
              : '';
            const actionMenuHtml = buildTaskActionMenuHtml(wIdx, mod.shortName, idx, item, 'tbl');

            return `
              <li class="task-item ${statusClass}"
                  draggable="true"
                  onclick="prepareTaskInTimeStudio(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, 'pomodoro')"
                  ondragstart="handleTaskDragStart(event, ${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})"
                  ondragend="handleTaskDragEnd(event)"
                  ondragover="handleTaskDragOverItem(event)"
                  ondragleave="handleTaskDragLeaveItem(event)"
                  ondrop="handleTaskDropOnItem(event, ${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                <div class="task-main-row">
                  <span class="drag-handle" onclick="event.stopPropagation();" title="Ziehen zum Verschieben (nimmt angehängte Dateien automatisch mit!)">⠿</span>
                  <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} onclick="event.stopPropagation();" onchange="toggleTaskDone(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                  <span class="task-text">
                    ${escapeHtml(cleanItemText)} ${inProgBadge} ${badgeHtml} ${timeBadgeHtml}
                  </span>
                  ${actionMenuHtml}
                </div>
                ${docsChipsHtml}
              </li>
            `;
          }).join('');

          const remainingDocs = typeof getRemainingWeekDocs === 'function'
            ? getRemainingWeekDocs(wIdx, mod.shortName, shownDocIds)
            : [];
          const remainingDocsHtml = typeof renderUnassignedWeekDocsHtml === 'function'
            ? renderUnassignedWeekDocsHtml(remainingDocs)
            : '';
          if (remainingDocs.length > 0) rowHasMatch = true;

          cellsHtml += `
            <td class="${cellClass}" data-module="${escapeAttr(mod.shortName)}" ${dropAttrs}>
              <ul class="task-list">${listHtml}</ul>
              ${remainingDocsHtml}
              <button class="add-task-btn" onclick="openTaskModal(${wIdx}, '${escapeAttr(mod.shortName)}')">+ Aufgabe</button>
            </td>
          `;
        }
      });

      if (rowHasMatch) {
        const currentBadge = isCurrentWeek ? `<span class="week-badge-current">📍 Aktuelle Woche</span>` : '';
        rowsHtml += `
          <tr class="${rowClass}">
            <td class="week-col">
              <div>
                <span>${escapeHtml(week.weekLabel || '')}</span>
                <span class="week-mon-hint">Mo: ${mondayDE}</span>
              </div>
              ${currentBadge}
            </td>
            ${cellsHtml}
          </tr>
        `;
      }
    } catch (weekErr) {
      console.warn(`Fehler beim Rendern von Woche ${wIdx}:`, weekErr);
    }
  });

  tbody.innerHTML = rowsHtml || `<tr><td colspan="${visibleModules.length + 1}" style="text-align:center; padding: 24px;">Keine passenden Aufgaben für diesen Filter gefunden.</td></tr>`;

  tfoot.innerHTML = `
    <tr class="summary-quote-row">
      <td>📊 Lernfortschritt (%)</td>
      ${visibleModules.map(m => {
        const s = stats.moduleStats[m.shortName];
        return `<td data-module="${escapeAttr(m.shortName)}">${s.pct} % (${s.completed}/${s.total})</td>`;
      }).join('')}
    </tr>
    <tr class="summary-bar-row">
      <td>📈 Fortschritts-Balken</td>
      ${visibleModules.map((m, mIdx) => {
        const s = stats.moduleStats[m.shortName];
        const modColor = getModuleBaseColor(mIdx);
        return `
          <td data-module="${escapeAttr(m.shortName)}">
            <div class="progress-track">
              <div class="progress-fill" style="width: ${s.pct}%; background:${modColor};"></div>
            </div>
          </td>
        `;
      }).join('')}
    </tr>
  `;
}

function handleTaskDragStart(event, weekIdx, shortName, itemIdx) {
  draggedDocId = null;
  draggedDocFolderGroup = null;
  draggedTaskInfo = { weekIdx, shortName, itemIdx };
  event.currentTarget.classList.add('dragging');
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', JSON.stringify(draggedTaskInfo));
}

function handleTaskDragEnd(event) {
  event.currentTarget.classList.remove('dragging');
  if (typeof stopDragAutoScroll === 'function') stopDragAutoScroll();
  document.querySelectorAll('.drag-over-cell, .drag-over-item, .doc-drop-target, .doc-chip-reorder-target').forEach(el => {
    el.classList.remove('drag-over-cell', 'drag-over-item', 'doc-drop-target', 'doc-chip-reorder-target');
  });
}

function handleCellDragOver(event) {
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  event.currentTarget.classList.add('drag-over-cell');
}

function handleCellDragLeave(event) {
  event.currentTarget.classList.remove('drag-over-cell');
}

function handleTaskDragOverItem(event) {
  event.preventDefault();
  event.stopPropagation();
  if (draggedDocId || draggedDocFolderGroup || (event.dataTransfer?.types && event.dataTransfer.types.includes('Files'))) {
    event.currentTarget.classList.add('doc-drop-target');
  } else {
    event.currentTarget.classList.add('drag-over-item');
  }
}

function handleTaskDragLeaveItem(event) {
  event.currentTarget.classList.remove('drag-over-item', 'doc-drop-target');
}

async function handleTaskDropOnItem(event, targetWeekIdx, targetMod, targetItemIdx) {
  event.preventDefault();
  event.stopPropagation();
  if (typeof stopDragAutoScroll === 'function') stopDragAutoScroll();
  event.currentTarget.classList.remove('drag-over-item', 'doc-drop-target');
  const week = appState.weeks[targetWeekIdx];
  const taskItem = week?.cells?.[targetMod]?.[targetItemIdx];
  const cleanTask = taskItem ? stripModuleBracketsFromText(taskItem.text, targetMod) : '';
  if (event.dataTransfer?.files && event.dataTransfer.files.length > 0 && week) {
    await handleDirectExternalFilesDropInCell(event.dataTransfer.files, targetMod, week.weekLabel, cleanTask);
    return;
  }
  const rawData = event.dataTransfer?.getData('text/plain') || '';
  if (draggedDocFolderGroup || rawData.startsWith('DOCFOLDER:')) {
    const ids = draggedDocFolderGroup || JSON.parse(rawData.replace('DOCFOLDER:', '') || '[]');
    draggedDocFolderGroup = null;
    await assignDocToTaskByDragDrop(ids, targetWeekIdx, targetMod, targetItemIdx);
    return;
  }
  if (draggedDocId || rawData.startsWith('DOC:')) {
    const docId = draggedDocId || rawData.replace('DOC:', '');
    draggedDocId = null;
    await assignDocToTaskByDragDrop(docId, targetWeekIdx, targetMod, targetItemIdx);
    return;
  }
  await executeTaskMove(targetWeekIdx, targetMod, targetItemIdx);
}

async function handleCellDrop(event, targetWeekIdx, targetMod) {
  event.preventDefault();
  if (typeof stopDragAutoScroll === 'function') stopDragAutoScroll();
  event.currentTarget.classList.remove('drag-over-cell');
  const week = appState.weeks[targetWeekIdx];
  if (!week) return;
  if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
    await handleDirectExternalFilesDropInCell(event.dataTransfer.files, targetMod, week.weekLabel, '');
    return;
  }
  const rawData = event.dataTransfer?.getData('text/plain') || '';
  if (draggedDocFolderGroup || rawData.startsWith('DOCFOLDER:')) {
    const ids = draggedDocFolderGroup || JSON.parse(rawData.replace('DOCFOLDER:', '') || '[]');
    draggedDocFolderGroup = null;
    await assignDocIdsToTarget(ids, targetMod, week.weekLabel, '');
    showToast(`📂 Ordner (${ids.length} Dateien) in ${targetMod} (${getWeekShortName(targetWeekIdx)}) abgelegt!`);
    return;
  }
  if (draggedDocId || rawData.startsWith('DOC:')) {
    const docId = draggedDocId || rawData.replace('DOC:', '');
    draggedDocId = null;
    await assignDocIdsToTarget([docId], targetMod, week.weekLabel, '');
    showToast(`📁 Dokument in Spalte ${targetMod} (${getWeekShortName(targetWeekIdx)}) abgelegt.`);
    return;
  }
  const targetList = week.cells[targetMod] || [];
  await executeTaskMove(targetWeekIdx, targetMod, targetList.length);
}

async function executeTaskMove(targetWeekIdx, targetMod, targetIndex) {
  if (!draggedTaskInfo) return;
  const { weekIdx: srcWeekIdx, shortName: srcMod, itemIdx: srcIdx } = draggedTaskInfo;
  draggedTaskInfo = null;
  if (activeTaskTimer && activeTaskTimer.weekIdx === srcWeekIdx && activeTaskTimer.shortName === srcMod && activeTaskTimer.itemIdx === srcIdx) {
    commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
  }
  const srcList = appState.weeks[srcWeekIdx]?.cells[srcMod];
  if (!srcList || !srcList[srcIdx]) return;
  materializeTaskTimeLogs(srcList[srcIdx], srcWeekIdx);
  const taskTextBeforeMove = stripModuleBracketsFromText(srcList[srcIdx].text, srcMod);
  if (srcWeekIdx !== targetWeekIdx || srcMod !== targetMod) {
    const oldExactSig = buildTaskSignature(srcMod, appState.weeks[srcWeekIdx].id, taskTextBeforeMove);
    appState.deletedTaskTombstones = appState.deletedTaskTombstones || {};
    appState.deletedTaskTombstones[oldExactSig] = Date.now();
    clearTaskTombstone(targetMod, appState.weeks[targetWeekIdx].id, taskTextBeforeMove);
  }
  let movedDocsCount = 0;
  if ((srcWeekIdx !== targetWeekIdx || srcMod !== targetMod) && typeof moveAttachedDocsWithTask === 'function') {
    movedDocsCount = await moveAttachedDocsWithTask(
      srcWeekIdx,
      srcMod,
      taskTextBeforeMove,
      targetWeekIdx,
      targetMod,
      taskTextBeforeMove
    );
  }
  const [movedItem] = srcList.splice(srcIdx, 1);
  if (!appState.weeks[targetWeekIdx].cells[targetMod]) {
    appState.weeks[targetWeekIdx].cells[targetMod] = [];
  }
  const destList = appState.weeks[targetWeekIdx].cells[targetMod];
  let insertAt = targetIndex;
  if (srcWeekIdx === targetWeekIdx && srcMod === targetMod && srcIdx < targetIndex) {
    insertAt = Math.max(0, targetIndex - 1);
  }
  destList.splice(insertAt, 0, movedItem);
  if (srcWeekIdx !== targetWeekIdx) {
    movedItem.dueDate = getWeekMondayDateString(targetWeekIdx);
  }
  saveState();
  renderAll();
  if (srcWeekIdx === targetWeekIdx && srcMod === targetMod) {
    showToast('↕️ Reihenfolge aktualisiert!');
    if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
  } else {
    const docsHint = movedDocsCount > 0 ? ` (inkl. ${movedDocsCount} angehängter Datei${movedDocsCount > 1 ? 'en' : ''})` : '';
    showToast(`📦 Aufgabe${docsHint} nach ${targetMod} (${getWeekShortName(targetWeekIdx)}) verschoben!`);
    if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
      if (srcMod !== targetMod && movedItem.googleTaskId) {
        await deleteSingleTaskFromGoogle(srcMod, movedItem.googleTaskId);
        delete movedItem.googleTaskId;
        await pushSingleTaskCreateToGoogle(targetWeekIdx, targetMod, movedItem);
      } else {
        await pushSingleTaskMoveOrEditToGoogle(targetWeekIdx, targetMod, movedItem);
      }
      if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync(500);
    }
  }
}

function moveTaskOrder(weekIdx, shortName, itemIdx, direction) {
  const list = appState.weeks[weekIdx]?.cells[shortName];
  if (!list) return;
  const newIdx = itemIdx + direction;
  if (newIdx < 0 || newIdx >= list.length) return;
  const temp = list[itemIdx];
  list[itemIdx] = list[newIdx];
  list[newIdx] = temp;
  saveState();
  renderAll();
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}

function populateFocusWeekDropdown() {
  const select = document.getElementById('focusWeekSelect');
  if (!select || !appState?.weeks) return;
  const currentVal = select.value;
  select.innerHTML = appState.weeks.map((w, idx) => {
    const labelOneLine = w.weekLabel.replace(/\n/g, ' ');
    return `<option value="${idx}">${escapeHtml(labelOneLine)}</option>`;
  }).join('');
  if (currentVal !== '' && appState.weeks[parseInt(currentVal, 10)]) {
    select.value = currentVal;
  }
}

function selectCurrentCalendarWeek(rerender = true) {
  const select = document.getElementById('focusWeekSelect');
  if (!select) return;
  const nowIdx = findWeekIndexByDate(new Date());
  select.value = nowIdx !== -1 ? String(nowIdx) : '0';
  if (rerender) {
    renderFocusView();
    showToast('📍 Auf aktuelle Kalenderwoche gesprungen!');
  }
}

function renderFocusView() {
  const select = document.getElementById('focusWeekSelect');
  if (!select || !appState?.weeks) return;
  if (select.options.length !== appState.weeks.length) {
    populateFocusWeekDropdown();
  }
  const selIdx = parseInt(select.value, 10) || 0;
  const week = appState.weeks[selIdx];
  if (!week) return;
  const titleEl = document.getElementById('focusWeekTitle');
  const progEl = document.getElementById('focusWeekProgress');
  const upcomingContainer = document.getElementById('focusUpcomingContainer');
  const overdueContainer = document.getElementById('focusOverdueContainer');
  const mondayIso = getWeekMondayDateString(selIdx);
  if (titleEl) {
    titleEl.textContent = `${week.weekLabel.replace(/\n/g, ' ')} (Montag: ${formatIsoDateDE(mondayIso)})`;
  }
  let weekTotal = 0;
  let weekDone = 0;
  let upcomingHtml = '';
  appState.modules.forEach((mod, mIdx) => {
    const items = week.cells[mod.shortName] || [];
    if (items.length === 0) return;
    const modColor = getModuleBaseColor(mIdx);
    const shownDocIds = new Set();
    const listHtml = items.map((item, idx) => {
      weekTotal++;
      if (item.done) weekDone++;
      const cleanItemText = stripModuleBracketsFromText(item.text, mod.shortName);
      const statusClass = getTaskVisualStatusClass(selIdx, item);
      const inProgBadge = (!item.done && item.inProgress) ? `<span class="inprogress-tag">⏳ Angefangen</span>` : '';
      const elapsedSec = getTaskElapsedSeconds(item, selIdx, mod.shortName, idx);
      const taskKey = `${selIdx}::${mod.shortName}::${idx}`;
      const timeBadge = elapsedSec > 0
        ? `<span class="task-time-badge" data-live-task-time="${escapeAttr(taskKey)}">⏱️ ${formatDurationHM(elapsedSec)}</span>`
        : '';
      const isRunningThis = activeTaskTimer &&
        activeTaskTimer.weekIdx === selIdx &&
        activeTaskTimer.shortName === mod.shortName &&
        activeTaskTimer.itemIdx === idx;
      const taskDocs = getDocsForTask(selIdx, mod.shortName, cleanItemText);
      taskDocs.forEach(d => shownDocIds.add(d.id));
      const folderKey = `foc_${selIdx}_${mod.shortName.replace(/\s+/g, '')}_${idx}`;
      const docsChipsHtml = renderTaskDocChipsHtml(taskDocs, folderKey);
      const actionMenuHtml = buildTaskActionMenuHtml(selIdx, mod.shortName, idx, item, 'foc');
      return `
        <li class="task-item ${statusClass} ${isRunningThis ? 'timer-running' : ''}"
            onclick="prepareTaskInTimeStudio(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, 'pomodoro')"
            ondragover="handleTaskDragOverItem(event)"
            ondragleave="handleTaskDragLeaveItem(event)"
            ondrop="handleTaskDropOnItem(event, ${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
          <div class="task-main-row">
            <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} onclick="event.stopPropagation();" onchange="toggleTaskDone(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
            <span class="task-text">
              ${escapeHtml(cleanItemText)} ${inProgBadge} ${timeBadge}
            </span>
            ${actionMenuHtml}
          </div>
          ${docsChipsHtml}
        </li>
      `;
    }).join('');
    const remainingDocs = getRemainingWeekDocs(selIdx, mod.shortName, shownDocIds);
    const remainingDocsHtml = renderUnassignedWeekDocsHtml(remainingDocs);
    upcomingHtml += `
      <div class="module-focus-card"
           style="border-left-color:${modColor};"
           ondragover="handleCellDragOver(event)"
           ondragleave="handleCellDragLeave(event)"
           ondrop="handleCellDrop(event, ${selIdx}, '${escapeAttr(mod.shortName)}')">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <h4 style="margin-bottom:0; color:${modColor};">${escapeHtml(mod.shortName)} – ${escapeHtml(mod.fullName)}</h4>
          <button type="button" class="stat-doc-btn" onclick="openModuleDocsDirectly('${escapeAttr(mod.shortName)}', event)">📁 Modulspeicher</button>
        </div>
        <ul class="task-list">${listHtml}</ul>
        ${remainingDocsHtml}
      </div>
    `;
  });
  const weekPct = weekTotal > 0 ? Math.round((weekDone / weekTotal) * 100) : 0;
  if (progEl) progEl.textContent = `${weekPct} % (${weekDone}/${weekTotal} erledigt)`;
  if (upcomingContainer) {
    upcomingContainer.innerHTML = upcomingHtml || `<p style="color: var(--text-muted);">Keine Aufgaben in dieser Woche eingetragen.</p>`;
  }
  let overdueHtml = '';
  for (let wIdx = 0; wIdx < selIdx; wIdx++) {
    const pastWeek = appState.weeks[wIdx];
    const shortWeekName = pastWeek.weekLabel.split('\n')[0];
    appState.modules.forEach(mod => {
      const allItems = pastWeek.cells[mod.shortName] || [];
      const openItems = allItems
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => !item.done);
      if (openItems.length > 0) {
        const listHtml = openItems.map(({ item, idx }) => {
          const cleanItemText = stripModuleBracketsFromText(item.text, mod.shortName);
          const taskDocs = getDocsForTask(wIdx, mod.shortName, cleanItemText);
          const docsChipsHtml = renderTaskDocChipsHtml(taskDocs, `ovd_${wIdx}_${mod.shortName.replace(/\s+/g, '')}_${idx}`);
          const statusCls = getTaskVisualStatusClass(wIdx, item);
          return `
            <li class="task-item ${statusCls}" onclick="prepareTaskInTimeStudio(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, 'pomodoro')">
              <div class="task-main-row">
                <input type="checkbox" class="task-checkbox" onclick="event.stopPropagation();" onchange="toggleTaskDone(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                <span class="task-text">
                  ${escapeHtml(cleanItemText)} ${item.inProgress ? '<span class="inprogress-tag">⏳ Angefangen</span>' : ''}
                </span>
              </div>
              ${docsChipsHtml}
            </li>
          `;
        }).join('');
        overdueHtml += `
          <div class="overdue-box">
            <h4>${escapeHtml(mod.shortName)} – ${escapeHtml(shortWeekName)}</h4>
            <ul class="task-list">${listHtml}</ul>
          </div>
        `;
      }
    });
  }
  if (overdueContainer) {
    overdueContainer.innerHTML = overdueHtml || `<p style="color: var(--success-text); font-weight: 600;">🎉 Alles erledigt! Keine offenen Rückstände aus den Vorwochen.</p>`;
  }
}

function toggleTaskDone(weekIdx, shortName, itemIdx) {
  syncRunningTimersWithClock();
  const items = appState.weeks[weekIdx]?.cells[shortName];
  if (!items || !items[itemIdx]) return;
  const item = items[itemIdx];
  const willBecomeDone = !item.done;
  const taskKey = `${weekIdx}::${shortName}::${itemIdx}`;
  let stoppedTracking = false;
  let addedSec = 0;

  if (willBecomeDone) {
    const isTaskTimerActive = Boolean(
      activeTaskTimer &&
      Number(activeTaskTimer.weekIdx) === Number(weekIdx) &&
      String(activeTaskTimer.shortName) === String(shortName) &&
      Number(activeTaskTimer.itemIdx) === Number(itemIdx)
    );
    const isPomodoroLinkedToTask = Boolean(pomodoroState && pomodoroState.linkedTaskKey === taskKey);
    const isCustomLinkedToTask = Boolean(customTimerState && customTimerState.linkedTaskKey === taskKey);

    if (isTaskTimerActive) {
      addedSec = commitActiveTaskTimerElapsed();
      activeTaskTimer = null;
      stoppedTracking = true;
    }

    if (isPomodoroLinkedToTask || (pomodoroState && pomodoroState.running && isTaskTimerActive)) {
      pomodoroState.running = false;
      pomodoroState.linkedTaskKey = '';
      stoppedTracking = true;
    }

    if (isCustomLinkedToTask || (customTimerState.active && isTaskTimerActive)) {
      customTimerState.active = false;
      customTimerState.running = false;
      customTimerState.paused = false;
      customTimerState.expired = false;
      customTimerState.overtimeSec = 0;
      customTimerState.remainingSec = Math.max(1, customTimerState.durationSec);
      customTimerState.linkedTaskKey = '';
      stoppedTracking = true;
    }

    if (stoppedTracking) {
      trackingMode = 'none';
    }
  }

  item.done = willBecomeDone;
  if (item.done) item.inProgress = false;
  saveState();
  renderAll();
  updatePomodoroUI(false);
  updateCustomTimerUI(false);
  updateLiveTrackingBanner();

  if (stoppedTracking) {
    const timeNote = addedSec > 0 ? ` (+${formatDurationHM(addedSec)})` : '';
    showToast(`✅ „${stripModuleBracketsFromText(item.text, shortName)}“ erledigt & Zeiterfassung gestoppt${timeNote}!`);
  }
  if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
    pushSingleTaskToggleToGoogle(weekIdx, shortName, item);
  }
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}

function toggleTaskInProgress(weekIdx, shortName, itemIdx) {
  const items = appState.weeks[weekIdx]?.cells[shortName];
  if (!items || !items[itemIdx]) return;
  const item = items[itemIdx];
  item.inProgress = !item.inProgress;
  if (item.inProgress && item.done) {
    item.done = false;
    if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
      pushSingleTaskToggleToGoogle(weekIdx, shortName, item);
    }
  }
  saveState();
  renderAll();
  showToast(item.inProgress ? '⏳ Aufgabe als „Angefangen“ markiert!' : '⬜ Status „Angefangen“ aufgehoben.');
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}

function populateModalDropdowns() {
  const modSelect = document.getElementById('taskModuleSelect');
  const weekSelect = document.getElementById('taskWeekSelect');
  if (modSelect) {
    modSelect.innerHTML = appState.modules.map(m =>
      `<option value="${escapeAttr(m.shortName)}">${escapeHtml(m.shortName)} – ${escapeHtml(m.fullName)}</option>`
    ).join('');
  }
  if (weekSelect) {
    weekSelect.innerHTML = appState.weeks.map((w, idx) => {
      const monDE = formatIsoDateDE(getWeekMondayDateString(idx));
      return `<option value="${idx}">${escapeHtml(w.weekLabel.replace(/\n/g, ' '))} – Mo, ${monDE}</option>`;
    }).join('');
  }
}

function updateTaskPositionOptions(selectedPos = null) {
  const posSelect = document.getElementById('taskPositionSelect');
  const modVal = document.getElementById('taskModuleSelect')?.value;
  const weekIdx = parseInt(document.getElementById('taskWeekSelect')?.value || '0', 10);
  if (!posSelect || !modVal || isNaN(weekIdx)) return;
  const existingItems = appState.weeks[weekIdx]?.cells[modVal] || [];
  const options = [`<option value="0">1. An erster Stelle (ganz oben)</option>`];
  existingItems.forEach((it, idx) => {
    const shortTxt = it.text.length > 38 ? it.text.slice(0, 38) + '…' : it.text;
    options.push(`<option value="${idx + 1}">${idx + 2}. Nach „${escapeHtml(shortTxt)}“</option>`);
  });
  posSelect.innerHTML = options.join('');
  if (selectedPos !== null && selectedPos >= 0 && selectedPos <= existingItems.length) {
    posSelect.value = String(selectedPos);
  } else {
    posSelect.value = String(existingItems.length);
  }
}

function openTaskModal(preselectedWeekIdx = null, preselectedModule = null) {
  populateModalDropdowns();
  document.getElementById('taskModalTitle').textContent = '➕ Neue Aufgabe hinzufügen';
  document.getElementById('editTaskWeekIdx').value = '';
  document.getElementById('editTaskOrigModule').value = '';
  document.getElementById('editTaskItemIdx').value = '';
  document.getElementById('deleteTaskModalBtn').style.display = 'none';
  const nowIdx = findWeekIndexByDate(new Date());
  const targetWeek = (preselectedWeekIdx !== null && !isNaN(preselectedWeekIdx))
    ? preselectedWeekIdx
    : (nowIdx !== -1 ? nowIdx : 0);
  document.getElementById('taskWeekSelect').value = String(targetWeek);
  document.getElementById('taskModuleSelect').value = preselectedModule || appState.modules[0].shortName;
  updateTaskPositionOptions();
  document.getElementById('taskTextInput').value = '';
  document.getElementById('taskDueDateInput').value = getWeekMondayDateString(targetWeek);
  document.getElementById('taskSyncCalendarCheck').checked = true;
  document.getElementById('taskDoneCheck').checked = false;
  const inProgEl = document.getElementById('taskInProgressCheck');
  if (inProgEl) inProgEl.checked = false;
  openModal('taskModal');
  setTimeout(() => document.getElementById('taskTextInput')?.focus(), 80);
}

function openEditTaskModal(weekIdx, shortName, itemIdx) {
  const item = appState.weeks[weekIdx]?.cells[shortName]?.[itemIdx];
  if (!item) return;
  populateModalDropdowns();
  document.getElementById('taskModalTitle').textContent = '✏️ Aufgabe & Status bearbeiten';
  document.getElementById('editTaskWeekIdx').value = String(weekIdx);
  document.getElementById('editTaskOrigModule').value = shortName;
  document.getElementById('editTaskItemIdx').value = String(itemIdx);
  document.getElementById('deleteTaskModalBtn').style.display = 'inline-flex';
  document.getElementById('taskWeekSelect').value = String(weekIdx);
  document.getElementById('taskModuleSelect').value = shortName;
  updateTaskPositionOptions(itemIdx);
  document.getElementById('taskTextInput').value = stripModuleBracketsFromText(item.text, shortName);
  document.getElementById('taskDueDateInput').value = item.dueDate || getWeekMondayDateString(weekIdx);
  document.getElementById('taskSyncCalendarCheck').checked = item.syncCalendar !== false;
  document.getElementById('taskDoneCheck').checked = !!item.done;
  const inProgEl = document.getElementById('taskInProgressCheck');
  if (inProgEl) inProgEl.checked = !!item.inProgress && !item.done;
  openModal('taskModal');
  setTimeout(() => document.getElementById('taskTextInput')?.focus(), 80);
}

async function saveTaskFromModal() {
  const textInput = document.getElementById('taskTextInput');
  const targetMod = document.getElementById('taskModuleSelect').value;
  const rawText = (textInput.value || '').trim().replace(/^[✅⏳]\s*/, '');
  const cleanText = stripModuleBracketsFromText(rawText, targetMod);
  if (!cleanText) {
    showToast('⚠️ Bitte eine Aufgabenbeschreibung eingeben.');
    textInput.focus();
    return;
  }
  const targetWeekIdx = parseInt(document.getElementById('taskWeekSelect').value, 10);
  const targetPos = parseInt(document.getElementById('taskPositionSelect')?.value || '0', 10);
  const mondayDefault = getWeekMondayDateString(targetWeekIdx);
  const dueDate = document.getElementById('taskDueDateInput').value || mondayDefault;
  const syncCalendar = document.getElementById('taskSyncCalendarCheck').checked;
  const done = document.getElementById('taskDoneCheck').checked;
  const inProgress = !done && !!document.getElementById('taskInProgressCheck')?.checked;
  const origWeekStr = document.getElementById('editTaskWeekIdx').value;
  const origMod = document.getElementById('editTaskOrigModule').value;
  const origItemStr = document.getElementById('editTaskItemIdx').value;
  clearTaskTombstone(targetMod, appState.weeks[targetWeekIdx].id, cleanText);
  if (!appState.weeks[targetWeekIdx].cells[targetMod]) {
    appState.weeks[targetWeekIdx].cells[targetMod] = [];
  }
  if (origWeekStr !== '' && origItemStr !== '') {
    const origWeekIdx = parseInt(origWeekStr, 10);
    const origItemIdx = parseInt(origItemStr, 10);
    const existingItem = appState.weeks[origWeekIdx]?.cells[origMod]?.[origItemIdx];
    if (existingItem) {
      materializeTaskTimeLogs(existingItem, origWeekIdx);
      const oldTaskText = stripModuleBracketsFromText(existingItem.text, origMod);
      let movedDocsCount = 0;
      if (done && activeTaskTimer && activeTaskTimer.weekIdx === origWeekIdx && activeTaskTimer.shortName === origMod && activeTaskTimer.itemIdx === origItemIdx) {
        commitActiveTaskTimerElapsed();
        activeTaskTimer = null;
      }
      if (origWeekIdx !== targetWeekIdx || origMod !== targetMod || oldTaskText !== cleanText) {
        const oldExactSig = buildTaskSignature(origMod, appState.weeks[origWeekIdx].id, oldTaskText);
        appState.deletedTaskTombstones = appState.deletedTaskTombstones || {};
        appState.deletedTaskTombstones[oldExactSig] = Date.now();
        clearTaskTombstone(targetMod, appState.weeks[targetWeekIdx].id, cleanText);
        if (typeof moveAttachedDocsWithTask === 'function') {
          movedDocsCount = await moveAttachedDocsWithTask(
            origWeekIdx,
            origMod,
            oldTaskText,
            targetWeekIdx,
            targetMod,
            cleanText
          );
        }
      }
      existingItem.text = cleanText;
      existingItem.dueDate = (origWeekIdx !== targetWeekIdx && dueDate === getWeekMondayDateString(origWeekIdx))
        ? mondayDefault
        : dueDate;
      existingItem.syncCalendar = syncCalendar;
      existingItem.done = done;
      existingItem.inProgress = inProgress;
      appState.weeks[origWeekIdx].cells[origMod].splice(origItemIdx, 1);
      const destList = appState.weeks[targetWeekIdx].cells[targetMod];
      const boundedPos = Math.min(Math.max(0, targetPos), destList.length);
      destList.splice(boundedPos, 0, existingItem);
      saveState();
      renderAll();
      closeModal('taskModal');
      const docsInfo = movedDocsCount > 0 ? ` (${movedDocsCount} Datei${movedDocsCount > 1 ? 'en' : ''} mitgenommen)` : '';
      showToast(`💾 Aufgabe aktualisiert${docsInfo}!`);
      if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
        pushSingleTaskMoveOrEditToGoogle(targetWeekIdx, targetMod, existingItem);
      }
      if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
      return;
    }
  }
  const newItem = {
    text: cleanText,
    done: done,
    inProgress: inProgress,
    dueDate: dueDate,
    syncCalendar: syncCalendar,
    elapsedSec: 0,
    timeLogs: {}
  };
  const destList = appState.weeks[targetWeekIdx].cells[targetMod];
  const boundedPos = Math.min(Math.max(0, targetPos), destList.length);
  destList.splice(boundedPos, 0, newItem);
  saveState();
  renderAll();
  closeModal('taskModal');
  showToast(`✅ Aufgabe in ${targetMod} eingefügt!`);
  if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
    pushSingleTaskCreateToGoogle(targetWeekIdx, targetMod, newItem);
  }
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}

function deleteTaskFromModal() {
  const origWeekStr = document.getElementById('editTaskWeekIdx').value;
  const origMod = document.getElementById('editTaskOrigModule').value;
  const origItemStr = document.getElementById('editTaskItemIdx').value;
  if (origWeekStr === '' || origItemStr === '') return;
  closeModal('taskModal');
  deleteTaskItem(parseInt(origWeekStr, 10), origMod, parseInt(origItemStr, 10));
}

function deleteTaskItem(weekIdx, shortName, itemIdx) {
  const week = appState.weeks[weekIdx];
  const items = week?.cells?.[shortName];
  if (!items || !items[itemIdx]) return;

  if (activeTaskTimer && activeTaskTimer.weekIdx === weekIdx && activeTaskTimer.shortName === shortName && activeTaskTimer.itemIdx === itemIdx) {
    commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
  }

  const removed = items.splice(itemIdx, 1)[0];
  recordDeletedTaskForRestore(weekIdx, shortName, removed);

  const normRemovedTask = normalizeTaskTextForMatch(removed.text, shortName);
  cachedDocsList.forEach(doc => {
    if (doc.module === shortName && normalizeTaskTextForMatch(doc.taskText || '', shortName) === normRemovedTask) {
      doc.taskText = '';
      doc.taskHash = '';
      doc.needsDriveUpdate = true;
      doc.updatedAt = Date.now();
      putDocRecordInDB(doc);
    }
  });

  if (removed.googleTaskId) {
    if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
      deleteSingleTaskFromGoogle(shortName, removed.googleTaskId);
    } else {
      appState.deletedGoogleTaskIds = appState.deletedGoogleTaskIds || [];
      appState.deletedGoogleTaskIds.push({ shortName, taskId: removed.googleTaskId });
    }
  }

  if (removed.googleEventId) {
    if (typeof isGoogleConnected === 'function' && isGoogleConnected() && typeof deleteSingleCalendarEventFromGoogle === 'function') {
      deleteSingleCalendarEventFromGoogle(removed.googleEventId);
    } else {
      appState.deletedGoogleEventIds = appState.deletedGoogleEventIds || [];
      appState.deletedGoogleEventIds.push(removed.googleEventId);
    }
  }

  saveState();
  renderAll();
  updateLiveTrackingBanner();
  showToast('🗑️ Aufgabe in den Gelöscht-Speicher verschoben.');
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync(400);
}

function openDeletedTasksModal() {
  openModal('deletedTasksModal');
  if (typeof renderTrashModalContent === 'function') {
    renderTrashModalContent('deletedItemsContainer');
    return;
  }
  const listEl = document.getElementById('deletedItemsContainer') || document.getElementById('deletedTasksList');
  if (!listEl) return;
  const history = appState?.deletedTasksHistory || [];
  if (history.length === 0) {
    listEl.innerHTML = `<p style="color:var(--text-muted); text-align:center; padding:18px;">Keine gelöschten Aufgaben zum Wiederherstellen vorhanden.</p>`;
  } else {
    listEl.innerHTML = history.map(entry => {
      const wkStr = (entry.weekLabel || entry.weekId || '').replace(/\n/g, ' ');
      const timeInfo = entry.item?.elapsedSec ? ` • ⏱️ ${formatDurationHM(entry.item.elapsedSec)}` : '';
      return `
        <div class="doc-compact-item" style="padding:10px 12px;">
          <div class="doc-item-info" style="cursor:default;">
            <div class="doc-item-title">${escapeHtml(entry.item?.text || '')}</div>
            <div class="doc-item-meta">
              <span class="doc-cat-badge">${escapeHtml(entry.shortName || '')}</span>
              <span>${escapeHtml(wkStr)}${escapeHtml(timeInfo)}</span>
            </div>
          </div>
          <button type="button" class="btn btn-primary btn-sm" onclick="handleRestoreDeletedTask('${escapeAttr(entry.restoreId)}')">♻️ Wiederherstellen</button>
        </div>
      `;
    }).join('');
  }
}

async function handleRestoreDeletedTask(restoreId) {
  const restored = restoreDeletedTask(restoreId);
  if (!restored) return;
  renderAll();
  openDeletedTasksModal();
  showToast(`♻️ Aufgabe „${restored.item.text}“ wiederhergestellt!`);
  if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
    await pushSingleTaskCreateToGoogle(restored.targetWeekIdx, restored.shortName, restored.item);
    if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync(400);
  }
}

async function syncAndClean() {
  startCancelableOperation('Bereinige Aufgaben & synchronisiere mit Google...');
  try {
    purgeTombstonedTasksFromState(appState);
    const seenTestateGlobal = new Set();
    for (const week of appState.weeks) {
      for (const mod of appState.modules) {
        const items = week.cells[mod.shortName] || [];
        const seenInCell = new Set();
        const cleaned = [];
        for (const item of items) {
          const cleanLine = stripModuleBracketsFromText(item.text, mod.shortName)
            .replace(/^[✅⏳📅]\s*/, '')
            .replace(new RegExp(`^${mod.shortName}\\s*(\\([^)]*\\))?:?\\s*`, 'i'), '')
            .trim();
          const lowerClean = cleanLine.toLowerCase();
          if (!cleanLine || seenInCell.has(lowerClean)) continue;
          if (isTaskTombstoned(mod.shortName, week.id, cleanLine)) continue;
          seenInCell.add(lowerClean);
          if (/^testat\s*\d+$/i.test(lowerClean)) {
            if (seenTestateGlobal.has(lowerClean)) continue;
            seenTestateGlobal.add(lowerClean);
          }
          item.text = cleanLine;
          cleaned.push(item);
        }
        week.cells[mod.shortName] = cleaned;
      }
    }
    await sanitizeAndDeduplicateDocsSilent();
    saveState();
    renderAll();
    if (typeof syncDocumentsWithGoogleDrive === 'function' && !isCurrentActionCancelled()) {
      await syncDocumentsWithGoogleDrive(true);
    }
    if (typeof syncWithGoogleTasksAPI === 'function' && !isCurrentActionCancelled()) {
      await syncWithGoogleTasksAPI(false);
    }
  } finally {
    hideLoading();
  }
}

function buildEmailHtmlObject() {
  const statsObj = calculateStats();
  const selEl = document.getElementById('focusWeekSelect');
  const selIdx = selEl ? (parseInt(selEl.value, 10) || 0) : 0;
  const week = appState.weeks[selIdx] || appState.weeks[0];
  const upcomingWeekLabel = week.weekLabel.replace(/\n/g, ' ');
  const mondayStr = formatIsoDateDE(getWeekMondayDateString(selIdx));
  const currentThemeKey = document.documentElement.getAttribute('data-theme') || 'rose';
  const themeObj = THEMES[currentThemeKey] || THEMES.rose;
  const primaryColor = themeObj.colors[0];
  const darkColor = themeObj.colors[1];
  const lightBg = themeObj.light;
  const borderCol = themeObj.border;

  let upcomingTasksHtml = '';
  let plainTextLines = [
    `DEIN SEMESTERPLAN-UPDATE: ${upcomingWeekLabel} (Wochenstart Mo, ${mondayStr})`,
    '====================================',
    '',
    'NOCH OFFENE AUFGABEN DIESER WOCHE:'
  ];

  for (const mod of appState.modules) {
    const openItems = (week.cells[mod.shortName] || []).filter(i => !i.done);
    if (openItems.length > 0) {
      const itemsHtml = openItems.map(i => {
        const icon = i.inProgress ? '⏳ ' : '⬜ ';
        const cleanTxt = stripModuleBracketsFromText(i.text, mod.shortName);
        return `<li>${icon}${escapeHtml(cleanTxt)}</li>`;
      }).join('');
      upcomingTasksHtml += `
        <div style="margin-bottom: 14px; padding: 12px; background-color: ${lightBg}; border-left: 4px solid ${primaryColor}; border-radius: 6px;">
          <strong style="color: ${darkColor}; font-size: 15px;">${escapeHtml(mod.shortName)} – ${escapeHtml(mod.fullName)}</strong>
          <ul style="margin: 8px 0 0 0; padding-left: 20px; color: #333;">${itemsHtml}</ul>
        </div>`;
      plainTextLines.push(`\n${mod.shortName} (${mod.fullName}):`);
      openItems.forEach(i => plainTextLines.push(` - ${i.inProgress ? '(angefangen)' : '(offen)'} ${stripModuleBracketsFromText(i.text, mod.shortName)}`));
    }
  }

  if (!upcomingTasksHtml) {
    upcomingTasksHtml = '<p style="color: #117864; font-weight: 600;">🎉 Alle Aufgaben für diese Woche sind bereits erledigt!</p>';
  }

  let overdueTasksHtml = '';
  for (let wIdx = 0; wIdx < selIdx; wIdx++) {
    const pastWeek = appState.weeks[wIdx];
    const weekShort = pastWeek.weekLabel.split('\n')[0].trim();
    for (const mod of appState.modules) {
      const openLines = (pastWeek.cells[mod.shortName] || []).filter(l => !l.done);
      if (openLines.length > 0) {
        const openHtml = openLines.map(l => `<li>${l.inProgress ? '⏳ ' : ''}${escapeHtml(stripModuleBracketsFromText(l.text, mod.shortName))}</li>`).join('');
        overdueTasksHtml += `
          <div style="margin-bottom: 8px;">
            <strong>${escapeHtml(mod.shortName)} (${escapeHtml(weekShort)}):</strong>
            <ul style="margin: 4px 0 8px 0; padding-left: 20px;">${openHtml}</ul>
          </div>`;
      }
    }
  }

  let progressHtml = '';
  for (const mod of appState.modules) {
    const s = statsObj.moduleStats[mod.shortName];
    progressHtml += `
      <div style="margin-bottom: 10px;">
        <div style="display: flex; justify-content: space-between; font-size: 13px; margin-bottom: 3px;">
          <strong>${escapeHtml(s.shortName)}</strong>
          <span>${s.pct} % (${s.completed}/${s.total} erledigt${s.inProgress ? `, ${s.inProgress} angefangen` : ''})</span>
        </div>
        <div style="width: 100%; background-color: ${borderCol}; border-radius: 6px; height: 10px; overflow: hidden;">
          <div style="width: ${s.pct}%; background-color: ${primaryColor}; height: 10px;"></div>
        </div>
      </div>`;
  }

  const htmlBody = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid ${borderCol}; border-radius: 10px; overflow: hidden; background: #FFFFFF;">
      <div style="background: linear-gradient(135deg, ${primaryColor} 0%, ${darkColor} 100%); color: #FFFFFF; padding: 18px 24px;">
        <h2 style="margin: 0; font-size: 20px;">Dein Semesterplan-Briefing</h2>
        <p style="margin: 4px 0 0 0; opacity: 0.9; font-size: 14px;">${escapeHtml(upcomingWeekLabel)} • Wochenstart am Montag (${mondayStr})</p>
      </div>
      <div style="padding: 20px 24px; color: #2C3E50;">
        <h3 style="margin-top: 0; color: ${primaryColor}; border-bottom: 1px solid ${borderCol}; padding-bottom: 6px;">Noch offene Aufgaben dieser Woche</h3>
        ${upcomingTasksHtml}
        <h3 style="margin-top: 24px; color: ${primaryColor}; border-bottom: 1px solid ${borderCol}; padding-bottom: 6px;">Dein aktueller Gesamt-Lernfortschritt (${statsObj.overallPct} %)</h3>
        ${progressHtml}
        ${overdueTasksHtml ? `
          <h3 style="margin-top: 24px; color: #B03A2E; border-bottom: 1px solid #F5B7B1; padding-bottom: 6px;">Noch offen aus Vorwochen</h3>
          <div style="background-color: #FDEDEC; padding: 12px; border-radius: 6px; font-size: 13px; color: #2C3E50;">
            ${overdueTasksHtml}
          </div>
        ` : ''}
      </div>
    </div>`;

  return {
    subject: `Semesterplan-Briefing: ${upcomingWeekLabel} (${statsObj.overallPct}% erledigt)`,
    htmlBody,
    plainText: plainTextLines.join('\n')
  };
}

function renderEmailPreview() {
  const container = document.getElementById('emailPreviewContainer');
  if (!container || !appState) return;
  const { htmlBody } = buildEmailHtmlObject();
  container.innerHTML = htmlBody;
  const autoCheck = document.getElementById('autoWeeklyEmailCheck');
  if (autoCheck) {
    autoCheck.checked = localStorage.getItem('semesterplan_auto_weekly_email') !== 'false';
  }
  const lastSent = localStorage.getItem('semesterplan_last_auto_email_date');
  const infoEl = document.getElementById('lastAutoEmailInfo');
  if (infoEl) {
    infoEl.textContent = lastSent
      ? `✅ Letztes automatisches Wochen-Briefing gesendet am: ${lastSent}`
      : `ℹ️ Automatischer Versand gleicht vor dem Senden den aktuellen Stand offener Aufgaben ab.`;
  }
}

function toggleAutoWeeklyEmail(enabled) {
  localStorage.setItem('semesterplan_auto_weekly_email', enabled ? 'true' : 'false');
  const pill = document.getElementById('emailStatusPill');
  if (pill) {
    pill.textContent = enabled ? '📩 Wochen-Mail: Aktiv' : '📩 Wochen-Mail: Pausiert';
  }
  showToast(enabled ? '📩 Automatische wöchentliche E-Mail aktiviert!' : '⏸️ Automatische wöchentliche E-Mail pausiert.');
}

function triggerMailtoFallback() {
  const { subject, plainText } = buildEmailHtmlObject();
  window.location.href = `mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(plainText)}`;
}

function openPdfModal() {
  const currentThemeKey = document.documentElement.getAttribute('data-theme') || 'rose';
  const themeObj = THEMES[currentThemeKey] || THEMES.rose;
  const labelEl = document.getElementById('pdfThemeNameLabel');
  if (labelEl) labelEl.textContent = themeObj.label;
  if (currentTab !== 'table') {
    const stats = calculateStats();
    renderDashboard(stats);
    renderTable(stats);
  }
  updatePdfPreview();
  openModal('pdfModal');
}

function updatePdfPreview() {
  const previewBox = document.getElementById('pdfPreviewBox');
  if (!previewBox) return;
  const includeDashboard = document.getElementById('pdfIncludeDashboard')?.checked !== false;
  const compactMode = document.getElementById('pdfCompactMode')?.checked === true;
  const stats = calculateStats();
  const dashboardClone = includeDashboard
    ? `<div class="dashboard-grid" style="margin-bottom: 16px;">${document.getElementById('dashboardCards')?.innerHTML || ''}</div>`
    : '';
  const tableClone = document.getElementById('viewTable')?.outerHTML || '';
  previewBox.className = `pdf-preview-box ${compactMode ? 'pdf-compact-cards' : ''}`;
  previewBox.innerHTML = `
    <div id="pdfRenderTarget" class="pdf-render-target">
      <div class="pdf-custom-header">
        <div>
          <h2>🎓 Semesterplan – WiSe 26/27</h2>
          <p>Gesamtfortschritt: ${stats.overallPct} % (${stats.overallCompleted} von ${stats.overallTotal} Aufgaben erledigt)</p>
        </div>
        <span class="pdf-date-stamp">Stand: ${formatDateDE(new Date())}</span>
      </div>
      ${dashboardClone}
      ${tableClone}
    </div>
  `;
}

async function downloadThemedPdfFile() {
  const target = document.getElementById('pdfRenderTarget');
  const btn = document.getElementById('downloadPdfBtn');
  if (!target) return;
  if (typeof html2pdf === 'undefined') {
    printWithThemeColors();
    return;
  }
  const origText = btn ? btn.textContent : '';
  startCancelableOperation('Erstelle farbiges PDF-Dokument...');
  if (btn) {
    btn.disabled = true;
    btn.textContent = '⏳ Farb-PDF wird erstellt...';
  }
  try {
    const bgPage = getComputedStyle(document.documentElement).getPropertyValue('--bg-page').trim() || '#FAF6F6';
    const opt = {
      margin: [8, 8, 8, 8],
      filename: `Semesterplan_WiSe26_27_${new Date().toISOString().slice(0, 10)}.pdf`,
      image: { type: 'jpeg', quality: 0.98 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: bgPage },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
    };
    await html2pdf().set(opt).from(target).save();
    if (!isCurrentActionCancelled()) {
      closeModal('pdfModal');
      showToast('✅ Farbiges PDF erfolgreich heruntergeladen!');
    }
  } catch (e) {
    if (!isCurrentActionCancelled()) printWithThemeColors();
  } finally {
    hideLoading();
    if (btn) {
      btn.disabled = false;
      btn.textContent = origText;
    }
  }
}

function printWithThemeColors() {
  closeModal('pdfModal');
  setTimeout(() => window.print(), 200);
}

window.addEventListener('DOMContentLoaded', initApp);