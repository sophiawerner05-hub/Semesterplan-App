/* =========================================================
   UNTERPROGRAMM 3: LAUFZEIT, MITLAUFENDE TABELLEN-KOPFZEILE,
   AUTO-SCROLL BEIM DRAG & DROP, HANDY-MODI, SWIPE-SYNC,
   DEDUPLIZIERUNG, GELÖSCHT-SPEICHER & AUTO-STOPP (ui-runtime.js)
   ========================================================= */
var MOBILE_LAYOUT_KEY = 'semesterplan_mobile_layout_style';
var AUTO_BACKUP_DB_KEY = 'semesterplan_auto_offline_backup_v1';

var loadingDepth = 0;
var currentActionAbortController = null;
var actionCancelledFlag = false;
var toastTimer = null;

/* =========================================================
   1. LADEKREIS & SOFORTIGES ABBRECHEN LAUFENDER AKTIONEN
   ========================================================= */
function startCancelableOperation(message = 'Lädt...') {
  actionCancelledFlag = false;
  if (!currentActionAbortController || currentActionAbortController.signal.aborted) {
    currentActionAbortController = new AbortController();
  }
  showLoading(message);
  return currentActionAbortController.signal;
}

function updateLoadingText(message) {
  const txt = document.getElementById('globalLoadingText');
  if (txt && message) txt.textContent = message;
}

function getActiveAbortSignal() {
  if (!currentActionAbortController) {
    currentActionAbortController = new AbortController();
  }
  return currentActionAbortController.signal;
}

function isCurrentActionCancelled() {
  return actionCancelledFlag || Boolean(currentActionAbortController && currentActionAbortController.signal.aborted);
}

function showLoading(message = 'Lädt...') {
  loadingDepth++;
  const el = document.getElementById('globalLoadingIndicator');
  const txt = document.getElementById('globalLoadingText');
  if (txt) txt.textContent = message;
  if (el) el.classList.add('active');
}

function hideLoading() {
  loadingDepth = Math.max(0, loadingDepth - 1);
  if (loadingDepth === 0) {
    document.getElementById('globalLoadingIndicator')?.classList.remove('active');
  }
}

function forceHideLoading() {
  loadingDepth = 0;
  document.getElementById('globalLoadingIndicator')?.classList.remove('active');
}

function cancelCurrentRunningAction() {
  actionCancelledFlag = true;
  if (currentActionAbortController) {
    try {
      currentActionAbortController.abort();
    } catch (e) {}
  }
  currentActionAbortController = new AbortController();
  if (typeof isSyncInProgress !== 'undefined') isSyncInProgress = false;
  if (typeof isDriveSyncInProgress !== 'undefined') isDriveSyncInProgress = false;
  forceHideLoading();
  showToast('⏹️ Laufende Aktion wurde abgebrochen.');
}

/* =========================================================
   2. DYNAMISCHE HÖHENBERECHNUNG FÜR MITLAUFENDE MODULNAMEN
   ========================================================= */
function updateStickyHeaderOffset() {
  const headerEl = document.getElementById('appMainHeader') || document.querySelector('header');
  if (!headerEl) return;
  const rect = headerEl.getBoundingClientRect();
  const offsetPx = Math.max(48, Math.round(rect.height));
  document.documentElement.style.setProperty('--sticky-header-offset', `${offsetPx}px`);
}

/* =========================================================
   3. AUTOMATISCHES RUNTER- & HOCHSCROLLEN BEIM DRAG & DROP
   ========================================================= */
var dragScrollVelocity = 0;
var dragScrollRafId = null;

function performContinuousDragScroll() {
  if (dragScrollVelocity !== 0) {
    window.scrollBy(0, dragScrollVelocity);
    dragScrollRafId = requestAnimationFrame(performContinuousDragScroll);
  } else {
    dragScrollRafId = null;
  }
}

function stopDragAutoScroll() {
  dragScrollVelocity = 0;
  if (dragScrollRafId) {
    cancelAnimationFrame(dragScrollRafId);
    dragScrollRafId = null;
  }
}

