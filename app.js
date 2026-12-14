/* =========================================================
   UNTERPROGRAMM 6: HAUPTSTEUERUNG, DAUERHAFTES AUFGABEN-LÖSCHEN,
   WIEDERHERSTELLEN, ZEITERFASSUNG, ZEIGERUHR, POMODORO,
   VERHÄLTNIS-BALKEN, DRAG & DROP, E-MAIL & PDF (app.js)
   ========================================================= */
var draggedTaskInfo = null;
var searchDebounceTimer = null;

var activeTaskTimer = null; // { weekIdx, shortName, itemIdx, startedAt }
var taskTimerTickerId = null;

const POMODORO_PRESETS = {
  '25_5':  { label: '25 / 5 Min. (Klassisch)',   focusMin: 25, shortMin: 5,  longMin: 15 },
  '50_10': { label: '50 / 10 Min. (Deep Work)',  focusMin: 50, shortMin: 10, longMin: 20 },
  '15_3':  { label: '15 / 3 Min. (Kurz-Sprint)', focusMin: 15, shortMin: 3,  longMin: 10 },
  '45_15': { label: '45 / 15 Min. (Intensiv)',   focusMin: 45, shortMin: 15, longMin: 25 }
};

const MODULE_RATIO_COLORS = [
  '#C66A7A',
  '#3A6EA5',
  '#5E8C76',
  '#7E6BC4',
  '#C26D53',
  '#3B7A8C'
];

var pomodoroState = {
  mode: 'focus',
  presetKey: '25_5',
  remainingSec: 25 * 60,
  running: false,
  intervalId: null,
  linkedTaskKey: ''
};

async function initApp() {
  showLoading('Lade Semesterplan & Dokumente...');
  try {
    loadState();
    buildThemeMenuUI();
    buildAnalogClockTicks();

    const savedTheme = localStorage.getItem(THEME_KEY) || 'rose';
    changeTheme(savedTheme, false);
    if (localStorage.getItem('semesterplan_iphone_view') === 'true') {
      document.body.classList.add('iphone-view-mode');
      updateIphoneBtnState();
    }

    populateFocusWeekDropdown();
    populateWeekOverviewDropdown();
    populateTimeWeekDropdown();
    populateDocsFilterDropdowns();

    selectCurrentCalendarWeek(false);
    selectCurrentWeekInOverview(false);
    selectCurrentWeekInTimeStudio(false);

    populatePomodoroTaskDropdown();
    updatePomodoroUI();
    updateLiveClockDisplay();
    startTaskTimerTicker();

    renderAll();

    if (typeof refreshDocsCache === 'function') {
      await refreshDocsCache();
      renderAll();
    }

    document.addEventListener('click', (e) => {
      const themeContainer = document.getElementById('themeDropdownContainer');
      const themeMenu = document.getElementById('themeMenu');
      if (themeContainer && themeMenu && !themeContainer.contains(e.target)) {
        themeMenu.classList.add('hidden');
      }
      if (!e.target.closest('.task-menu-wrapper')) {
        closeAllTaskActionMenus();
      }
      if (!e.target.closest('.doc-menu-wrapper')) {
        if (typeof closeAllDocActionMenus === 'function') closeAllDocActionMenus();
      }
    });
  } catch (err) {
    console.error('Fehler beim Starten der App:', err);
  } finally {
    forceHideLoading();
  }
}

function debouncedRenderAll() {
  if (searchDebounceTimer) clearTimeout(searchDebounceTimer);
  searchDebounceTimer = setTimeout(() => {
    renderAll();
  }, 160);
}

/* =========================================================
   ANALOGE ZEIGERUHR, ZEITERFASSUNG, BEARBEITEN & POMODORO-TIMER
   ========================================================= */
function buildAnalogClockTicks() {
  const layer = document.getElementById('clockTicksLayer');
  if (!layer) return;
  let ticksHtml = '';
  for (let i = 0; i < 60; i++) {
    const angleRad = (i * 6 - 90) * (Math.PI / 180);
    const isHour = i % 5 === 0;
    const rOuter = 78;
    const rInner = isHour ? 66 : 72;
    const x1 = (100 + rInner * Math.cos(angleRad)).toFixed(2);
    const y1 = (100 + rInner * Math.sin(angleRad)).toFixed(2);
    const x2 = (100 + rOuter * Math.cos(angleRad)).toFixed(2);
    const y2 = (100 + rOuter * Math.sin(angleRad)).toFixed(2);
    ticksHtml += `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" class="${isHour ? 'clock-tick-major' : 'clock-tick-minor'}"></line>`;
  }
  layer.innerHTML = ticksHtml;
}

function setSvgHandAngle(lineEl, length, tailLength, angleDeg) {
  if (!lineEl) return;
  const rad = (angleDeg - 90) * (Math.PI / 180);
  const x2 = (100 + length * Math.cos(rad)).toFixed(2);
  const y2 = (100 + length * Math.sin(rad)).toFixed(2);
  lineEl.setAttribute('x2', x2);
  lineEl.setAttribute('y2', y2);
  if (tailLength > 0) {
    const tailRad = (angleDeg + 90) * (Math.PI / 180);
    const x1 = (100 + tailLength * Math.cos(tailRad)).toFixed(2);
    const y1 = (100 + tailLength * Math.sin(tailRad)).toFixed(2);
    lineEl.setAttribute('x1', x1);
    lineEl.setAttribute('y1', y1);
  }
}