function initDragAutoScroll() {
  window.addEventListener('dragover', (e) => {
    const y = e.clientY;
    if (typeof y !== 'number' || y <= 0) return;
    const viewportH = window.innerHeight;
    const headerEl = document.getElementById('appMainHeader');
    const topBoundary = (headerEl ? headerEl.offsetHeight : 64) + 85;
    const bottomBoundary = viewportH - 95;

    if (y > bottomBoundary) {
      const intensity = Math.min(1, (y - bottomBoundary) / 85);
      dragScrollVelocity = Math.round(6 + intensity * 18);
      if (!dragScrollRafId) {
        dragScrollRafId = requestAnimationFrame(performContinuousDragScroll);
      }
    } else if (y < topBoundary) {
      const intensity = Math.min(1, (topBoundary - y) / 85);
      dragScrollVelocity = -Math.round(6 + intensity * 18);
      if (!dragScrollRafId) {
        dragScrollRafId = requestAnimationFrame(performContinuousDragScroll);
      }
    } else {
      stopDragAutoScroll();
    }
  }, { passive: true });

  window.addEventListener('dragend', stopDragAutoScroll, { passive: true });
  window.addEventListener('drop', stopDragAutoScroll, { passive: true });
}

/* =========================================================
   4. HANDY-MODUS (KOMPAKT VS. LISTE) & QUERFORMAT
   ========================================================= */
function detectAndApplyOrientationMode() {
  const isLandscapeViewport = window.innerWidth > window.innerHeight && window.innerWidth <= 1024;
  document.body.classList.toggle('auto-landscape-active', isLandscapeViewport);
  if (document.body.classList.contains('iphone-view-mode') && window.innerWidth <= 932) {
    document.body.classList.toggle('landscape-mode', isLandscapeViewport);
  }
  updateStickyHeaderOffset();
}

function applyMobileLayoutPreference(showFeedback = false) {
  const pref = localStorage.getItem(MOBILE_LAYOUT_KEY) || 'compact';
  const isCompact = (pref === 'compact');
  document.body.classList.toggle('mobile-compact-view', isCompact);
  document.body.classList.toggle('mobile-list-view', !isCompact);

  const headerBtn = document.getElementById('mobileHeaderLayoutBtn');
  if (headerBtn) {
    headerBtn.textContent = isCompact ? '📐 Kompakt ⇄' : '📋 Liste ⇄';
  }
  const drawerLabel = document.getElementById('drawerMobileLayoutLabel');
  if (drawerLabel) {
    drawerLabel.textContent = isCompact
      ? 'Handy-Ansicht: Kompakt aktiv (zu Liste wechseln)'
      : 'Handy-Ansicht: Liste aktiv (zu Kompakt wechseln)';
  }
  const bannerBtn = document.getElementById('mobileBannerLayoutBtn');
  if (bannerBtn) {
    bannerBtn.textContent = isCompact ? '📋 Zu Liste' : '📐 Zu Kompakt';
  }
  if (showFeedback) {
    showToast(isCompact
      ? '📐 Kompakt-Ansicht aktiviert (mehrspaltig)'
      : '📋 Listen-Ansicht aktiviert (Modul-Übersicht oben bleibt kompakt)');
  }
}

function toggleMobileLayoutStyle() {
  const current = localStorage.getItem(MOBILE_LAYOUT_KEY) || 'compact';
  const next = current === 'compact' ? 'list' : 'compact';
  localStorage.setItem(MOBILE_LAYOUT_KEY, next);
  applyMobileLayoutPreference(true);
}

function toggleIphoneView() {
  const isIphone = document.body.classList.toggle('iphone-view-mode');
  if (!isIphone) document.body.classList.remove('landscape-mode');
  localStorage.setItem('semesterplan_iphone_view', isIphone ? 'true' : 'false');
  updateIphoneBtnState();
  updateStickyHeaderOffset();
  showToast(isIphone ? '📱 Handy-Ansicht aktiviert' : '💻 Desktop-Tabellenansicht aktiviert');
}

function toggleLandscapePreview() {
  if (!document.body.classList.contains('iphone-view-mode')) {
    document.body.classList.add('iphone-view-mode');
  }
  const isLand = document.body.classList.toggle('landscape-mode');
  updateIphoneBtnState();
  updateStickyHeaderOffset();
  showToast(isLand ? '🔄 Handy-Querformat (Landscape) aktiviert!' : '📱 Handy-Hochformat (Portrait) aktiviert!');
}

function updateIphoneBtnState() {
  const btn = document.getElementById('iphoneViewBtn');
  const landBtn = document.getElementById('landscapeToggleBtn');
  const isIphone = document.body.classList.contains('iphone-view-mode');
  const isLand = document.body.classList.contains('landscape-mode');
  if (btn) btn.textContent = isIphone ? '💻 Desktop-Ansicht' : '📱 Handy-Ansicht';
  if (landBtn) {
    landBtn.classList.toggle('hidden', !isIphone);
    landBtn.textContent = isLand ? '📱 Hochformat' : '🔄 Querformat';
  }
}

/* =========================================================
   5. SEITENMENÜ (DRAWER), FARBSCHEMATA & MODALS
   ========================================================= */
function toggleSideDrawer() {
  const drawer = document.getElementById('sideMenuDrawer');
  const backdrop = document.getElementById('sideDrawerBackdrop');
  if (!drawer || !backdrop) return;
  const isOpen = drawer.classList.toggle('open');
  backdrop.classList.toggle('open', isOpen);
}

function closeSideDrawer() {
  document.getElementById('sideMenuDrawer')?.classList.remove('open');
  document.getElementById('sideDrawerBackdrop')?.classList.remove('open');
}

function buildThemeMenuUI() {
  if (typeof THEMES === 'undefined') return;
  const html = Object.entries(THEMES).map(([key, t]) => `
    <button type="button" class="theme-option-item" data-theme-key="${key}" onclick="changeTheme('${key}', true)">
      <span class="theme-preview-dots">
        <span class="dot" style="background:${t.colors[0]}"></span>
        <span class="dot" style="background:${t.colors[1]}"></span>
        <span class="dot" style="background:${t.colors[2]}"></span>
      </span>
      <span class="theme-option-label">${escapeHtml(t.label)}</span>
    </button>
  `).join('');
  const menu = document.getElementById('themeMenu');
  if (menu) menu.innerHTML = html;
  const drawerList = document.getElementById('drawerThemeList');
  if (drawerList) drawerList.innerHTML = html;
}

function toggleThemeMenu(event) {
  if (event) event.stopPropagation();
  const menu = document.getElementById('themeMenu');
  if (!menu) return;
  menu.classList.toggle('hidden');

  if (!menu.classList.contains('hidden')) {
    const rect = menu.getBoundingClientRect();
    if (rect.right > window.innerWidth - 12 || window.innerWidth <= 1180) {
      menu.style.left = '0';
      menu.style.right = 'auto';
      menu.style.maxWidth = 'calc(100vw - 24px)';
    }
  }
}

function changeTheme(themeName, showNotification = true) {
  if (typeof THEMES === 'undefined') return;
  const themeKey = THEMES[themeName] ? themeName : 'rose';
  const themeObj = THEMES[themeKey];
  document.documentElement.setAttribute('data-theme', themeKey);
  localStorage.setItem(THEME_KEY, themeKey);

  const dotsEl = document.getElementById('currentThemeDots');
  const labelEl = document.getElementById('currentThemeLabel');
  if (dotsEl) {
    dotsEl.innerHTML = `
      <span class="dot" style="background:${themeObj.colors[0]}"></span>
      <span class="dot" style="background:${themeObj.colors[1]}"></span>
      <span class="dot" style="background:${themeObj.colors[2]}"></span>
    `;
  }
  if (labelEl) labelEl.textContent = themeObj.label;

  document.querySelectorAll('.theme-option-item').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-theme-key') === themeKey);
  });
  document.getElementById('themeMenu')?.classList.add('hidden');
  if (typeof renderEmailPreview === 'function' && currentTab === 'email') {
    renderEmailPreview();
  }
  if (showNotification) {
    showToast(`🎨 Farbdesign „${themeObj.label}“ aktiviert!`);
  }
}

function openModal(id) {
  document.getElementById(id)?.classList.add('open');
  if (id === 'deletedTasksModal' || id === 'trashModal') {
    renderTrashModalContent();
  }
}

function closeModal(id) {
  document.getElementById(id)?.classList.remove('open');
}

function showToast(msg) {
  const t = document.getElementById('toast');
  if (!t) return;
  t.textContent = msg;
  t.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 3200);
}

/* =========================================================
   6. SWIPE-NEULADEN & SYNCHRONISIERUNG AUF IPAD & HANDY
   ========================================================= */
var touchStartY = 0;
var touchPullActive = false;