function updateLiveClockDisplay() {
  const now = new Date();
  const hrs = now.getHours();
  const mins = now.getMinutes();
  const secs = now.getSeconds();
  const timeStr = `${String(hrs).padStart(2, '0')}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;

  const wkClock = document.getElementById('weekOverviewLiveClock');
  const stClock = document.getElementById('timeStudioDigitalClock');
  if (wkClock) wkClock.textContent = timeStr;
  if (stClock) stClock.textContent = timeStr;

  const secAngle = secs * 6;
  const minAngle = mins * 6 + secs * 0.1;
  const hourAngle = ((hrs % 12) + mins / 60 + secs / 3600) * 30;

  setSvgHandAngle(document.getElementById('clockHourHand'), 44, 0, hourAngle);
  setSvgHandAngle(document.getElementById('clockMinuteHand'), 64, 0, minAngle);
  setSvgHandAngle(document.getElementById('clockSecondHand'), 72, 12, secAngle);
}

function startTaskTimerTicker() {
  if (taskTimerTickerId) clearInterval(taskTimerTickerId);
  updateLiveClockDisplay();
  taskTimerTickerId = setInterval(() => {
    updateLiveClockDisplay();
    if (activeTaskTimer && (currentTab === 'table' || currentTab === 'week' || currentTab === 'time')) {
      renderAll();
    }
  }, 1000);
}

function getTaskElapsedSeconds(item, weekIdx, shortName, itemIdx) {
  let sec = Number(item?.elapsedSec) || 0;
  if (
    activeTaskTimer &&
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
  if (item) {
    item.elapsedSec = (Number(item.elapsedSec) || 0) + elapsed;
  }
  activeTaskTimer.startedAt = Date.now();
  return elapsed;
}

function openEditTaskTimeModal(weekIdx, shortName, itemIdx, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  if (
    activeTaskTimer &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx
  ) {
    commitActiveTaskTimerElapsed();
  }

  const totalSec = getTaskElapsedSeconds(item, weekIdx, shortName, itemIdx);
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;

  document.getElementById('timeEditWeekIdx').value = String(weekIdx);
  document.getElementById('timeEditShortName').value = shortName;
  document.getElementById('timeEditItemIdx').value = String(itemIdx);
  document.getElementById('timeEditTaskLabel').textContent =
    `${shortName}: ${stripModuleBracketsFromText(item.text, shortName)}`;
  document.getElementById('timeEditHoursInput').value = String(hrs);
  document.getElementById('timeEditMinutesInput').value = String(mins);
  document.getElementById('timeEditSecondsInput').value = String(secs);

  openModal('editTaskTimeModal');
}

function saveEditedTaskTime() {
  const wIdx = parseInt(document.getElementById('timeEditWeekIdx')?.value || '-1', 10);
  const sName = document.getElementById('timeEditShortName')?.value || '';
  const iIdx = parseInt(document.getElementById('timeEditItemIdx')?.value || '-1', 10);
  const item = appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return;

  const hrs = Math.max(0, parseInt(document.getElementById('timeEditHoursInput')?.value || '0', 10) || 0);
  const mins = Math.max(0, Math.min(59, parseInt(document.getElementById('timeEditMinutesInput')?.value || '0', 10) || 0));
  const secs = Math.max(0, Math.min(59, parseInt(document.getElementById('timeEditSecondsInput')?.value || '0', 10) || 0));

  item.elapsedSec = hrs * 3600 + mins * 60 + secs;
  if (
    activeTaskTimer &&
    activeTaskTimer.weekIdx === wIdx &&
    activeTaskTimer.shortName === sName &&
    activeTaskTimer.itemIdx === iIdx
  ) {
    activeTaskTimer.startedAt = Date.now();
  }

  saveState();
  closeModal('editTaskTimeModal');
  renderAll();
  showToast(`⏱️ Zeit aktualisiert: ${formatDurationHM(item.elapsedSec)}`);
}

function resetEditedTaskTimeToZero() {
  document.getElementById('timeEditHoursInput').value = '0';
  document.getElementById('timeEditMinutesInput').value = '0';
  document.getElementById('timeEditSecondsInput').value = '0';
  saveEditedTaskTime();
}

function resetSingleTaskTime(weekIdx, shortName, itemIdx, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;
  if (
    activeTaskTimer &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx
  ) {
    activeTaskTimer = null;
  }
  item.elapsedSec = 0;
  saveState();
  renderAll();
  showToast('↺ Aufgaben-Zeiterfassung auf 0 zurückgesetzt.');
}

function resetAllWeekTimes() {
  const sel = document.getElementById('timeWeekSelect');
  const wIdx = sel ? (parseInt(sel.value, 10) || 0) : 0;
  const week = appState?.weeks?.[wIdx];
  if (!week) return;

  if (activeTaskTimer && activeTaskTimer.weekIdx === wIdx) {
    activeTaskTimer = null;
  }

  appState.modules.forEach(mod => {
    const items = week.cells?.[mod.shortName] || [];
    items.forEach(it => {
      it.elapsedSec = 0;
    });
  });

  saveState();
  renderAll();
  showToast('↺ Alle Zeiten dieser Woche wurden auf 0 zurückgesetzt.');
}

function getLinkedTaskDisplayText() {
  if (!pomodoroState.linkedTaskKey || !appState?.weeks) {
    return 'Keine Aufgabe aktiv ausgewählt';
  }
  const parts = pomodoroState.linkedTaskKey.split('::');
  const wIdx = parseInt(parts[0], 10);
  const sName = parts[1];
  const iIdx = parseInt(parts[2], 10);
  const item = appState.weeks[wIdx]?.cells?.[sName]?.[iIdx];
  if (!item) return 'Keine Aufgabe aktiv ausgewählt';
  const wkShort = appState.weeks[wIdx].weekLabel.split('\n')[0].trim();
  const cleanTxt = stripModuleBracketsFromText(item.text, sName);
  return `🍅 ${sName} (${wkShort}): ${cleanTxt}`;
}

function selectTaskForPomodoroAndStart(weekIdx, shortName, itemIdx, event, openTimeTab = false) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  const isAlreadyRunningForThisTask =
    pomodoroState.running &&
    pomodoroState.mode === 'focus' &&
    activeTaskTimer &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx;

  if (isAlreadyRunningForThisTask) {
    pausePomodoroTimer(true);
    return;
  }

  if (activeTaskTimer) {
    commitActiveTaskTimerElapsed();
  }

  pomodoroState.linkedTaskKey = `${weekIdx}::${shortName}::${itemIdx}`;
  if (pomodoroState.mode !== 'focus' || pomodoroState.remainingSec <= 0) {
    pomodoroState.mode = 'focus';
    const preset = POMODORO_PRESETS[pomodoroState.presetKey] || POMODORO_PRESETS['25_5'];
    pomodoroState.remainingSec = preset.focusMin * 60;
  }

  activeTaskTimer = { weekIdx, shortName, itemIdx, startedAt: Date.now() };
  pomodoroState.running = true;

  if (pomodoroState.intervalId) clearInterval(pomodoroState.intervalId);
  pomodoroState.intervalId = setInterval(() => {
    pomodoroState.remainingSec = Math.max(0, pomodoroState.remainingSec - 1);
    if (pomodoroState.mode === 'focus' && activeTaskTimer) {
      const tItem = appState?.weeks?.[activeTaskTimer.weekIdx]?.cells?.[activeTaskTimer.shortName]?.[activeTaskTimer.itemIdx];
      if (tItem) {
        tItem.elapsedSec = (Number(tItem.elapsedSec) || 0) + 1;
        activeTaskTimer.startedAt = Date.now();
      }
    }
    if (pomodoroState.remainingSec === 0) {
      pausePomodoroTimer(false);
      saveState();
      renderAll();
      showToast(
        pomodoroState.mode === 'focus'
          ? '🍅 Pomodoro-Fokus beendet – Zeit für eine Pause!'
          : '☕ Pause vorbei – bereit für die nächste Fokus-Runde!'
      );
    }
    updatePomodoroUI();
  }, 1000);

  if (openTimeTab && currentTab !== 'time') {
    const tSel = document.getElementById('timeWeekSelect');
    if (tSel) tSel.value = String(weekIdx);
    switchTab('time');
  } else {
    renderAll();
  }
  updatePomodoroUI();
  showToast(`🍅 Pomodoro gestartet für: ${stripModuleBracketsFromText(item.text, shortName)}`);
}

function toggleTaskTimeTracking(weekIdx, shortName, itemIdx, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const item = appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  if (
    activeTaskTimer &&
    activeTaskTimer.weekIdx === weekIdx &&
    activeTaskTimer.shortName === shortName &&
    activeTaskTimer.itemIdx === itemIdx
  ) {
    const added = commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
    if (pomodoroState.running) {
      pomodoroState.running = false;
      if (pomodoroState.intervalId) {
        clearInterval(pomodoroState.intervalId);
        pomodoroState.intervalId = null;
      }
    }
    saveState();
    renderAll();
    updatePomodoroUI();
    showToast(`⏱️ Zeiterfassung gestoppt (+${formatDurationHM(added)}).`);
    return;
  }

  if (activeTaskTimer) {
    commitActiveTaskTimerElapsed();
  }

  activeTaskTimer = { weekIdx, shortName, itemIdx, startedAt: Date.now() };
  pomodoroState.linkedTaskKey = `${weekIdx}::${shortName}::${itemIdx}`;
  saveState();
  renderAll();
  updatePomodoroUI();
  showToast(`▶️ Zeiterfassung für „${stripModuleBracketsFromText(item.text, shortName)}“ gestartet.`);
}

function populatePomodoroTaskDropdown() {
  const selects = [
    document.getElementById('pomodoroTaskSelect'),
    document.getElementById('studioPomoTaskSelect')
  ].filter(Boolean);
  if (selects.length === 0 || !appState?.weeks) return;

  const currentVal = pomodoroState.linkedTaskKey || selects[0].value || '';
  const options = [`<option value="">– Keine Aufgabe verknüpft –</option>`];
  appState.weeks.forEach((week, wIdx) => {
    const wkShort = week.weekLabel.split('\n')[0].trim();
    appState.modules.forEach(mod => {
      const items = week.cells?.[mod.shortName] || [];
      items.forEach((it, idx) => {
        if (it.done) return;
        const cleanTxt = stripModuleBracketsFromText(it.text, mod.shortName);
        const key = `${wIdx}::${mod.shortName}::${idx}`;
        const label = `${mod.shortName} (${wkShort}): ${cleanTxt.length > 42 ? cleanTxt.slice(0, 42) + '…' : cleanTxt}`;
        options.push(`<option value="${escapeAttr(key)}">${escapeHtml(label)}</option>`);
      });
    });
  });

  const html = options.join('');
  selects.forEach(sel => {
    sel.innerHTML = html;
    if (currentVal) sel.value = currentVal;
  });
}

function onPomodoroTaskSelectChange(val) {
  pomodoroState.linkedTaskKey = val || '';
  if (val && pomodoroState.running && pomodoroState.mode === 'focus') {
    const parts = val.split('::');
    const wIdx = parseInt(parts[0], 10);
    const sName = parts[1];
    const iIdx = parseInt(parts[2], 10);
    if (!isNaN(wIdx) && sName && !isNaN(iIdx) && appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx]) {
      if (activeTaskTimer) commitActiveTaskTimerElapsed();
      activeTaskTimer = { weekIdx: wIdx, shortName: sName, itemIdx: iIdx, startedAt: Date.now() };
      renderAll();
    }
  }
  updatePomodoroUI();
}

function setPomodoroPreset(presetKey) {
  if (!POMODORO_PRESETS[presetKey]) return;
  pausePomodoroTimer(false);
  pomodoroState.presetKey = presetKey;
  pomodoroState.mode = 'focus';
  pomodoroState.remainingSec = POMODORO_PRESETS[presetKey].focusMin * 60;
  ['pomodoroPresetSelect', 'weekPomoPresetSelect', 'studioPomoPresetSelect'].forEach(id => {
    const el = document.getElementById(id);
    if (el) el.value = presetKey;
  });
  updatePomodoroUI();
}

function setPomodoroMode(mode) {
  pausePomodoroTimer(false);
  pomodoroState.mode = mode;
  const preset = POMODORO_PRESETS[pomodoroState.presetKey] || POMODORO_PRESETS['25_5'];
  if (mode === 'focus') pomodoroState.remainingSec = preset.focusMin * 60;
  else if (mode === 'shortBreak') pomodoroState.remainingSec = preset.shortMin * 60;
  else pomodoroState.remainingSec = preset.longMin * 60;
  updatePomodoroUI();
}

function togglePomodoroStartPause() {
  if (pomodoroState.running) {
    pausePomodoroTimer(true);
  } else {
    startPomodoroTimer();
  }
}

function startPomodoroTimer() {
  if (pomodoroState.running) return;
  pomodoroState.running = true;

  if (pomodoroState.mode === 'focus' && pomodoroState.linkedTaskKey && !activeTaskTimer) {
    const parts = pomodoroState.linkedTaskKey.split('::');
    const wIdx = parseInt(parts[0], 10);
    const sName = parts[1];
    const iIdx = parseInt(parts[2], 10);
    if (!isNaN(wIdx) && sName && !isNaN(iIdx) && appState?.weeks?.[wIdx]?.cells?.[sName]?.[iIdx]) {
      activeTaskTimer = { weekIdx: wIdx, shortName: sName, itemIdx: iIdx, startedAt: Date.now() };
    }
  }

  if (pomodoroState.intervalId) clearInterval(pomodoroState.intervalId);
  pomodoroState.intervalId = setInterval(() => {
    pomodoroState.remainingSec = Math.max(0, pomodoroState.remainingSec - 1);
    if (pomodoroState.mode === 'focus' && activeTaskTimer) {
      const tItem = appState?.weeks?.[activeTaskTimer.weekIdx]?.cells?.[activeTaskTimer.shortName]?.[activeTaskTimer.itemIdx];
      if (tItem) {
        tItem.elapsedSec = (Number(tItem.elapsedSec) || 0) + 1;
        activeTaskTimer.startedAt = Date.now();
      }
    }
    if (pomodoroState.remainingSec === 0) {
      pausePomodoroTimer(false);
      saveState();
      renderAll();
      showToast(
        pomodoroState.mode === 'focus'
          ? '🍅 Pomodoro-Fokus beendet – Zeit für eine Pause!'
          : '☕ Pause vorbei – bereit für die nächste Fokus-Runde!'
      );
    }
    updatePomodoroUI();
  }, 1000);

  updatePomodoroUI();
}

function pausePomodoroTimer(showMsg = true) {
  pomodoroState.running = false;
  if (pomodoroState.intervalId) {
    clearInterval(pomodoroState.intervalId);
    pomodoroState.intervalId = null;
  }
  if (activeTaskTimer) {
    const added = commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
    saveState();
    renderAll();
    if (showMsg && added > 0) {
      showToast(`⏸️ Pomodoro pausiert (+${formatDurationHM(added)} erfasst).`);
    }
  }
  updatePomodoroUI();
}

function resetPomodoroTimer() {
  setPomodoroMode(pomodoroState.mode);
}

function updatePomodoroUI() {
  const m = String(Math.floor(pomodoroState.remainingSec / 60)).padStart(2, '0');
  const s = String(pomodoroState.remainingSec % 60).padStart(2, '0');
  const timeFormatted = `${m}:${s}`;
  const modeText = pomodoroState.mode === 'focus'
    ? '🎯 Fokus-Phase'
    : (pomodoroState.mode === 'shortBreak' ? '☕ Kurze Pause' : '🌿 Lange Pause');
  const btnText = pomodoroState.running ? '⏸️ Pause' : '▶️ Start';
  const linkedText = getLinkedTaskDisplayText();

  const disp = document.getElementById('pomodoroDisplay');
  const status = document.getElementById('pomodoroStatusLabel');
  const btn = document.getElementById('pomodoroStartPauseBtn');
  if (disp) disp.textContent = timeFormatted;
  if (status) status.textContent = modeText;
  if (btn) btn.textContent = btnText;

  const wkDisp = document.getElementById('weekPomoCountdown');
  const wkStatus = document.getElementById('weekPomoStatusBadge');
  const wkBtn = document.getElementById('weekPomoStartPauseBtn');
  const wkTaskLbl = document.getElementById('weekPomoLinkedTaskLabel');
  if (wkDisp) wkDisp.textContent = timeFormatted;
  if (wkStatus) wkStatus.textContent = modeText;
  if (wkBtn) wkBtn.textContent = btnText;
  if (wkTaskLbl) wkTaskLbl.textContent = linkedText;

  const stDisp = document.getElementById('studioPomoCountdown');
  const stStatus = document.getElementById('studioPomoModeBadge');
  const stBtn = document.getElementById('studioPomoStartPauseBtn');
  const stTaskLbl = document.getElementById('studioPomoLinkedTask');
  if (stDisp) stDisp.textContent = timeFormatted;
  if (stStatus) stStatus.textContent = modeText;
  if (stBtn) stBtn.textContent = btnText;
  if (stTaskLbl) stTaskLbl.textContent = linkedText;

  ['pomodoroPresetSelect', 'weekPomoPresetSelect', 'studioPomoPresetSelect'].forEach(id => {
    const el = document.getElementById(id);
    if (el && el.value !== pomodoroState.presetKey) el.value = pomodoroState.presetKey;
  });

  ['pomodoroTaskSelect', 'studioPomoTaskSelect'].forEach(id => {
    const sel = document.getElementById(id);
    if (sel && pomodoroState.linkedTaskKey && sel.value !== pomodoroState.linkedTaskKey) {
      sel.value = pomodoroState.linkedTaskKey;
    }
  });
}

/* =========================================================
   NEUE SEITE: ZEITERFASSUNG, GROSSE ZEIGERUHR & VERHÄLTNIS-BALKEN
   ========================================================= */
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

function renderTimeStudioView() {
  const select = document.getElementById('timeWeekSelect');
  if (!select || !appState?.weeks) return;
  if (select.options.length !== appState.weeks.length) {
    populateTimeWeekDropdown();
  }
  const selIdx = parseInt(select.value, 10) || 0;
  const week = appState.weeks[selIdx];
  if (!week) return;

  updateLiveClockDisplay();
  updatePomodoroUI();

  let totalTasks = 0;
  let completedTasks = 0;
  let totalWeekSec = 0;

  const moduleBreakdown = appState.modules.map((mod, mIdx) => {
    const items = week.cells?.[mod.shortName] || [];
    let modSec = 0;
    let modDone = 0;
    const taskEntries = items.map((item, idx) => {
      totalTasks++;
      if (item.done) {
        completedTasks++;
        modDone++;
      }
      const sec = getTaskElapsedSeconds(item, selIdx, mod.shortName, idx);
      modSec += sec;
      totalWeekSec += sec;
      return {
        item,
        idx,
        sec,
        cleanText: stripModuleBracketsFromText(item.text, mod.shortName)
      };
    });

    return {
      shortName: mod.shortName,
      fullName: mod.fullName,
      color: MODULE_RATIO_COLORS[mIdx % MODULE_RATIO_COLORS.length],
      sec: modSec,
      taskCount: items.length,
      doneCount: modDone,
      tasks: taskEntries
    };
  });

  const pctDone = totalTasks > 0 ? Math.round((completedTasks / totalTasks) * 100) : 0;
  const weekOneLine = week.weekLabel.replace(/\n/g, ' ');

  // 1. Wochen-Fortschrittsring rechts oben
  const ringCard = document.getElementById('timeStudioWeekRingCard');
  if (ringCard) {
    ringCard.innerHTML = `
      <div style="font-weight:800; color:var(--primary-dark); font-size:0.95rem;">
        ${escapeHtml(weekOneLine)}
      </div>
      <div class="week-big-ring" style="--cw-pct: ${pctDone};">
        <div class="week-big-ring-inner">
          <span class="week-big-ring-pct">${pctDone}%</span>
          <span class="week-big-ring-sub">${completedTasks}/${totalTasks} erledigt</span>
        </div>
      </div>
      <div style="width:100%; max-width:320px;">
        <div class="progress-track">
          <div class="progress-fill" style="width:${pctDone}%;"></div>
        </div>
        <div style="font-size:0.78rem; font-weight:700; color:var(--primary-dark); margin-top:6px;">
          ⏱️ Gesamte Lernzeit dieser Woche: ${formatDurationHM(totalWeekSec)}
        </div>
      </div>
    `;
  }

  const totalBadge = document.getElementById('totalWeekTimeBadge');
  if (totalBadge) totalBadge.textContent = `Gesamt: ${formatDurationHM(totalWeekSec)}`;

  // 2. Zeitverhältnis zwischen Fächern (gestapelter Balken + Legende)
  const modRatioEl = document.getElementById('moduleTimeRatioContainer');
  if (modRatioEl) {
    if (totalWeekSec <= 0) {
      modRatioEl.innerHTML = `<p style="color:var(--text-muted); font-size:0.84rem;">Noch keine Zeiten für diese Woche erfasst. Starte den Pomodoro- oder Zeit-Button bei einer Aufgabe.</p>`;
    } else {
      const stackedSegments = moduleBreakdown
        .filter(m => m.sec > 0)
        .map(m => {
          const share = ((m.sec / totalWeekSec) * 100).toFixed(1);
          return `<div class="stacked-ratio-seg" style="width:${share}%; background:${m.color};" title="${escapeHtml(m.shortName)}: ${formatDurationHM(m.sec)} (${share}%)"></div>`;
        }).join('');

      const legendRows = moduleBreakdown.map(m => {
        const share = totalWeekSec > 0 ? Math.round((m.sec / totalWeekSec) * 100) : 0;
        return `
          <div class="ratio-legend-row">
            <div class="ratio-legend-top">
              <span style="display:inline-flex; align-items:center; gap:7px;">
                <span class="ratio-swatch" style="background:${m.color};"></span>
                <strong>${escapeHtml(m.shortName)}</strong>
              </span>
              <span>${formatDurationHM(m.sec)} (${share}%)</span>
            </div>
            <div class="subtask-ratio-track">
              <div class="subtask-ratio-fill" style="width:${share}%; background:${m.color};"></div>
            </div>
          </div>
        `;
      }).join('');

      modRatioEl.innerHTML = `
        <div class="stacked-ratio-bar">${stackedSegments}</div>
        <div class="ratio-legend-list">${legendRows}</div>
      `;
    }
  }

  // 3. Zeitverhältnis der Aufgaben innerhalb der jeweiligen Fächer
  const taskRatioEl = document.getElementById('taskTimeRatioContainer');
  if (taskRatioEl) {
    const blocksHtml = moduleBreakdown.map(m => {
      if (m.tasks.length === 0) return '';
      const rows = m.tasks.map(t => {
        const shareInMod = m.sec > 0 ? Math.round((t.sec / m.sec) * 100) : 0;
        return `
          <div class="ratio-legend-row" style="margin-top:6px;">
            <div class="ratio-legend-top" style="font-size:0.78rem;">
              <span style="min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${escapeHtml(t.cleanText)}</span>
              <span style="flex-shrink:0;">${formatDurationHM(t.sec)} (${shareInMod}%)</span>
            </div>
            <div class="subtask-ratio-track">
              <div class="subtask-ratio-fill" style="width:${shareInMod}%; background:${m.color};"></div>
            </div>
          </div>
        `;
      }).join('');

      return `
        <div style="padding:10px 12px; border:1px solid var(--primary-border); border-radius:9px; background:var(--primary-light); margin-bottom:10px;">
          <div style="display:flex; justify-content:space-between; font-size:0.83rem; font-weight:800; color:var(--primary-dark);">
            <span>${escapeHtml(m.shortName)}</span>
            <span>Fachsumme: ${formatDurationHM(m.sec)}</span>
          </div>
          ${rows}
        </div>
      `;
    }).join('');

    taskRatioEl.innerHTML = blocksHtml || `<p style="color:var(--text-muted); font-size:0.84rem;">Keine Aufgaben in dieser Woche.</p>`;
  }

  // 4. Aufgaben der momentanen / ausgewählten Woche einzeln mit Pomodoro, Bearbeiten & Zurücksetzen
  const tasksHeading = document.getElementById('timeStudioTasksHeading');
  const tasksCountBadge = document.getElementById('timeStudioTasksCountBadge');
  const tasksContainer = document.getElementById('timeStudioTasksContainer');

  if (tasksHeading) tasksHeading.textContent = `📋 Aufgaben in ${weekOneLine}`;
  if (tasksCountBadge) tasksCountBadge.textContent = `${completedTasks}/${totalTasks} erledigt • ${formatDurationHM(totalWeekSec)}`;

  if (!tasksContainer) return;
  tasksContainer.innerHTML = moduleBreakdown.map(m => {
    const itemsHtml = m.tasks.length === 0
      ? `<p style="color:var(--text-muted); font-size:0.8rem;">Keine Aufgaben in diesem Fach.</p>`
      : `<ul class="task-list">${m.tasks.map(t => {
          const isRunningThis = activeTaskTimer &&
            activeTaskTimer.weekIdx === selIdx &&
            activeTaskTimer.shortName === m.shortName &&
            activeTaskTimer.itemIdx === t.idx;
          const statusClass = `${t.item.done ? 'done' : (t.item.inProgress ? 'in-progress' : '')} ${isRunningThis ? 'timer-running' : ''}`;
          return `
            <li class="task-item ${statusClass}">
              <div class="task-main-row">
                <input type="checkbox" class="task-checkbox" ${t.item.done ? 'checked' : ''} onchange="toggleTaskDone(${selIdx}, '${escapeAttr(m.shortName)}', ${t.idx})">
                <span class="task-text" onclick="toggleTaskDone(${selIdx}, '${escapeAttr(m.shortName)}', ${t.idx})">
                  ${escapeHtml(t.cleanText)}
                  <span class="task-time-badge">⏱️ ${formatDurationHM(t.sec)}</span>
                </span>
              </div>
              <div style="display:flex; gap:5px; flex-wrap:wrap; margin-top:4px;">
                <button type="button"
                        class="btn ${isRunningThis ? 'btn-primary' : 'btn-outline'} btn-sm"
                        onclick="selectTaskForPomodoroAndStart(${selIdx}, '${escapeAttr(m.shortName)}', ${t.idx}, event, false)">
                  ${isRunningThis ? '⏸️ Pomodoro' : '🍅 Pomodoro'}
                </button>
                <button type="button"
                        class="btn btn-outline btn-sm"
                        onclick="toggleTaskTimeTracking(${selIdx}, '${escapeAttr(m.shortName)}', ${t.idx}, event)">
                  ⏱️ Zeit
                </button>
                <button type="button"
                        class="btn btn-outline btn-sm"
                        onclick="openEditTaskTimeModal(${selIdx}, '${escapeAttr(m.shortName)}', ${t.idx}, event)">
                  ✏️ Bearbeiten
                </button>
                <button type="button"
                        class="btn btn-danger-outline btn-sm"
                        onclick="resetSingleTaskTime(${selIdx}, '${escapeAttr(m.shortName)}', ${t.idx}, event)">
                  ↺ 0
                </button>
              </div>
            </li>
          `;
        }).join('')}</ul>`;

    return `
      <div class="module-focus-card" style="margin-bottom:0;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
          <h4 style="margin-bottom:0;">${escapeHtml(m.shortName)} – ${escapeHtml(m.fullName)}</h4>
          <span style="font-size:0.75rem; font-weight:700; color:var(--primary-dark);">⏱️ ${formatDurationHM(m.sec)}</span>
        </div>
        ${itemsHtml}
      </div>
    `;
  }).join('');
}

/* =========================================================
   1. TAB-WECHSEL & DIREKTE SPEICHER-WEITERLEITUNG
   ========================================================= */
function switchTab(tabName) {
  currentTab = tabName;
  const isDocsView = (tabName === 'docs');
  const isWeekView = (tabName === 'week');
  const isTimeView = (tabName === 'time');

  document.getElementById('viewTable')?.classList.toggle('hidden', tabName !== 'table');
  document.getElementById('viewTime')?.classList.toggle('hidden', !isTimeView);
  document.getElementById('viewWeek')?.classList.toggle('hidden', !isWeekView);
  document.getElementById('viewFocus')?.classList.toggle('hidden', tabName !== 'focus');
  document.getElementById('viewDocs')?.classList.toggle('hidden', !isDocsView);
  document.getElementById('viewEmail')?.classList.toggle('hidden', tabName !== 'email');
  document.getElementById('tableFilters')?.classList.toggle('hidden', tabName !== 'table');
  document.getElementById('dashboardCards')?.classList.toggle('hidden', isDocsView || isWeekView || isTimeView);
  document.getElementById('topIntegrationStrip')?.classList.toggle('hidden', isDocsView);
  document.getElementById('pomodoroTimerBar')?.classList.toggle('hidden', isDocsView || isWeekView || isTimeView);

  const mobileBanner = document.getElementById('mobileCurrentWeekBanner');
  if (mobileBanner) {
    mobileBanner.style.display = (tabName === 'table') ? '' : 'none';
  }

  ['table', 'time', 'week', 'focus', 'docs', 'email'].forEach(t => {
    const cap = t.charAt(0).toUpperCase() + t.slice(1);
    document.getElementById(`tabBtn${cap}`)?.classList.toggle('active', tabName === t);
    document.getElementById(`iosTab${cap}`)?.classList.toggle('active', tabName === t);
    document.getElementById(`drawerTab${cap}`)?.classList.toggle('active', tabName === t);
  });

  renderAll();
  if (isDocsView || isWeekView || isTimeView) {
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }
}

function openModuleDocsDirectly(shortName, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  const sel = document.getElementById('docsModuleFilter');
  if (sel) sel.value = shortName;
  switchTab('docs');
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

/* =========================================================
   2. DREI-PUNKTE-MENÜ (⋮) FÜR AUFGABEN
   ========================================================= */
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
  const timerLabel = isTrackingThis ? '⏹️ Zeiterfassung stoppen' : '⏱️ Zeiterfassung starten';

  return `
    <div class="task-menu-wrapper">
      <button type="button" class="task-menu-btn" title="Optionen" onclick="toggleTaskActionMenu(event, '${escapeAttr(menuId)}')">⋮</button>
      <div class="task-dropdown-menu" id="${escapeAttr(menuId)}" onclick="event.stopPropagation()">
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); selectTaskForPomodoroAndStart(${wIdx}, '${escapeAttr(shortName)}', ${idx}, event, false)">
          <span>🍅</span> <span>Im Pomodoro-Timer starten</span>
        </button>
        <button type="button" class="task-menu-item" onclick="closeAllTaskActionMenus(); toggleTaskTimeTracking(${wIdx}, '${escapeAttr(shortName)}', ${idx}, event)">
          <span>${timerLabel}</span>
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