function initTouchSwipeToSync() {
  window.addEventListener('touchstart', (e) => {
    if (window.scrollY <= 5 && e.touches && e.touches.length === 1) {
      touchStartY = e.touches[0].clientY;
      touchPullActive = true;
    } else {
      touchPullActive = false;
    }
  }, { passive: true });

  window.addEventListener('touchmove', (e) => {
    if (!touchPullActive || !e.touches || e.touches.length !== 1) return;
    const deltaY = e.touches[0].clientY - touchStartY;
    const indicator = document.getElementById('swipeSyncIndicator');
    if (deltaY > 65 && window.scrollY <= 2) {
      indicator?.classList.add('pulling');
    } else {
      indicator?.classList.remove('pulling');
    }
  }, { passive: true });

  window.addEventListener('touchend', async () => {
    const indicator = document.getElementById('swipeSyncIndicator');
    if (indicator && indicator.classList.contains('pulling')) {
      indicator.classList.remove('pulling');
      await triggerSwipeReloadAndSync();
    }
    touchPullActive = false;
  }, { passive: true });

  window.addEventListener('pageshow', (event) => {
    if (event.persisted) {
      triggerSwipeReloadAndSync(true);
    }
  });
}

async function triggerSwipeReloadAndSync(silent = false) {
  if (!silent) {
    showToast('🔄 Aktualisiere App & synchronisiere mit Google / Drive...');
  }
  if (typeof refreshDocsCache === 'function') await refreshDocsCache();
  if (typeof renderAll === 'function') renderAll();
  if (typeof isGoogleConnected === 'function' && isGoogleConnected()) {
    if (typeof syncWithGoogleTasksAPI === 'function') {
      await syncWithGoogleTasksAPI(silent);
    }
    if (typeof syncDocumentsWithGoogleDrive === 'function') {
      await syncDocumentsWithGoogleDrive(silent);
    }
  }
}

/* =========================================================
   7. DATEIEN OHNE DOPPELN IN DER ZEITERFASSUNG ANZEIGEN
   ========================================================= */
function deduplicateModuleDocs() {
  if (!window.appState || !Array.isArray(appState.moduleDocs)) return 0;

  const seenKeys = new Set();
  const uniqueDocs = [];
  let removedCount = 0;

  for (const doc of appState.moduleDocs) {
    if (!doc) continue;

    const normalizedTitle = String(doc.title || doc.fileName || '').trim().toLowerCase();
    const weekKey = (doc.weekIdx === null || doc.weekIdx === undefined) ? 'all' : String(doc.weekIdx);
    const taskKey = String(doc.taskText || '').trim().toLowerCase();

    const primaryKey = doc.driveFileId
      ? `drive:${doc.driveFileId}:${weekKey}:${taskKey}`
      : (doc.id ? `id:${doc.id}` : null);

    const secondaryKey = `meta:${doc.moduleShort || ''}|${weekKey}|${taskKey}|${normalizedTitle}|${doc.size || 0}`;

    if ((primaryKey && seenKeys.has(primaryKey)) || seenKeys.has(secondaryKey)) {
      removedCount++;
      continue;
    }

    if (primaryKey) seenKeys.add(primaryKey);
    seenKeys.add(secondaryKey);
    uniqueDocs.push(doc);
  }

  if (removedCount > 0) {
    appState.moduleDocs = uniqueDocs;
    if (typeof persistState === 'function') persistState();
  }

  return removedCount;
}

function getDocsForTimeTrackingTask(weekIdx, shortName, taskText, taskIdx = -1) {
  if (!window.appState || !Array.isArray(appState.moduleDocs)) return [];
  deduplicateModuleDocs();

  const cleanTask = String(taskText || '').trim().toLowerCase();
  const matched = [];
  const usedIds = new Set();

  for (const doc of appState.moduleDocs) {
    if (!doc || doc.moduleShort !== shortName) continue;
    if (usedIds.has(doc.id)) continue;

    const docWeek = (doc.weekIdx === null || doc.weekIdx === undefined || doc.weekIdx === -1)
      ? null
      : Number(doc.weekIdx);

    const sameWeek = (weekIdx !== null && weekIdx !== undefined && Number(weekIdx) >= 0)
      ? (docWeek === Number(weekIdx))
      : false;

    const docTask = String(doc.taskText || '').trim().toLowerCase();
    const sameTaskText = cleanTask && docTask && (docTask === cleanTask || docTask.includes(cleanTask) || cleanTask.includes(docTask));
    const sameTaskIdx = (taskIdx >= 0 && doc.taskIdx !== undefined && Number(doc.taskIdx) === Number(taskIdx));

    if (sameWeek && (sameTaskText || sameTaskIdx)) {
      usedIds.add(doc.id);
      matched.push(doc);
    }
  }

  return matched;
}

function renderTimeTrackingDocChips(weekIdx, shortName, taskText, taskIdx = -1) {
  const docs = getDocsForTimeTrackingTask(weekIdx, shortName, taskText, taskIdx);
  if (!docs || docs.length === 0) return '';

  const chipsHtml = docs.map(doc => {
    const isSol = doc.category === 'Lösungen' || /lösung|loesung|solution/i.test(doc.title || '');
    const icon = isSol ? '✅' : '📄';
    const cls = isSol ? 'task-doc-chip solution-chip' : 'task-doc-chip';
    const safeId = typeof escapeAttr === 'function' ? escapeAttr(doc.id) : String(doc.id);
    const safeTitle = typeof escapeHtml === 'function' ? escapeHtml(doc.title || doc.fileName || 'Dokument') : String(doc.title || '');

    return `
      <span class="${cls}"
            onclick="event.stopPropagation(); if (typeof previewModuleDoc === 'function') previewModuleDoc('${safeId}');"
            title="${safeTitle} – Klicken zum Öffnen">
        <span>${icon}</span>
        <span class="task-doc-chip-title">${safeTitle}</span>
      </span>
    `;
  }).join('');

  return `<div class="task-docs-row" style="margin-top:6px;">${chipsHtml}</div>`;
}

/* =========================================================
   8. GELÖSCHT-SPEICHER FÜR DATEIEN & ALLES ENDGÜLTIG LÖSCHEN
   ========================================================= */
function ensureTrashArrays() {
  if (!window.appState) return;
  if (!Array.isArray(appState.deletedTasksHistory)) {
    appState.deletedTasksHistory = [];
  }
  if (!Array.isArray(appState.deletedDocsHistory)) {
    appState.deletedDocsHistory = [];
  }
}

function moveDocToTrash(docId) {
  if (!window.appState || !Array.isArray(appState.moduleDocs)) return false;
  ensureTrashArrays();

  const idx = appState.moduleDocs.findIndex(d => d && d.id === docId);
  if (idx === -1) return false;

  const [removedDoc] = appState.moduleDocs.splice(idx, 1);
  removedDoc.deletedAt = new Date().toISOString();

  if (!appState.deletedDocsHistory.some(d => d && d.id === removedDoc.id)) {
    appState.deletedDocsHistory.unshift(removedDoc);
  }

  if (typeof persistState === 'function') persistState();
  if (typeof renderAll === 'function') renderAll();
  renderTrashModalContent();
  showToast('🗑️ Datei in den Gelöscht-Speicher verschoben.');
  return true;
}

function restoreDeletedDoc(docId) {
  ensureTrashArrays();
  const idx = appState.deletedDocsHistory.findIndex(d => d && d.id === docId);
  if (idx === -1) return false;

  const [doc] = appState.deletedDocsHistory.splice(idx, 1);
  delete doc.deletedAt;

  if (!Array.isArray(appState.moduleDocs)) appState.moduleDocs = [];
  if (!appState.moduleDocs.some(d => d && d.id === doc.id)) {
    appState.moduleDocs.push(doc);
  }

  if (typeof persistState === 'function') persistState();
  if (typeof renderAll === 'function') renderAll();
  renderTrashModalContent();
  showToast('♻️ Datei wiederhergestellt!');
  return true;
}

async function permanentlyDeleteDocFromTrash(docId) {
  ensureTrashArrays();
  const idx = appState.deletedDocsHistory.findIndex(d => d && d.id === docId);
  if (idx === -1) return;

  appState.deletedDocsHistory.splice(idx, 1);

  if (typeof deleteDocBlobFromDB === 'function') {
    try { await deleteDocBlobFromDB(docId); } catch (e) { console.warn(e); }
  }

  if (typeof persistState === 'function') persistState();
  renderTrashModalContent();
  showToast('🗑️ Datei endgültig gelöscht.');
}