/* =========================================================
   3. SPEICHERSCHONENDES LAZY-RENDERING (NUR AKTIVER TAB)
   ========================================================= */
function renderAll() {
  if (!appState) return;
  const stats = calculateStats();
  populatePomodoroTaskDropdown();
  updatePomodoroUI();
  updateLiveClockDisplay();

  if (currentTab !== 'docs' && currentTab !== 'week' && currentTab !== 'time') {
    renderDashboard(stats);
  }
  if (currentTab === 'table') {
    renderTable(stats);
  } else if (currentTab === 'time') {
    renderTimeStudioView();
  } else if (currentTab === 'week') {
    renderWeekOverview();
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
    <div class="current-week-progress-card" onclick="switchTab('time')" title="Klicken für Zeiterfassung, Zeigeruhr & Verhältnis-Balken">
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

  const modCardsHtml = appState.modules.map(mod => {
    const s = stats.moduleStats[mod.shortName];
    const isActive = activeModuleFilter === mod.shortName ? 'active-filter' : '';
    const inProgSub = s.inProgress > 0 ? ` • ⏳ ${s.inProgress}` : '';
    return `
      <div class="stat-card ${isActive}" onclick="setModuleFilter('${escapeAttr(mod.shortName)}')" title="Klicken, um nach ${escapeAttr(mod.fullName)} zu filtern">
        <div>
          <div class="stat-card-header">
            <span class="stat-title">${escapeHtml(mod.shortName)}</span>
            <span class="stat-pct">${s.pct}%</span>
          </div>
          <div class="stat-sub">${escapeHtml(mod.fullName)} (${s.completed}/${s.total}${inProgSub})</div>
          <div class="progress-track">
            <div class="progress-fill" style="width: ${s.pct}%;"></div>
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

/* =========================================================
   WOCHENÜBERSICHT MIT RING, UHR + POMODORO & EINZELNEN TIMERN
   ========================================================= */
function populateWeekOverviewDropdown() {
  const select = document.getElementById('weekOverviewSelect');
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

function selectCurrentWeekInOverview(rerender = true) {
  const select = document.getElementById('weekOverviewSelect');
  if (!select) return;
  const nowIdx = findWeekIndexByDate(new Date());
  select.value = nowIdx !== -1 ? String(nowIdx) : '0';
  if (rerender) {
    renderWeekOverview();
    showToast('📍 Auf aktuelle Woche in der Wochenübersicht gewechselt!');
  }
}

function renderWeekOverview() {
  const select = document.getElementById('weekOverviewSelect');
  if (!select || !appState?.weeks) return;
  if (select.options.length !== appState.weeks.length) {
    populateWeekOverviewDropdown();
  }
  const selIdx = parseInt(select.value, 10) || 0;
  const week = appState.weeks[selIdx];
  if (!week) return;

  let total = 0;
  let completed = 0;
  let inProgress = 0;
  let elapsedSec = 0;

  appState.modules.forEach(mod => {
    const items = week.cells?.[mod.shortName] || [];
    items.forEach((it, idx) => {
      total++;
      elapsedSec += getTaskElapsedSeconds(it, selIdx, mod.shortName, idx);
      if (it.done) completed++;
      else if (it.inProgress) inProgress++;
    });
  });

  const pct = total > 0 ? Math.round((completed / total) * 100) : 0;
  const mondayIso = getWeekMondayDateString(selIdx);
  const weekOneLine = week.weekLabel.replace(/\n/g, ' ');

  const ringBox = document.getElementById('weekOverviewRingContainer');
  if (ringBox) {
    ringBox.innerHTML = `
      <div style="font-weight:800; color:var(--primary-dark); font-size:0.95rem;">
        ${escapeHtml(weekOneLine)}
      </div>
      <div style="font-size:0.76rem; color:var(--text-muted);">
        Wochenstart: Montag, ${escapeHtml(formatIsoDateDE(mondayIso))}
      </div>
      <div class="week-big-ring" style="--cw-pct: ${pct};">
        <div class="week-big-ring-inner">
          <span class="week-big-ring-pct">${pct}%</span>
          <span class="week-big-ring-sub">${completed}/${total} erledigt</span>
        </div>
      </div>
      <div style="width:100%; max-width:340px;">
        <div class="progress-track">
          <div class="progress-fill" style="width:${pct}%;"></div>
        </div>
        <div style="display:flex; justify-content:space-between; font-size:0.75rem; color:var(--text-muted); margin-top:6px;">
          <span>⏳ ${inProgress} angefangen</span>
          <span>⏱️ ${formatDurationHM(elapsedSec)} erfasst</span>
        </div>
      </div>
    `;
  }

  updateLiveClockDisplay();
  updatePomodoroUI();

  const headingEl = document.getElementById('weekOverviewTasksHeading');
  const subEl = document.getElementById('weekOverviewTasksSub');
  const tasksContainer = document.getElementById('weekOverviewTasksContainer');

  if (headingEl) headingEl.textContent = `📋 Aufgaben in ${weekOneLine}`;
  if (subEl) subEl.textContent = `${pct}% (${completed}/${total} erledigt)`;

  if (!tasksContainer) return;
  let modulesHtml = '';

  appState.modules.forEach(mod => {
    const items = week.cells?.[mod.shortName] || [];
    const listHtml = items.length === 0
      ? `<p style="color:var(--text-muted); font-size:0.8rem;">Keine Aufgaben in diesem Modul.</p>`
      : `<ul class="task-list">${items.map((item, idx) => {
          const cleanItemText = stripModuleBracketsFromText(item.text, mod.shortName);
          const isTestat = /testat\s*\d+/i.test(cleanItemText);
          const badgeHtml = isTestat ? `<span class="testat-tag">TESTAT</span>` : '';
          const inProgBadge = (!item.done && item.inProgress) ? `<span class="inprogress-tag">⏳ Angefangen</span>` : '';
          const elapsed = getTaskElapsedSeconds(item, selIdx, mod.shortName, idx);
          const timeBadge = elapsed > 0 ? `<span class="task-time-badge">⏱️ ${formatDurationHM(elapsed)}</span>` : '';
          const isRunningThis = activeTaskTimer &&
            activeTaskTimer.weekIdx === selIdx &&
            activeTaskTimer.shortName === mod.shortName &&
            activeTaskTimer.itemIdx === idx;
          const statusClass = `${item.done ? 'done' : (item.inProgress ? 'in-progress' : '')} ${isRunningThis ? 'timer-running' : ''}`;

          return `
            <li class="task-item ${statusClass}">
              <div class="task-main-row">
                <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} onchange="toggleTaskDone(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                <span class="task-text" onclick="toggleTaskDone(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                  ${escapeHtml(cleanItemText)} ${inProgBadge} ${badgeHtml} ${timeBadge}
                </span>
                <button type="button"
                        class="task-timer-btn ${isRunningThis ? 'active' : ''}"
                        title="Pomodoro-Timer für diese Aufgabe starten/pausieren"
                        onclick="selectTaskForPomodoroAndStart(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, false)">
                  ${isRunningThis ? '⏸️' : '🍅'}
                </button>
                <button type="button"
                        class="task-timer-btn"
                        title="Nur Zeiterfassung für diese Aufgabe starten/stoppen"
                        onclick="toggleTaskTimeTracking(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event)">
                  ⏱️
                </button>
                ${buildTaskActionMenuHtml(selIdx, mod.shortName, idx, item, 'wk')}
              </div>
            </li>
          `;
        }).join('')}</ul>`;

    modulesHtml += `
      <div class="module-focus-card" style="margin-bottom:0;">
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:8px;">
          <h4 style="margin-bottom:0;">${escapeHtml(mod.shortName)} – ${escapeHtml(mod.fullName)}</h4>
          <button type="button" class="stat-doc-btn" onclick="openTaskModal(${selIdx}, '${escapeAttr(mod.shortName)}')">+ Aufgabe</button>
        </div>
        ${listHtml}
      </div>
    `;
  });

  tasksContainer.innerHTML = modulesHtml;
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
  if (!thead || !tbody || !tfoot) return;
  if (typeof updateStickyHeaderOffset === 'function') {
    updateStickyHeaderOffset();
  }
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
          ${renderGeneralModuleDocsCellHtml(m.shortName)}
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
    const isCurrentWeek = (wIdx === currentWeekIdx);
    const rowClass = `${wIdx % 2 === 0 ? 'even-row' : 'odd-row'} ${isCurrentWeek ? 'current-week-row' : ''}`;
    let rowHasMatch = !searchVal && statusFilter === 'all';
    let cellsHtml = '';
    const mondayIso = getWeekMondayDateString(wIdx);
    const mondayDE = formatIsoDateDE(mondayIso);
    visibleModules.forEach(mod => {
      const allItems = week.cells[mod.shortName] || [];
      const filteredItems = allItems
        .map((item, idx) => ({ item, idx }))
        .filter(({ item }) => {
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
        const remainingDocs = getRemainingWeekDocs(wIdx, mod.shortName, shownDocIds);
        const remainingDocsHtml = renderUnassignedWeekDocsHtml(remainingDocs);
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
          const timeBadgeHtml = elapsedSec > 0
            ? `<span class="task-time-badge">⏱️ ${formatDurationHM(elapsedSec)}</span>`
            : '';
          const statusClass = `${item.done ? 'done' : (item.inProgress ? 'in-progress' : '')} ${isRunningThis ? 'timer-running' : ''}`;
          const taskDocs = getDocsForTask(wIdx, mod.shortName, cleanItemText);
          taskDocs.forEach(d => shownDocIds.add(d.id));
          const folderKey = `tbl_${wIdx}_${mod.shortName.replace(/\s+/g, '')}_${idx}`;
          const docsChipsHtml = renderTaskDocChipsHtml(taskDocs, folderKey);
          const actionMenuHtml = buildTaskActionMenuHtml(wIdx, mod.shortName, idx, item, 'tbl');
          return `
            <li class="task-item ${statusClass}"
                draggable="true"
                ondragstart="handleTaskDragStart(event, ${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})"
                ondragend="handleTaskDragEnd(event)"
                ondragover="handleTaskDragOverItem(event)"
                ondragleave="handleTaskDragLeaveItem(event)"
                ondrop="handleTaskDropOnItem(event, ${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
              <div class="task-main-row">
                <span class="drag-handle" title="Ziehen zum Verschieben (nimmt angehängte Dateien automatisch mit!)">⠿</span>
                <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} onchange="toggleTaskDone(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                <span class="task-text" onclick="toggleTaskDone(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                  ${escapeHtml(cleanItemText)} ${inProgBadge} ${badgeHtml} ${timeBadgeHtml}
                </span>
                <button type="button"
                        class="task-timer-btn ${isRunningThis ? 'active' : ''}"
                        title="Pomodoro-Timer für diese Aufgabe starten"
                        onclick="selectTaskForPomodoroAndStart(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, false)">
                  ${isRunningThis ? '⏸️' : '🍅'}
                </button>
                ${actionMenuHtml}
              </div>
              ${docsChipsHtml}
            </li>
          `;
        }).join('');
        const remainingDocs = getRemainingWeekDocs(wIdx, mod.shortName, shownDocIds);
        const remainingDocsHtml = renderUnassignedWeekDocsHtml(remainingDocs);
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
              <span>${escapeHtml(week.weekLabel)}</span>
              <span class="week-mon-hint">Mo: ${mondayDE}</span>
            </div>
            ${currentBadge}
          </td>
          ${cellsHtml}
        </tr>
      `;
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
      ${visibleModules.map(m => {
        const s = stats.moduleStats[m.shortName];
        return `
          <td data-module="${escapeAttr(m.shortName)}">
            <div class="progress-track">
              <div class="progress-fill" style="width: ${s.pct}%;"></div>
            </div>
          </td>
        `;
      }).join('')}
    </tr>
  `;
}

/* =========================================================
   4. DRAG & DROP IN SPALTEN & AUF AUFGABEN
   ========================================================= */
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

/* =========================================================
   5. TAB 2: WOCHEN-FOKUS & RÜCKSTÄNDE
   ========================================================= */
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
  appState.modules.forEach(mod => {
    const items = week.cells[mod.shortName] || [];
    if (items.length === 0) return;
    const shownDocIds = new Set();
    const listHtml = items.map((item, idx) => {
      weekTotal++;
      if (item.done) weekDone++;
      const cleanItemText = stripModuleBracketsFromText(item.text, mod.shortName);
      const statusClass = item.done ? 'done' : (item.inProgress ? 'in-progress' : '');
      const inProgBadge = (!item.done && item.inProgress) ? `<span class="inprogress-tag">⏳ Angefangen</span>` : '';
      const elapsedSec = getTaskElapsedSeconds(item, selIdx, mod.shortName, idx);
      const timeBadge = elapsedSec > 0 ? `<span class="task-time-badge">⏱️ ${formatDurationHM(elapsedSec)}</span>` : '';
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
            ondragover="handleTaskDragOverItem(event)"
            ondragleave="handleTaskDragLeaveItem(event)"
            ondrop="handleTaskDropOnItem(event, ${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
          <div class="task-main-row">
            <input type="checkbox" class="task-checkbox" ${item.done ? 'checked' : ''} onchange="toggleTaskDone(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
            <span class="task-text" onclick="toggleTaskDone(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
              ${escapeHtml(cleanItemText)} ${inProgBadge} ${timeBadge}
            </span>
            <button type="button"
                    class="task-timer-btn ${isRunningThis ? 'active' : ''}"
                    title="Pomodoro-Timer für diese Aufgabe starten"
                    onclick="selectTaskForPomodoroAndStart(${selIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, false)">
              ${isRunningThis ? '⏸️' : '🍅'}
            </button>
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
           ondragover="handleCellDragOver(event)"
           ondragleave="handleCellDragLeave(event)"
           ondrop="handleCellDrop(event, ${selIdx}, '${escapeAttr(mod.shortName)}')">
        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
          <h4 style="margin-bottom:0;">${escapeHtml(mod.shortName)} – ${escapeHtml(mod.fullName)}</h4>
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
          const docsChipsHtml = renderTaskDocChipsHtml(taskDocs, `ovd_${wIdx}_${mod.shortName}_${idx}`);
          return `
            <li class="task-item ${item.inProgress ? 'in-progress' : ''}">
              <div class="task-main-row">
                <input type="checkbox" class="task-checkbox" onchange="toggleTaskDone(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                <span class="task-text" onclick="toggleTaskDone(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx})">
                  ${escapeHtml(cleanItemText)} ${item.inProgress ? '<span class="inprogress-tag">⏳ Angefangen</span>' : ''}
                </span>
                <button type="button"
                        class="task-timer-btn"
                        title="Pomodoro-Timer für diese Aufgabe starten"
                        onclick="selectTaskForPomodoroAndStart(${wIdx}, '${escapeAttr(mod.shortName)}', ${idx}, event, false)">
                  🍅
                </button>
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

/* =========================================================
   6. AUFGABEN ABHAKEN, HINZUFÜGEN, BEARBEITEN, DAUERHAFT LÖSCHEN & WIEDERHERSTELLEN
   ========================================================= */
function toggleTaskDone(weekIdx, shortName, itemIdx) {
  const items = appState.weeks[weekIdx]?.cells[shortName];
  if (!items || !items[itemIdx]) return;
  const item = items[itemIdx];
  if (activeTaskTimer && activeTaskTimer.weekIdx === weekIdx && activeTaskTimer.shortName === shortName && activeTaskTimer.itemIdx === itemIdx) {
    commitActiveTaskTimerElapsed();
    activeTaskTimer = null;
  }
  item.done = !item.done;
  if (item.done) item.inProgress = false;
  saveState();
  renderAll();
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
      const oldTaskText = stripModuleBracketsFromText(existingItem.text, origMod);
      let movedDocsCount = 0;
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
    elapsedSec: 0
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
  showToast('🗑️ Aufgabe dauerhaft gelöscht (über „♻️ Gelöschte“ wiederherstellbar).');
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync(400);
}

function openDeletedTasksModal() {
  const listEl = document.getElementById('deletedTasksList');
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
  openModal('deletedTasksModal');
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

/* =========================================================
   7. TAB 4: E-MAIL BRIEFING GENERATOR (AKTUELLER OFFENER STAND) & PDF-EXPORT
   ========================================================= */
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