async function emptyEntireTrash() {
  ensureTrashArrays();
  const taskCount = appState.deletedTasksHistory.length;
  const docCount = appState.deletedDocsHistory.length;

  if (taskCount === 0 && docCount === 0) {
    showToast('ℹ️ Der Gelöscht-Speicher ist bereits leer.');
    return;
  }

  const confirmed = confirm(
    `Möchtest du wirklich den gesamten Gelöscht-Speicher endgültig leeren?\n\n` +
    `• ${taskCount} gelöschte Aufgabe(n)\n` +
    `• ${docCount} gelöschte Datei(en)\n\n` +
    `Dieser Vorgang kann nicht rückgängig gemacht werden.`
  );
  if (!confirmed) return;

  if (typeof deleteDocBlobFromDB === 'function') {
    for (const doc of appState.deletedDocsHistory) {
      if (doc && doc.id) {
        try { await deleteDocBlobFromDB(doc.id); } catch (e) { console.warn(e); }
      }
    }
  }

  appState.deletedTasksHistory = [];
  appState.deletedDocsHistory = [];

  if (typeof persistState === 'function') persistState();
  renderTrashModalContent();
  showToast('🧹 Gelöscht-Speicher wurde vollständig geleert.');
}

window.currentTrashTab = window.currentTrashTab || 'all';

function switchTrashTab(tabName) {
  window.currentTrashTab = tabName;
  renderTrashModalContent();
}

function renderTrashModalContent(containerId = 'deletedItemsContainer') {
  ensureTrashArrays();
  const container = document.getElementById(containerId) || document.getElementById('deletedTasksContainer');
  if (!container) return;

  const tasks = appState.deletedTasksHistory || [];
  const docs = appState.deletedDocsHistory || [];
  const tab = window.currentTrashTab || 'all';

  const escapeFn = typeof escapeHtml === 'function' ? escapeHtml : (s => String(s || ''));
  const attrFn = typeof escapeAttr === 'function' ? escapeAttr : (s => String(s || ''));

  const headerHtml = `
    <div style="display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:8px; margin-bottom:14px; padding-bottom:10px; border-bottom:1px solid var(--border, #e5e7eb);">
      <div style="display:flex; gap:6px; flex-wrap:wrap;">
        <button type="button" class="btn ${tab === 'all' ? 'btn-primary' : 'btn-secondary'}" onclick="switchTrashTab('all')">
          Alle (${tasks.length + docs.length})
        </button>
        <button type="button" class="btn ${tab === 'tasks' ? 'btn-primary' : 'btn-secondary'}" onclick="switchTrashTab('tasks')">
          Aufgaben (${tasks.length})
        </button>
        <button type="button" class="btn ${tab === 'docs' ? 'btn-primary' : 'btn-secondary'}" onclick="switchTrashTab('docs')">
          Dateien (${docs.length})
        </button>
      </div>
      <button type="button"
              class="btn"
              onclick="emptyEntireTrash()"
              style="background:#dc2626; color:#fff; border:none; font-weight:600;${(tasks.length + docs.length) === 0 ? ' opacity:0.5;' : ''}"
              ${(tasks.length + docs.length) === 0 ? 'disabled' : ''}>
        🗑️ Alles endgültig löschen
      </button>
    </div>
  `;

  let listHtml = '';

  if (tab === 'all' || tab === 'tasks') {
    if (tasks.length > 0) {
      listHtml += `<h4 style="margin:10px 0 6px;">Gelöschte Aufgaben</h4>`;
      listHtml += tasks.map((t, idx) => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; margin-bottom:6px; border:1px solid var(--border, #e5e7eb); border-radius:8px;">
          <div style="min-width:0;">
            <div style="font-weight:600; word-break:break-word;">${escapeFn(t.text || 'Aufgabe')}</div>
            <div style="font-size:12px; opacity:0.75;">${escapeFn(t.moduleShort || '')} ${t.weekLabel ? '· ' + escapeFn(t.weekLabel) : ''}</div>
          </div>
          <div style="display:flex; gap:6px; flex-shrink:0;">
            <button type="button" class="btn btn-secondary" onclick="if (typeof restoreDeletedTask === 'function') restoreDeletedTask(${idx});">
              ♻️ Wiederherstellen
            </button>
          </div>
        </div>
      `).join('');
    }
  }

  if (tab === 'all' || tab === 'docs') {
    if (docs.length > 0) {
      listHtml += `<h4 style="margin:14px 0 6px;">Gelöschte Dateien</h4>`;
      listHtml += docs.map(d => `
        <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; padding:8px 10px; margin-bottom:6px; border:1px solid var(--border, #e5e7eb); border-radius:8px;">
          <div style="min-width:0;">
            <div style="font-weight:600; word-break:break-word;">📄 ${escapeFn(d.title || d.fileName || 'Datei')}</div>
            <div style="font-size:12px; opacity:0.75;">${escapeFn(d.moduleShort || 'Allgemein')} ${d.category ? '· ' + escapeFn(d.category) : ''}</div>
          </div>
          <div style="display:flex; gap:6px; flex-shrink:0;">
            <button type="button" class="btn btn-secondary" onclick="restoreDeletedDoc('${attrFn(d.id)}')">
              ♻️ Wiederherstellen
            </button>
            <button type="button" class="btn" style="background:#fee2e2; color:#b91c1c; border:1px solid #fecaca;" onclick="permanentlyDeleteDocFromTrash('${attrFn(d.id)}')">
              🗑️
            </button>
          </div>
        </div>
      `).join('');
    }
  }

  if (!listHtml) {
    listHtml = `<p style="padding:18px 8px; text-align:center; opacity:0.75;">🎉 Keine gelöschten Einträge in dieser Ansicht.</p>`;
  }

  container.innerHTML = headerHtml + listHtml;
}

/* =========================================================
   9. AUTO-STOPP BEIM ABHAKEN & „AUFGABE FERTIG“-BUTTON
   ========================================================= */
function stopTrackingForTaskIfActive(weekIdx, shortName, itemIdx) {
  if (!window.appState) return false;
  const item = appState.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  let stoppedSomething = false;

  if (
    typeof activeTaskTimer !== 'undefined' &&
    activeTaskTimer &&
    Number(activeTaskTimer.weekIdx) === Number(weekIdx) &&
    String(activeTaskTimer.shortName) === String(shortName) &&
    Number(activeTaskTimer.itemIdx) === Number(itemIdx)
  ) {
    const elapsedNow = Math.max(0, Math.floor((Date.now() - activeTaskTimer.startedAt) / 1000));
    if (item) {
      item.elapsedSec = (Number(item.elapsedSec) || 0) + elapsedNow;
    }
    activeTaskTimer = null;
    stoppedSomething = true;
  }

  if (
    typeof pomodoroState !== 'undefined' &&
    pomodoroState &&
    pomodoroState.running &&
    pomodoroState.linkedTask &&
    Number(pomodoroState.linkedTask.weekIdx) === Number(weekIdx) &&
    String(pomodoroState.linkedTask.shortName) === String(shortName) &&
    Number(pomodoroState.linkedTask.itemIdx) === Number(itemIdx)
  ) {
    if (typeof pausePomodoroTimer === 'function') {
      pausePomodoroTimer(true);
    } else {
      pomodoroState.running = false;
      if (pomodoroState.intervalId) {
        clearInterval(pomodoroState.intervalId);
        pomodoroState.intervalId = null;
      }
    }
    stoppedSomething = true;
  }

  return stoppedSomething;
}

function completeTaskAndStopTracking(weekIdx, shortName, itemIdx, forceDone = true) {
  if (!window.appState) return;
  const item = appState.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
  if (!item) return;

  const nextDone = forceDone ? true : !item.done;
  item.done = nextDone;
  if (item.done) {
    item.inProgress = false;
  }

  const wasTracking = stopTrackingForTaskIfActive(weekIdx, shortName, itemIdx);

  if (typeof persistState === 'function') persistState();
  if (typeof saveState === 'function') saveState();
  if (typeof renderAll === 'function') renderAll();
  if (typeof updateLiveTrackingBanner === 'function') updateLiveTrackingBanner();
  renderTimeTrackingFinishButton();

  if (item.done && wasTracking) {
    showToast(`✅ „${item.text}“ erledigt & Zeiterfassung gestoppt!`);
  } else if (item.done) {
    showToast(`✅ „${item.text}“ als erledigt markiert.`);
  } else {
    showToast(`↩️ „${item.text}“ wieder als offen markiert.`);
  }
}

function installAutoStopOnTaskDoneHook() {
  if (typeof window.toggleTaskDone === 'function' && !window.toggleTaskDone._autoStopWrapped) {
    const origToggleTaskDone = window.toggleTaskDone;
    const wrappedToggleTaskDone = function(weekIdx, shortName, itemIdx, ...rest) {
      const item = window.appState?.weeks?.[weekIdx]?.cells?.[shortName]?.[itemIdx];
      const willBecomeDone = item ? !item.done : true;
      const result = origToggleTaskDone.apply(this, [weekIdx, shortName, itemIdx, ...rest]);
      if (willBecomeDone) {
        stopTrackingForTaskIfActive(weekIdx, shortName, itemIdx);
        if (typeof persistState === 'function') persistState();
        if (typeof saveState === 'function') saveState();
        if (typeof updateLiveTrackingBanner === 'function') updateLiveTrackingBanner();
        renderTimeTrackingFinishButton();
      }
      return result;
    };
    wrappedToggleTaskDone._autoStopWrapped = true;
    window.toggleTaskDone = wrappedToggleTaskDone;
  }
}

function renderTimeTrackingFinishButton() {
  const hostId = 'timeStudioFinishTaskBtnWrap';
  let wrap = document.getElementById(hostId);

  if (!wrap) {
    const startBtn =
      document.getElementById('studioStartPomodoroBtn') ||
      document.getElementById('studioStartStopwatchBtn') ||
      document.getElementById('pomodoroStartBtn');
    if (startBtn && startBtn.parentElement) {
      wrap = document.createElement('span');
      wrap.id = hostId;
      startBtn.parentElement.appendChild(wrap);
    }
  }

  if (!wrap) return;

  const linked =
    (typeof activeTaskTimer !== 'undefined' && activeTaskTimer) ? activeTaskTimer :
    (typeof pomodoroState !== 'undefined' && pomodoroState?.linkedTask) ? pomodoroState.linkedTask :
    null;

  if (!linked) {
    wrap.innerHTML = '';
    return;
  }

  const item = window.appState?.weeks?.[linked.weekIdx]?.cells?.[linked.shortName]?.[linked.itemIdx];
  if (!item) {
    wrap.innerHTML = '';
    return;
  }

  const isDone = Boolean(item.done);
  const safeMod = typeof escapeAttr === 'function' ? escapeAttr(linked.shortName) : String(linked.shortName);
  wrap.innerHTML = `
    <button type="button"
            class="btn ${isDone ? 'btn-secondary' : 'btn-primary'}"
            style="${!isDone ? 'background:#16a34a; border-color:#15803d; color:#fff; font-weight:700;' : ''}"
            onclick="completeTaskAndStopTracking(${Number(linked.weekIdx)}, '${safeMod}', ${Number(linked.itemIdx)}, true)">
      ${isDone ? '✅ Aufgabe erledigt' : '✅ Aufgabe fertig & Timer stoppen'}
    </button>
  `;
}

function getTimeTrackingTaskFinishButtonHtml(weekIdx, shortName, itemIdx, isDone = false) {
  const safeMod = typeof escapeAttr === 'function' ? escapeAttr(shortName) : String(shortName);
  return `
    <button type="button"
            class="btn btn-sm ${isDone ? 'btn-outline' : 'btn-primary'}"
            style="${!isDone ? 'background:#16a34a; border-color:#15803d; color:#fff;' : ''}"
            onclick="event.stopPropagation(); completeTaskAndStopTracking(${Number(weekIdx)}, '${safeMod}', ${Number(itemIdx)}, ${!isDone});">
      ${isDone ? '✅ Erledigt' : '✅ Aufgabe fertig'}
    </button>
  `;
}

window.addEventListener('DOMContentLoaded', () => {
  detectAndApplyOrientationMode();
  applyMobileLayoutPreference(false);
  initTouchSwipeToSync();
  initDragAutoScroll();
  setTimeout(() => {
    updateStickyHeaderOffset();
    installAutoStopOnTaskDoneHook();
    deduplicateModuleDocs();
    renderTimeTrackingFinishButton();
  }, 150);
  window.addEventListener('resize', detectAndApplyOrientationMode);
  window.addEventListener('orientationchange', () => {
    setTimeout(detectAndApplyOrientationMode, 120);
  });
});