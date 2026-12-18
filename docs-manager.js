/* =========================================================
   UNTERPROGRAMM 5: DOKUMENTENSPEICHER, SELBSTHEILENDE VORSCHAU,
   EIGENE NAMENSVERGABE BEIM UPLOAD, PAPIERKORB,
   STARKE DEDUPLIZIERUNG & SORTIERUNG (docs-manager.js)
   ========================================================= */
var draggedDocId = null;
var draggedDocFolderGroup = null;
var pendingUploadQueue = [];
var activePreviewObjectUrl = null;
var openTaskFoldersSet = new Set();

var lastDocDragStartTime = 0;
var lastDocDragStartCoords = { x: 0, y: 0 };
var lastDraggedDocIdForClickFallback = null;
var docDropOccurred = false;

/* =========================================================
1. DOKUMENT-MENÜS (⋯) SCHLIESSEN & UMSCHALTEN
   ========================================================= */
function closeAllDocActionMenus() {
  document.querySelectorAll('.doc-dropdown-menu.open').forEach(el => el.classList.remove('open'));
  document.querySelectorAll('.doc-menu-btn.active, .chip-dots-btn.active').forEach(el => el.classList.remove('active'));
  document.querySelectorAll('.menu-open-parent, .menu-open-cell, .menu-open-row').forEach(el => {
    el.classList.remove('menu-open-parent', 'menu-open-cell', 'menu-open-row');
  });
}

function toggleDocActionMenu(event, menuId) {
  event.stopPropagation();
  event.preventDefault();
  const menu = document.getElementById(menuId);
  if (!menu) return;
  const wasOpen = menu.classList.contains('open');
  if (typeof closeAllTaskActionMenus === 'function') closeAllTaskActionMenus();
  closeAllDocActionMenus();
  if (!wasOpen) {
    menu.classList.add('open');
    event.currentTarget.classList.add('active');
    menu.closest('.task-doc-chip-group')?.classList.add('menu-open-parent');
    menu.closest('.task-item')?.classList.add('menu-open-parent');
    menu.closest('.doc-compact-item')?.classList.add('menu-open-parent');
    menu.closest('.doc-folder-card')?.classList.add('menu-open-parent');
    menu.closest('td')?.classList.add('menu-open-cell');
    menu.closest('tr')?.classList.add('menu-open-row');
  }
}

/* =========================================================
2. FEHLERTOLERANTE AUFGABEN- & WOCHEN-ZUORDNUNG
   ========================================================= */
function normalizeWeekLabelOneLine(lbl) {
  return String(lbl ? lbl : '').replace(/\n/g, ' ').trim();
}

function getEffectiveDocModule(doc) {
  if (!doc) return '';
  return String(doc.module || doc.moduleShort || '').trim();
}

function getEffectiveDocWeekLabel(doc) {
  if (!doc) return '';
  if (doc.weekLabel) return normalizeWeekLabelOneLine(doc.weekLabel);
  if (doc.weekIdx !== null && doc.weekIdx !== undefined && Number(doc.weekIdx) >= 0 && appState?.weeks?.[Number(doc.weekIdx)]) {
    return normalizeWeekLabelOneLine(appState.weeks[Number(doc.weekIdx)].weekLabel);
  }
  return '';
}

function getDocDedupeFingerprint(doc) {
  const mod = getEffectiveDocModule(doc).toLowerCase();
  const wk = getEffectiveDocWeekLabel(doc).toLowerCase();
  const tsk = (typeof normalizeTaskTextForMatch === 'function')
    ? normalizeTaskTextForMatch(doc.taskText || '', mod)
    : String(doc.taskText || '').trim().toLowerCase();
  const fileKey = String(doc.fileName || '').trim().toLowerCase();
  const titleKey = String(doc.title || '').trim().toLowerCase();
  const nameKey = fileKey || titleKey;
  const sizeKey = Number(doc.sizeBytes || doc.size || 0);

  return `${mod}|${wk}|${tsk}|${nameKey}|${sizeKey}`;
}

function isSameWeekLabelOrId(docWeekLabel, targetWeekObj) {
  if (!targetWeekObj) return false;
  const docWkNorm = normalizeWeekLabelOneLine(docWeekLabel);
  if (!docWkNorm) return false;
  const targetWkNorm = normalizeWeekLabelOneLine(targetWeekObj.weekLabel);
  if (docWkNorm === targetWkNorm) return true;
  return (typeof resolveWeekIdFromLabelOrId === 'function')
    ? resolveWeekIdFromLabelOrId(docWkNorm) === targetWeekObj.id
    : false;
}

function getNextSortOrderInScope(moduleName, weekLabelOneLine, taskText = '') {
  const wkId = (typeof resolveWeekIdFromLabelOrId === 'function')
    ? resolveWeekIdFromLabelOrId(weekLabelOneLine)
    : weekLabelOneLine;
  const normTask = (typeof normalizeTaskTextForMatch === 'function')
    ? normalizeTaskTextForMatch(taskText, moduleName)
    : String(taskText || '').trim().toLowerCase();
  let maxOrder = 0;
  for (const d of cachedDocsList) {
    if (getEffectiveDocModule(d) !== moduleName) continue;
    const dWkId = (typeof resolveWeekIdFromLabelOrId === 'function')
      ? resolveWeekIdFromLabelOrId(getEffectiveDocWeekLabel(d))
      : getEffectiveDocWeekLabel(d);
    if (dWkId !== wkId) continue;
    const dTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
      ? normalizeTaskTextForMatch(d.taskText || '', moduleName)
      : String(d.taskText || '').trim().toLowerCase();
    if (dTaskNorm !== normTask) continue;
    const ord = typeof d.sortOrder === 'number' ? d.sortOrder : 0;
    if (ord > maxOrder) maxOrder = ord;
  }
  return maxOrder > 0 ? maxOrder + 10 : 10;
}

function getDocsForTask(weekIdx, shortName, taskText) {
  const week = (appState && appState.weeks) ? appState.weeks[weekIdx] : null;
  if (!week) return [];
  const cleanTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
    ? normalizeTaskTextForMatch(taskText, shortName)
    : String(taskText || '').trim().toLowerCase();
  if (!cleanTaskNorm) return [];

  const expectedHash = (typeof computeTaskHash === 'function')
    ? computeTaskHash(shortName, week.id, taskText)
    : '';
  const taskTokens = (typeof extractTaskTokens === 'function')
    ? extractTaskTokens(cleanTaskNorm)
    : [];

  const seenFingerprints = new Set();
  const matched = cachedDocsList.filter(doc => {
    if (!doc) return false;
    if (getEffectiveDocModule(doc) !== shortName) return false;

    const effWeekLabel = getEffectiveDocWeekLabel(doc);
    let isMatch = false;

    if (doc.taskHash && expectedHash && doc.taskHash === expectedHash) {
      isMatch = true;
    } else {
      const docTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
        ? normalizeTaskTextForMatch(doc.taskText || '', shortName)
        : String(doc.taskText || '').trim().toLowerCase();
      const sameWeek = !effWeekLabel || isSameWeekLabelOrId(effWeekLabel, week);

      if (docTaskNorm && sameWeek) {
        if (docTaskNorm === cleanTaskNorm) isMatch = true;
        else if (docTaskNorm.length >= 20 && cleanTaskNorm.startsWith(docTaskNorm)) isMatch = true;
        else if (cleanTaskNorm.length >= 20 && docTaskNorm.startsWith(cleanTaskNorm)) isMatch = true;
      } else if (!doc.manualOverride && isSameWeekLabelOrId(effWeekLabel, week) && !docTaskNorm && taskTokens.length > 0) {
        const docTokens = (typeof extractTaskTokens === 'function')
          ? extractTaskTokens(`${doc.fileName || ''} ${doc.title || ''}`)
          : [];
        if (taskTokens.some(t => docTokens.includes(t))) isMatch = true;
      }
    }

    if (!isMatch) return false;

    const fp = getDocDedupeFingerprint(doc);
    if (seenFingerprints.has(fp)) return false;
    seenFingerprints.add(fp);
    return true;
  });

  return (typeof sortDocsByOrder === 'function') ? sortDocsByOrder(matched) : matched;
}

function getRemainingWeekDocs(weekIdx, shortName, shownDocIds) {
  const week = (appState && appState.weeks) ? appState.weeks[weekIdx] : null;
  if (!week) return [];
  const seenFp = new Set();
  const remaining = cachedDocsList.filter(doc => {
    if (!doc) return false;
    if (getEffectiveDocModule(doc) !== shortName) return false;
    if (!isSameWeekLabelOrId(getEffectiveDocWeekLabel(doc), week)) return false;
    if (shownDocIds && shownDocIds.has(doc.id)) return false;
    const fp = getDocDedupeFingerprint(doc);
    if (seenFp.has(fp)) return false;
    seenFp.add(fp);
    return true;
  });
  return (typeof sortDocsByOrder === 'function') ? sortDocsByOrder(remaining) : remaining;
}

function getGeneralModuleDocs(shortName) {
  const seenFp = new Set();
  const gen = cachedDocsList.filter(doc => {
    if (!doc) return false;
    if (getEffectiveDocModule(doc) !== shortName) return false;
    if (getEffectiveDocWeekLabel(doc)) return false;
    const fp = getDocDedupeFingerprint(doc);
    if (seenFp.has(fp)) return false;
    seenFp.add(fp);
    return true;
  });
  return (typeof sortDocsByOrder === 'function') ? sortDocsByOrder(gen) : gen;
}

/* =========================================================
3. ANGEHÄNGTE DATEIEN BEIM BEWEGEN EINER AUFGABE MITNEHMEN
   ========================================================= */
async function moveAttachedDocsWithTask(oldWeekIdx, oldMod, oldTaskText, newWeekIdx, newMod, newTaskText) {
  const oldWeek = (appState && appState.weeks) ? appState.weeks[oldWeekIdx] : null;
  const newWeek = (appState && appState.weeks) ? appState.weeks[newWeekIdx] : null;
  if (!oldWeek || !newWeek) return 0;

  const cleanOldTask = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(oldTaskText, oldMod)
    : oldTaskText;
  const cleanNewTask = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(newTaskText, newMod)
    : newTaskText;
  const newWeekOneLine = normalizeWeekLabelOneLine(newWeek.weekLabel);

  const attachedDocs = getDocsForTask(oldWeekIdx, oldMod, cleanOldTask);
  if (attachedDocs.length === 0) return 0;

  let movedDocsCount = 0;
  let orderCounter = getNextSortOrderInScope(newMod, newWeekOneLine, cleanNewTask);

  for (const doc of attachedDocs) {
    doc.module = newMod;
    doc.moduleShort = newMod;
    doc.weekLabel = newWeekOneLine;
    doc.weekIdx = newWeekIdx;
    doc.taskText = cleanNewTask;
    doc.taskHash = (typeof computeTaskHash === 'function')
      ? computeTaskHash(newMod, newWeek.id, cleanNewTask)
      : '';
    doc.sortOrder = orderCounter;
    orderCounter += 10;
    doc.manualOverride = true;
    doc.needsDriveUpdate = true;
    doc.updatedAt = Date.now();
    await putDocRecordInDB(doc);
    movedDocsCount++;
  }

  if (movedDocsCount > 0) {
    await refreshDocsCache();
    saveState();
    if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
  }
  return movedDocsCount;
}

/* =========================================================
4. REIHENFOLGE VON DOKUMENTEN ÄNDERN
   ========================================================= */
function getPeerDocsInSameScope(doc) {
  if (!doc) return [];
  const docMod = getEffectiveDocModule(doc);
  const docWkId = (typeof resolveWeekIdFromLabelOrId === 'function')
    ? resolveWeekIdFromLabelOrId(getEffectiveDocWeekLabel(doc))
    : getEffectiveDocWeekLabel(doc);
  const docTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
    ? normalizeTaskTextForMatch(doc.taskText || '', docMod)
    : String(doc.taskText || '').trim().toLowerCase();

  const peers = cachedDocsList.filter(d => {
    if (getEffectiveDocModule(d) !== docMod) return false;
    const dWkId = (typeof resolveWeekIdFromLabelOrId === 'function')
      ? resolveWeekIdFromLabelOrId(getEffectiveDocWeekLabel(d))
      : getEffectiveDocWeekLabel(d);
    if (dWkId !== docWkId) return false;
    const dTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
      ? normalizeTaskTextForMatch(d.taskText || '', docMod)
      : String(d.taskText || '').trim().toLowerCase();
    return dTaskNorm === docTaskNorm;
  });
  return (typeof sortDocsByOrder === 'function') ? sortDocsByOrder(peers) : peers;
}

async function moveDocOrder(docId, direction, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  closeAllDocActionMenus();
  const doc = cachedDocsList.find(d => d.id === docId);
  if (!doc) return;

  const peers = getPeerDocsInSameScope(doc);
  if (peers.length < 2) {
    showToast('ℹ️ Nur eine Datei in diesem Bereich vorhanden.');
    return;
  }

  peers.forEach((p, i) => {
    p.sortOrder = (i + 1) * 10;
  });

  const currentIdx = peers.findIndex(p => p.id === docId);
  const targetIdx = currentIdx + direction;
  if (targetIdx < 0 || targetIdx >= peers.length) return;

  const otherDoc = peers[targetIdx];
  const tempOrder = doc.sortOrder;
  doc.sortOrder = otherDoc.sortOrder;
  otherDoc.sortOrder = tempOrder;

  const now = Date.now();
  for (const p of peers) {
    p.updatedAt = now;
    p.needsDriveUpdate = true;
    await putDocRecordInDB(p);
  }
  await refreshDocsCache();
  saveState();
  if (typeof renderAll === 'function') renderAll();
  showToast('↕️ Dokumenten-Reihenfolge gespeichert!');
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}

function handleDocChipDragOver(event) {
  if (!draggedDocId) return;
  event.preventDefault();
  event.stopPropagation();
  event.currentTarget.classList.add('doc-chip-reorder-target');
}

function handleDocChipDragLeave(event) {
  event.currentTarget.classList.remove('doc-chip-reorder-target');
}

async function handleDocChipDropOnChip(event, targetDocId) {
  event.preventDefault();
  event.stopPropagation();
  docDropOccurred = true;
  event.currentTarget.classList.remove('doc-chip-reorder-target');

  const rawData = event.dataTransfer?.getData('text/plain') || '';
  const sourceDocId = draggedDocId ? draggedDocId : (rawData.startsWith('DOC:') ? rawData.replace('DOC:', '') : '');
  draggedDocId = null;

  if (!sourceDocId) return;
  if (sourceDocId === targetDocId) {
    previewModuleDoc(targetDocId);
    return;
  }

  const srcDoc = cachedDocsList.find(d => d.id === sourceDocId);
  const tgtDoc = cachedDocsList.find(d => d.id === targetDocId);
  if (!srcDoc || !tgtDoc) return;

  const tgtMod = getEffectiveDocModule(tgtDoc);
  const tgtWeek = getEffectiveDocWeekLabel(tgtDoc);
  const tgtTask = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(tgtDoc.taskText || '', tgtMod)
    : (tgtDoc.taskText || '');

  srcDoc.module = tgtMod;
  srcDoc.moduleShort = tgtMod;
  srcDoc.weekLabel = tgtWeek;
  srcDoc.taskText = tgtTask;
  srcDoc.taskHash = (tgtTask && typeof computeTaskHash === 'function')
    ? computeTaskHash(tgtMod, tgtWeek, tgtTask)
    : '';
  srcDoc.manualOverride = true;
  srcDoc.needsDriveUpdate = true;

  const peers = getPeerDocsInSameScope(tgtDoc).filter(p => p.id !== srcDoc.id);
  const targetIndex = peers.findIndex(p => p.id === tgtDoc.id);
  peers.splice(targetIndex >= 0 ? targetIndex : peers.length, 0, srcDoc);

  const now = Date.now();
  for (let i = 0; i < peers.length; i++) {
    peers[i].sortOrder = (i + 1) * 10;
    peers[i].updatedAt = now;
    peers[i].needsDriveUpdate = true;
    await putDocRecordInDB(peers[i]);
  }

  await refreshDocsCache();
  saveState();
  if (typeof renderAll === 'function') renderAll();
  showToast('↕️ Dokumenten-Anordnung aktualisiert!');
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}

/* =========================================================
5. KOMPAKTE DOKUMENT-CHIPS MIT DIREKTER KLICK-VORSCHAU & ⋯-MENÜ
   ========================================================= */
function buildSingleDocChipHtml(doc, contextKey = 'chip') {
  const catMeta = (typeof getCategoryMeta === 'function')
    ? getCategoryMeta(doc.category)
    : { icon: doc.category === 'Lösungen' ? '✅' : '📄', chipClass: doc.category === 'Lösungen' ? 'solution-chip' : '' };
  const menuId = `docChipMenu_${contextKey}_${String(doc.id || '').replace(/[^a-zA-Z0-9_]/g, '')}`;
  const displayTitle = doc.title ? doc.title : (doc.fileName ? doc.fileName : 'Dokument');

  return `
    <div class="task-doc-chip-group ${catMeta.chipClass}"
         draggable="true"
         ondragstart="handleDocDragStart(event, '${escapeAttr(doc.id)}')"
         ondragend="handleDocDragEnd(event)"
         ondragover="handleDocChipDragOver(event)"
         ondragleave="handleDocChipDragLeave(event)"
         ondrop="handleDocChipDropOnChip(event, '${escapeAttr(doc.id)}')">
      <button type="button"
              class="task-doc-chip"
              onclick="event.stopPropagation(); event.preventDefault(); previewModuleDoc('${escapeAttr(doc.id)}');"
              title="${escapeAttr(displayTitle)} (${escapeAttr(doc.category || 'Vorlesung')}) – Klicken für Vorschau">
        <span>${catMeta.icon}</span>
        <span class="task-doc-chip-title">${escapeHtml(displayTitle)}</span>
      </button>
      <div class="doc-menu-wrapper">
        <button type="button"
                class="chip-dots-btn"
                onclick="toggleDocActionMenu(event, '${escapeAttr(menuId)}')"
                title="Datei-Optionen (Vorschau, Reihenfolge, Name &amp; Kategorie, Download, Löschen)">⋯</button>
        <div class="doc-dropdown-menu" id="${escapeAttr(menuId)}" onclick="event.stopPropagation()">
          <button type="button" class="task-menu-item" onclick="closeAllDocActionMenus(); previewModuleDoc('${escapeAttr(doc.id)}')">
            <span>👁️</span> <span>Vorschau öffnen</span>
          </button>
          <button type="button" class="task-menu-item" onclick="closeAllDocActionMenus(); openEditDocModal('${escapeAttr(doc.id)}', event)">
            <span>✏️</span> <span>Name, Kategorie &amp; Zuordnung</span>
          </button>
          <button type="button" class="task-menu-item" onclick="moveDocOrder('${escapeAttr(doc.id)}', -1, event)">
            <span>⬅️</span> <span>Weiter nach vorne / oben</span>
          </button>
          <button type="button" class="task-menu-item" onclick="moveDocOrder('${escapeAttr(doc.id)}', 1, event)">
            <span>➡️</span> <span>Weiter nach hinten / unten</span>
          </button>
          <button type="button" class="task-menu-item" onclick="closeAllDocActionMenus(); downloadModuleDoc('${escapeAttr(doc.id)}')">
            <span>⬇️</span> <span>Herunterladen</span>
          </button>
          <button type="button" class="task-menu-item danger-item" onclick="closeAllDocActionMenus(); deleteModuleDoc('${escapeAttr(doc.id)}')">
            <span>🗑️</span> <span>Dokument löschen</span>
          </button>
        </div>
      </div>
    </div>
  `;
}

function toggleTaskDocFolder(folderKey, event) {
  if (event) event.stopPropagation();
  const box = document.getElementById(`taskFolder_${folderKey}`);
  if (!box) return;
  const isOpen = box.classList.toggle('open');
  if (isOpen) openTaskFoldersSet.add(folderKey);
  else openTaskFoldersSet.delete(folderKey);
}

function renderTaskDocChipsHtml(docsList, folderKey = 'fld') {
  if (!Array.isArray(docsList) || docsList.length === 0) return '';
  if (docsList.length === 1) {
    return `<div class="task-docs-row">${buildSingleDocChipHtml(docsList[0], folderKey)}</div>`;
  }
  const isOpen = openTaskFoldersSet.has(folderKey) ? 'open' : '';
  const docIdsJson = escapeAttr(JSON.stringify(docsList.map(d => d.id)));
  const chipsInside = docsList.map((d, i) => buildSingleDocChipHtml(d, `${folderKey}_${i}`)).join('');
  return `
    <div class="task-folder-box ${isOpen}"
         id="taskFolder_${escapeAttr(folderKey)}"
         draggable="true"
         ondragstart="handleDocFolderDragStart(event, '${docIdsJson}')"
         ondragend="handleDocDragEnd(event)">
      <button type="button" class="task-folder-toggle" onclick="toggleTaskDocFolder('${escapeAttr(folderKey)}', event)">
        <span>📂 ${docsList.length} Dateien in diesem Ordner</span>
        <span>▾</span>
      </button>
      <div class="task-folder-content">
        ${chipsInside}
      </div>
    </div>
  `;
}

function renderUnassignedWeekDocsHtml(remainingDocs) {
  if (!Array.isArray(remainingDocs) || remainingDocs.length === 0) return '';
  const chips = remainingDocs.map((d, idx) => buildSingleDocChipHtml(d, `wkrem_${idx}`)).join('');
  return `<div class="cell-docs-footer"><div class="task-docs-row">${chips}</div></div>`;
}

function renderGeneralModuleDocsCellHtml(shortName) {
  const genDocs = getGeneralModuleDocs(shortName);
  const chipsHtml = genDocs.length > 0
    ? `<div class="task-docs-row" style="margin-bottom:4px;">${genDocs.map((d, i) => buildSingleDocChipHtml(d, `gen_${shortName}_${i}`)).join('')}</div>`
    : `<span style="font-size:0.72rem; color:var(--text-muted);">Keine allgemeinen Dateien</span>`;

  return `
    <div>
      ${chipsHtml}
      <button type="button" class="add-task-btn" onclick="openUploadDocForGeneralModule('${escapeAttr(shortName)}', event)">+ Datei / Formelsammlung</button>
    </div>
  `;
}

/* =========================================================
6. DRAG & DROP INKL. KLICK-ERKENNUNG BEI MINI-MAUSBEWEGUNG
   ========================================================= */
function handleDocDragStart(event, docId) {
  event.stopPropagation();
  if (typeof draggedTaskInfo !== 'undefined') draggedTaskInfo = null;
  draggedDocFolderGroup = null;
  draggedDocId = docId;
  docDropOccurred = false;
  lastDraggedDocIdForClickFallback = docId;
  lastDocDragStartTime = Date.now();
  lastDocDragStartCoords = { x: event.clientX ? event.clientX : 0, y: event.clientY ? event.clientY : 0 };
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', `DOC:${docId}`);
}

function handleDocFolderDragStart(event, docIdsJson) {
  event.stopPropagation();
  if (typeof draggedTaskInfo !== 'undefined') draggedTaskInfo = null;
  draggedDocId = null;
  docDropOccurred = false;
  lastDraggedDocIdForClickFallback = null;
  try {
    draggedDocFolderGroup = JSON.parse(docIdsJson);
  } catch (e) {
    draggedDocFolderGroup = null;
  }
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', `DOCFOLDER:${docIdsJson}`);
}

function handleDocDragEnd(event) {
  const elapsed = Date.now() - lastDocDragStartTime;
  const cx = (event && event.clientX) ? event.clientX : 0;
  const cy = (event && event.clientY) ? event.clientY : 0;
  const dx = Math.abs(cx - lastDocDragStartCoords.x);
  const dy = Math.abs(cy - lastDocDragStartCoords.y);
  const fallbackDocId = lastDraggedDocIdForClickFallback;

  draggedDocId = null;
  draggedDocFolderGroup = null;
  lastDraggedDocIdForClickFallback = null;

  if (typeof stopDragAutoScroll === 'function') stopDragAutoScroll();
  document.querySelectorAll('.drag-over-cell, .drag-over-item, .doc-drop-target, .doc-chip-reorder-target').forEach(el => {
    el.classList.remove('drag-over-cell', 'drag-over-item', 'doc-drop-target', 'doc-chip-reorder-target');
  });

  if (!docDropOccurred && fallbackDocId && elapsed < 280 && dx < 12 && dy < 12) {
    previewModuleDoc(fallbackDocId);
  }
}

async function assignDocIdsToTarget(docIds, targetMod, targetWeekLabel, targetTaskText = '') {
  docDropOccurred = true;
  if (!Array.isArray(docIds) || docIds.length === 0) return 0;
  const cleanWeek = normalizeWeekLabelOneLine(targetWeekLabel);
  const cleanTask = targetTaskText
    ? ((typeof stripModuleBracketsFromText === 'function') ? stripModuleBracketsFromText(targetTaskText, targetMod) : targetTaskText)
    : '';
  let nextOrder = getNextSortOrderInScope(targetMod, cleanWeek, cleanTask);
  let count = 0;

  for (const id of docIds) {
    const doc = cachedDocsList.find(d => d.id === id);
    if (!doc) continue;
    doc.module = targetMod;
    doc.moduleShort = targetMod;
    doc.weekLabel = cleanWeek;
    doc.taskText = cleanTask;
    doc.taskHash = (cleanTask && typeof computeTaskHash === 'function')
      ? computeTaskHash(targetMod, cleanWeek, cleanTask)
      : '';
    doc.sortOrder = nextOrder;
    nextOrder += 10;
    doc.manualOverride = true;
    doc.needsDriveUpdate = true;
    doc.updatedAt = Date.now();
    await putDocRecordInDB(doc);
    count++;
  }

  if (count > 0) {
    await refreshDocsCache();
    saveState();
    if (typeof renderAll === 'function') renderAll();
    if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
  }
  return count;
}

async function assignDocToTaskByDragDrop(docIdOrIds, targetWeekIdx, targetMod, targetItemIdx) {
  docDropOccurred = true;
  const week = appState.weeks[targetWeekIdx];
  const taskItem = week?.cells?.[targetMod]?.[targetItemIdx];
  if (!week || !taskItem) return;
  const ids = Array.isArray(docIdOrIds) ? docIdOrIds : [docIdOrIds];
  const cleanTaskText = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(taskItem.text, targetMod)
    : taskItem.text;
  const movedCount = await assignDocIdsToTarget(ids, targetMod, week.weekLabel, cleanTaskText);
  if (movedCount) {
    showToast(`📎 ${movedCount > 1 ? movedCount + ' Dateien' : 'Dokument'} der Aufgabe „${cleanTaskText}“ zugeordnet!`);
  }
}

async function handleDirectExternalFilesDropInCell(filesList, targetMod, targetWeekLabel = '', targetTaskText = '') {
  docDropOccurred = true;
  const files = Array.from(filesList ? filesList : []);
  if (files.length === 0) return;
  startCancelableOperation(`Speichere ${files.length} gezogene Datei(en) in ${targetMod}...`);
  try {
    const newDocs = [];
    for (const file of files) {
      if (isCurrentActionCancelled()) break;
      const memBlob = await normalizeToMemoryBlob(file, file.name, file.type);
      const guess = analyzeFileForSmartSorting(file.name, targetMod, '', targetWeekLabel, targetTaskText, true);
      const finalWeek = normalizeWeekLabelOneLine(targetWeekLabel ? targetWeekLabel : guess.weekLabel);
      const finalTask = (typeof stripModuleBracketsFromText === 'function')
        ? stripModuleBracketsFromText(targetTaskText ? targetTaskText : (guess.taskText ? guess.taskText : ''), targetMod)
        : (targetTaskText || guess.taskText || '');
      const nextOrd = getNextSortOrderInScope(targetMod, finalWeek, finalTask);
      const originalBaseName = file.name.replace(/\.[^/.]+$/, '').trim() || 'Dokument';

      const docRecord = {
        id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        module: targetMod,
        moduleShort: targetMod,
        category: guess.category,
        weekLabel: finalWeek,
        taskText: finalTask,
        taskHash: (finalTask && typeof computeTaskHash === 'function')
          ? computeTaskHash(targetMod, finalWeek, finalTask)
          : '',
        title: originalBaseName,
        fileName: file.name,
        mimeType: inferMimeTypeFromFileName(file.name, file.type),
        sizeBytes: memBlob ? memBlob.size : (file.size ? file.size : 0),
        hasLocalFile: true,
        manualOverride: true,
        needsDriveUpdate: true,
        sortOrder: nextOrd,
        uploadedAt: Date.now(),
        updatedAt: Date.now()
      };
      await putDocRecordInDB(docRecord, memBlob);
      newDocs.push(docRecord);
    }
    await refreshDocsCache();
    saveState();
    if (typeof renderAll === 'function') renderAll();
    showToast(`✅ ${newDocs.length} Datei(en) direkt in ${targetMod} gespeichert!`);

    if (typeof scheduleAutoDriveSync === 'function') {
      scheduleAutoDriveSync(400);
    }
  } finally {
    hideLoading();
  }
}

async function handleGeneralCellDrop(event, targetMod) {
  event.preventDefault();
  docDropOccurred = true;
  event.currentTarget.classList.remove('drag-over-cell');

  if (event.dataTransfer?.files && event.dataTransfer.files.length > 0) {
    await handleDirectExternalFilesDropInCell(event.dataTransfer.files, targetMod, '', '');
    return;
  }

  const rawData = event.dataTransfer?.getData('text/plain') || '';
  if (draggedDocFolderGroup || rawData.startsWith('DOCFOLDER:')) {
    const ids = draggedDocFolderGroup ? draggedDocFolderGroup : JSON.parse(rawData.replace('DOCFOLDER:', '') || '[]');
    draggedDocFolderGroup = null;
    await assignDocIdsToTarget(ids, targetMod, '', '');
    showToast(`📂 Ordner (${ids.length} Dateien) in ${targetMod} (Allgemein) abgelegt!`);
    return;
  }
  if (draggedDocId || rawData.startsWith('DOC:')) {
    const docId = draggedDocId ? draggedDocId : rawData.replace('DOC:', '');
    draggedDocId = null;
    await assignDocIdsToTarget([docId], targetMod, '', '');
    showToast(`📌 Dokument in ${targetMod} (Allgemein) abgelegt!`);
  }
}

async function recalculateTaskDocTitles(moduleName, weekLabel, taskText) {
  if (!taskText) return;
  const wkNorm = normalizeWeekLabelOneLine(weekLabel);
  for (const doc of cachedDocsList) {
    if (getEffectiveDocModule(doc) === moduleName && normalizeWeekLabelOneLine(getEffectiveDocWeekLabel(doc)) === wkNorm && doc.taskText === taskText) {
      doc.taskHash = (typeof computeTaskHash === 'function') ? computeTaskHash(moduleName, wkNorm, taskText) : '';
      await putDocRecordInDB(doc);
    }
  }
}

async function sanitizeAndDeduplicateDocsSilent() {
  await refreshDocsCache();
  if (!window.appState) return;
  if (!Array.isArray(appState.moduleDocs)) appState.moduleDocs = [];

  const seenFingerprints = new Set();
  const keptDocs = [];

  for (const doc of [...cachedDocsList]) {
    if (!doc) continue;
    const effMod = getEffectiveDocModule(doc);
    if (effMod && !doc.module) doc.module = effMod;
    if (effMod && !doc.moduleShort) doc.moduleShort = effMod;
    const effWk = getEffectiveDocWeekLabel(doc);
    if (effWk && !doc.weekLabel) doc.weekLabel = effWk;

    const fp = getDocDedupeFingerprint(doc);
    if (seenFingerprints.has(fp)) {
      await deleteDocRecordFromDB(doc.id, false);
    } else {
      seenFingerprints.add(fp);
      keptDocs.push(doc);
    }
  }

  appState.moduleDocs = keptDocs;
  cachedDocsList = [...keptDocs];
}

/* =========================================================
7. TAB 3: MODUL-DOKUMENTENSPEICHER RENDERN
   ========================================================= */
function renderModuleDocsView() {
  const grid = document.getElementById('moduleDocsGrid');
  if (!grid || !appState) return;

  const modFilter = document.getElementById('docsModuleFilter')?.value || 'all';
  const catFilter = document.getElementById('docsCategoryFilter')?.value || 'all';

  const modulesToRender = modFilter === 'all'
    ? appState.modules
    : appState.modules.filter(m => m.shortName === modFilter);

  grid.innerHTML = modulesToRender.map(mod => {
    const seenFp = new Set();
    const rawModDocs = cachedDocsList.filter(d =>
      getEffectiveDocModule(d) === mod.shortName &&
      (catFilter === 'all' || d.category === catFilter)
    ).filter(d => {
      const fp = getDocDedupeFingerprint(d);
      if (seenFp.has(fp)) return false;
      seenFp.add(fp);
      return true;
    });
    const modDocs = (typeof sortDocsByOrder === 'function') ? sortDocsByOrder(rawModDocs) : rawModDocs;

    const groupsMap = new Map();
    for (const d of modDocs) {
      const wk = getEffectiveDocWeekLabel(d);
      const tsk = (typeof stripModuleBracketsFromText === 'function')
        ? stripModuleBracketsFromText(d.taskText || '', mod.shortName)
        : (d.taskText || '');
      const groupKey = !wk ? '__GENERAL__' : (tsk ? `${wk}:::${tsk}` : `${wk}:::__WEEK_ONLY__`);
      if (!groupsMap.has(groupKey)) {
        groupsMap.set(groupKey, {
          isGeneral: !wk,
          weekLabel: wk,
          taskText: tsk,
          docs: []
        });
      }
      groupsMap.get(groupKey).docs.push(d);
    }

    let foldersHtml = '';
    if (groupsMap.size === 0) {
      foldersHtml = `<p style="color:var(--text-muted); font-size:0.82rem; padding:8px 2px;">Noch keine Dokumente für diesen Filter hinterlegt. Ziehe Dateien einfach hierher oder klicke auf „+ Datei zu ${escapeHtml(mod.shortName)}“.</p>`;
    } else {
      const folderCards = [];
      for (const [, grp] of groupsMap.entries()) {
        const folderTitle = grp.isGeneral
          ? '📌 Allgemeine Modul-Unterlagen & Formelsammlungen'
          : (grp.taskText ? `${grp.taskText}` : `${grp.weekLabel} (Wochen-Unterlagen ohne Aufgabe)`);
        const folderSub = grp.isGeneral ? 'Ohne Wochenbezug (Reihenfolge frei änderbar)' : grp.weekLabel;
        const folderDocIdsJson = escapeAttr(JSON.stringify(grp.docs.map(x => x.id)));

        const filesHtml = grp.docs.map(doc => {
          const catMeta = (typeof getCategoryMeta === 'function')
            ? getCategoryMeta(doc.category)
            : { icon: doc.category === 'Lösungen' ? '✅' : '📄' };
          const badgeClass = doc.category === 'Lösungen'
            ? 'doc-cat-solution'
            : (doc.category === 'Formelsammlung' ? 'doc-cat-formula' : (doc.category === 'Zusatz' ? 'doc-cat-extra' : ''));
          const menuId = `storageDocMenu_${String(doc.id || '').replace(/[^a-zA-Z0-9_]/g, '')}`;

          return `
            <div class="doc-compact-item"
                 draggable="true"
                 ondragstart="handleDocDragStart(event, '${escapeAttr(doc.id)}')"
                 ondragend="handleDocDragEnd(event)"
                 ondragover="handleDocChipDragOver(event)"
                 ondragleave="handleDocChipDragLeave(event)"
                 ondrop="handleDocChipDropOnChip(event, '${escapeAttr(doc.id)}')">
              <div class="doc-item-info" onclick="event.stopPropagation(); previewModuleDoc('${escapeAttr(doc.id)}');" title="Klicken für Vorschau">
                <div class="doc-item-title">${catMeta.icon} ${escapeHtml(doc.title ? doc.title : doc.fileName)}</div>
                <div class="doc-item-meta">
                  <span class="doc-cat-badge ${badgeClass}">${escapeHtml(doc.category ? doc.category : 'Vorlesung')}</span>
                  ${doc.sizeBytes ? `<span>• ${formatFileSize(doc.sizeBytes)}</span>` : ''}
                  ${doc.driveFileId ? `<span>• ☁️ Drive</span>` : ''}
                </div>
              </div>
              <div class="doc-item-actions">
                <div class="doc-menu-wrapper">
                  <button type="button" class="doc-menu-btn" onclick="toggleDocActionMenu(event, '${escapeAttr(menuId)}')" title="Optionen">⋯</button>
                  <div class="doc-dropdown-menu" id="${escapeAttr(menuId)}" onclick="event.stopPropagation()">
                    <button type="button" class="task-menu-item" onclick="closeAllDocActionMenus(); previewModuleDoc('${escapeAttr(doc.id)}')">
                      <span>👁️</span> <span>Vorschau öffnen</span>
                    </button>
                    <button type="button" class="task-menu-item" onclick="closeAllDocActionMenus(); openEditDocModal('${escapeAttr(doc.id)}', event)">
                      <span>✏️</span> <span>Name, Kategorie &amp; Zuordnung</span>
                    </button>
                    <button type="button" class="task-menu-item" onclick="moveDocOrder('${escapeAttr(doc.id)}', -1, event)">
                      <span>↑</span> <span>Nach oben verschieben</span>
                    </button>
                    <button type="button" class="task-menu-item" onclick="moveDocOrder('${escapeAttr(doc.id)}', 1, event)">
                      <span>↓</span> <span>Nach unten verschieben</span>
                    </button>
                    <button type="button" class="task-menu-item" onclick="closeAllDocActionMenus(); downloadModuleDoc('${escapeAttr(doc.id)}')">
                      <span>⬇️</span> <span>Herunterladen</span>
                    </button>
                    <button type="button" class="task-menu-item danger-item" onclick="closeAllDocActionMenus(); deleteModuleDoc('${escapeAttr(doc.id)}')">
                      <span>🗑️</span> <span>Löschen</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          `;
        }).join('');

        folderCards.push(`
          <div class="doc-folder-card ${grp.isGeneral ? 'general-folder' : ''}"
               draggable="true"
               ondragstart="handleDocFolderDragStart(event, '${folderDocIdsJson}')"
               ondragend="handleDocDragEnd(event)">
            <div class="doc-folder-header">
              <div>
                <div class="doc-folder-title">${escapeHtml(folderTitle)}</div>
                <div class="doc-folder-meta">${escapeHtml(folderSub)}</div>
              </div>
              <span class="doc-folder-meta">${grp.docs.length} Datei(en)</span>
            </div>
            <div class="doc-folder-files">${filesHtml}</div>
          </div>
        `);
      }
      foldersHtml = `<div class="docs-compact-grid">${folderCards.join('')}</div>`;
    }

    return `
      <div class="module-doc-section"
           ondragover="handleCellDragOver(event)"
           ondragleave="handleCellDragLeave(event)"
           ondrop="handleGeneralCellDrop(event, '${escapeAttr(mod.shortName)}')">
        <div class="module-doc-col-header">
          <h3>📁 ${escapeHtml(mod.shortName)} – ${escapeHtml(mod.fullName)} (${modDocs.length})</h3>
          <div style="display:flex; gap:6px; flex-wrap:wrap;">
            <button type="button" class="btn btn-outline btn-sm" onclick="openUploadDocForGeneralModule('${escapeAttr(mod.shortName)}', event)">+ Datei zu ${escapeHtml(mod.shortName)}</button>
          </div>
        </div>
        ${foldersHtml}
      </div>
    `;
  }).join('');
}

/* =========================================================
8. UPLOAD-DIALOG MIT SELBSTHEILENDEM NAMENSFELD BEI KATEGORIE
   ========================================================= */
function ensureCustomTitleFieldInUploadModal() {
  if (document.getElementById('docCustomTitleInput')) return;
  const catSel = document.getElementById('docCategorySelect');
  if (!catSel || !catSel.parentElement) return;
  const groupDiv = document.createElement('div');
  groupDiv.className = 'form-group';
  groupDiv.innerHTML = `
    <label for="docCustomTitleInput">Neuer Dokumentenname (optional)</label>
    <input type="text" id="docCustomTitleInput" class="full-width" placeholder="Leer = Original-Dateiname behalten" oninput="onUploadCustomTitlePreselectionChanged(this.value)">
  `;
  catSel.parentElement.insertAdjacentElement('afterend', groupDiv);
}

function populateUploadDocModalDropdowns(preMod = '', preCat = 'Vorlesung', preWeek = '') {
  ensureCustomTitleFieldInUploadModal();
  const modSel = document.getElementById('docModuleSelect');
  const catSel = document.getElementById('docCategorySelect');
  const wkSel = document.getElementById('docWeekSelect');
  const customTitleInp = document.getElementById('docCustomTitleInput');

  if (customTitleInp) {
    customTitleInp.value = '';
  }
  if (modSel && appState?.modules) {
    modSel.innerHTML = appState.modules.map(m =>
      `<option value="${escapeAttr(m.shortName)}">${escapeHtml(m.shortName)} – ${escapeHtml(m.fullName)}</option>`
    ).join('');
    if (preMod) modSel.value = preMod;
  }
  if (catSel && preCat) {
    catSel.value = preCat;
  }
  if (wkSel && appState?.weeks) {
    wkSel.innerHTML = `<option value="">📌 Automatisch passend zur Aufgabe / Allgemein</option>` +
      appState.weeks.map(w => {
        const oneLine = normalizeWeekLabelOneLine(w.weekLabel);
        return `<option value="${escapeAttr(oneLine)}">${escapeHtml(oneLine)}</option>`;
      }).join('');
    wkSel.value = preWeek ? normalizeWeekLabelOneLine(preWeek) : '';
  }
}

function openUploadDocModal(preMod = '', preCat = 'Vorlesung', preWeek = '', preTaskText = '') {
  const docsModFilter = document.getElementById('docsModuleFilter')?.value;
  const docsCatFilter = document.getElementById('docsCategoryFilter')?.value;
  const effectiveMod = preMod || activeModuleFilter || (docsModFilter && docsModFilter !== 'all' ? docsModFilter : '') || (appState?.modules?.[0]?.shortName || 'ModSim');
  const effectiveCat = preCat || (docsCatFilter && docsCatFilter !== 'all' ? docsCatFilter : 'Vorlesung');

  populateUploadDocModalDropdowns(effectiveMod, effectiveCat, preWeek);
  window._preselectedUploadTaskText = preTaskText
    ? ((typeof stripModuleBracketsFromText === 'function') ? stripModuleBracketsFromText(preTaskText, effectiveMod) : preTaskText)
    : '';
  renderPendingUploadQueue();
  openModal('uploadDocModal');
}

function onUploadCustomTitlePreselectionChanged(rawVal) {
  const customTitle = String(rawVal ? rawVal : '').trim();
  if (pendingUploadQueue.length === 0) return;

  pendingUploadQueue.forEach((item, idx) => {
    const fallbackOriginal = item.fileName.replace(/\.[^/.]+$/, '').trim() || 'Dokument';
    if (customTitle) {
      item.title = pendingUploadQueue.length > 1 ? `${customTitle} (${idx + 1})` : customTitle;
    } else if (!item.customEditedInCard) {
      item.title = fallbackOriginal;
    }
    const cardInput = document.getElementById(`queueTitleInput_${idx}`);
    if (cardInput) {
      cardInput.value = item.title;
    }
  });
}

function onUploadPreselectionChanged() {
  if (pendingUploadQueue.length === 0) return;
  const defaultMod = document.getElementById('docModuleSelect')?.value || 'ModSim';
  const defaultCat = document.getElementById('docCategorySelect')?.value || 'Vorlesung';
  const defaultWk = document.getElementById('docWeekSelect')?.value || '';
  const preTask = window._preselectedUploadTaskText || '';

  for (const item of pendingUploadQueue) {
    const guess = analyzeFileForSmartSorting(item.fileName, defaultMod, defaultCat, defaultWk, preTask, true);
    item.module = guess.module;
    item.category = guess.category;
    item.weekLabel = guess.weekLabel;
    item.taskText = guess.taskText;
    item.reason = guess.reason;
  }
  renderPendingUploadQueue();
}

function openUploadDocForTask(weekIdx, shortName, itemIdx, event) {
  if (event) event.stopPropagation();
  const week = appState?.weeks?.[weekIdx];
  const item = week?.cells?.[shortName]?.[itemIdx];
  const wkOneLine = week ? normalizeWeekLabelOneLine(week.weekLabel) : '';
  const cleanTask = item
    ? ((typeof stripModuleBracketsFromText === 'function') ? stripModuleBracketsFromText(item.text, shortName) : item.text)
    : '';
  let guessedCat = 'Vorlesung';
  if (/übung|üb\b/i.test(cleanTask)) guessedCat = 'Übung';
  else if (/hörsaal|hsü/i.test(cleanTask)) guessedCat = 'Hörsaalübung';
  else if (/testat/i.test(cleanTask)) guessedCat = 'Testat / Praktikum';
  openUploadDocModal(shortName, guessedCat, wkOneLine, cleanTask);
}

function openUploadDocForGeneralModule(shortName, event) {
  if (event) event.stopPropagation();
  openUploadDocModal(shortName, 'Formelsammlung', '', '');
}

function handleUploadDropZoneDragOver(event) {
  event.preventDefault();
  event.stopPropagation();
  document.getElementById('docDropZone')?.classList.add('drag-active');
}

function handleUploadDropZoneDragLeave(event) {
  event.preventDefault();
  event.stopPropagation();
  document.getElementById('docDropZone')?.classList.remove('drag-active');
}

function handleUploadDropZoneDrop(event) {
  event.preventDefault();
  event.stopPropagation();
  document.getElementById('docDropZone')?.classList.remove('drag-active');
  if (event.dataTransfer?.files?.length) {
    handleDocFilesSelected(event.dataTransfer.files);
  }
}

async function handleDocFilesSelected(fileList) {
  const rawList = fileList ? fileList : document.getElementById('docFileInput')?.files;
  const files = Array.from(rawList ? rawList : []);
  if (files.length === 0) return;

  const defaultMod = document.getElementById('docModuleSelect')?.value || 'ModSim';
  const defaultCat = document.getElementById('docCategorySelect')?.value || 'Vorlesung';
  const defaultWk = document.getElementById('docWeekSelect')?.value || '';
  const topCustomTitle = (document.getElementById('docCustomTitleInput')?.value || '').trim();
  const preTask = window._preselectedUploadTaskText || '';

  for (const file of files) {
    const memoryBlob = await normalizeToMemoryBlob(file, file.name, file.type);
    const guess = analyzeFileForSmartSorting(file.name, defaultMod, defaultCat, defaultWk, preTask, true);
    const originalBaseName = file.name.replace(/\.[^/.]+$/, '').trim() || 'Dokument';
    const nextIdx = pendingUploadQueue.length + 1;
    let initialTitle = originalBaseName;
    if (topCustomTitle) {
      initialTitle = (files.length > 1 || pendingUploadQueue.length > 0)
        ? `${topCustomTitle} (${nextIdx})`
        : topCustomTitle;
    }

    pendingUploadQueue.push({
      tempId: `q_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      file: memoryBlob,
      fileName: file.name,
      mimeType: inferMimeTypeFromFileName(file.name, file.type),
      sizeBytes: memoryBlob ? memoryBlob.size : (file.size ? file.size : 0),
      module: guess.module,
      category: guess.category,
      weekLabel: guess.weekLabel,
      taskText: guess.taskText,
      title: initialTitle,
      customEditedInCard: false,
      reason: guess.reason
    });
  }

  const fileInput = document.getElementById('docFileInput');
  if (fileInput) fileInput.value = '';
  renderPendingUploadQueue();
}

function buildTasksOptionsForModAndWeek(modName, weekLabelOneLine, selectedTask = '') {
  const normWk = normalizeWeekLabelOneLine(weekLabelOneLine);
  const weekObj = (appState?.weeks || []).find(w => isSameWeekLabelOrId(normWk, w));
  const tasks = weekObj ? (weekObj.cells[modName] || []) : [];
  const cleanSel = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(selectedTask || '', modName)
    : (selectedTask || '');
  let html = `<option value="">– Ohne spezifische Aufgabe (Wochen-/Modul-Ordner) –</option>`;
  let matchedAny = false;
  for (const t of tasks) {
    const clean = (typeof stripModuleBracketsFromText === 'function')
      ? stripModuleBracketsFromText(t.text, modName)
      : t.text;
    const normClean = (typeof normalizeTaskTextForMatch === 'function')
      ? normalizeTaskTextForMatch(clean, modName)
      : clean.toLowerCase();
    const normSel = (typeof normalizeTaskTextForMatch === 'function')
      ? normalizeTaskTextForMatch(cleanSel, modName)
      : cleanSel.toLowerCase();
    const isSel = (normClean === normSel && cleanSel !== '');
    if (isSel) matchedAny = true;
    html += `<option value="${escapeAttr(clean)}" ${isSel ? 'selected' : ''}>🎯 ${escapeHtml(clean)}</option>`;
  }
  if (cleanSel && !matchedAny) {
    html += `<option value="${escapeAttr(cleanSel)}" selected>🎯 ${escapeHtml(cleanSel)}</option>`;
  }
  return html;
}

function updatePendingQueueItem(index, field, value) {
  const entry = pendingUploadQueue[index];
  if (!entry) return;

  if (field === 'title') {
    entry.title = value;
    entry.customEditedInCard = true;
    return;
  }

  entry[field] = value;

  if (field === 'module') {
    const reGuess = analyzeFileForSmartSorting(entry.fileName, entry.module, entry.category, '', '', true);
    entry.weekLabel = reGuess.weekLabel;
    entry.taskText = reGuess.taskText;
    entry.reason = reGuess.reason;
    renderPendingUploadQueue();
    return;
  }

  if (field === 'weekLabel') {
    const normWk = normalizeWeekLabelOneLine(entry.weekLabel);
    const wkObj = (appState?.weeks || []).find(w => isSameWeekLabelOrId(normWk, w));
    const tasks = wkObj ? (wkObj.cells[entry.module] || []) : [];
    const matchingCatTask = tasks.find(t => typeof doesTaskMatchCategory === 'function' && doesTaskMatchCategory(t.text, entry.category));
    if (matchingCatTask) {
      entry.taskText = (typeof stripModuleBracketsFromText === 'function')
        ? stripModuleBracketsFromText(matchingCatTask.text, entry.module)
        : matchingCatTask.text;
    } else if (tasks.length === 1) {
      entry.taskText = (typeof stripModuleBracketsFromText === 'function')
        ? stripModuleBracketsFromText(tasks[0].text, entry.module)
        : tasks[0].text;
    } else {
      entry.taskText = '';
    }
    renderPendingUploadQueue();
    return;
  }

  if (field === 'category' || field === 'taskText') {
    if (field === 'taskText' && entry.taskText && !entry.weekLabel && appState?.weeks) {
      const foundWk = appState.weeks.find(w =>
        (w.cells[entry.module] || []).some(t => {
          const n1 = (typeof normalizeTaskTextForMatch === 'function') ? normalizeTaskTextForMatch(t.text, entry.module) : t.text.toLowerCase();
          const n2 = (typeof normalizeTaskTextForMatch === 'function') ? normalizeTaskTextForMatch(entry.taskText, entry.module) : entry.taskText.toLowerCase();
          return n1 === n2;
        })
      );
      if (foundWk) {
        entry.weekLabel = normalizeWeekLabelOneLine(foundWk.weekLabel);
      }
    }
    renderPendingUploadQueue();
  }
}

function removePendingQueueItem(index) {
  pendingUploadQueue.splice(index, 1);
  renderPendingUploadQueue();
}

function clearPendingUploadQueue() {
  pendingUploadQueue = [];
  renderPendingUploadQueue();
}

function renderPendingUploadQueue() {
  const listEl = document.getElementById('docSmartPreviewList');
  const countEl = document.getElementById('pendingUploadCountLabel');
  const clearBtn = document.getElementById('clearPendingUploadsBtn');
  if (!listEl) return;

  if (countEl) {
    countEl.textContent = pendingUploadQueue.length === 0
      ? 'Noch keine Dateien in der Warteschlange'
      : `${pendingUploadQueue.length} Datei(en) bereit zum Speichern`;
  }
  if (clearBtn) {
    clearBtn.style.display = pendingUploadQueue.length > 0 ? 'inline-flex' : 'none';
  }

  if (pendingUploadQueue.length === 0) {
    listEl.innerHTML = '';
    return;
  }

  listEl.innerHTML = pendingUploadQueue.map((item, idx) => {
    const modOpts = (appState?.modules || []).map(m =>
      `<option value="${escapeAttr(m.shortName)}" ${m.shortName === item.module ? 'selected' : ''}>${escapeHtml(m.shortName)}</option>`
    ).join('');

    const catOpts = DOC_CATEGORIES.map(c =>
      `<option value="${escapeAttr(c.value)}" ${c.value === item.category ? 'selected' : ''}>${escapeHtml(c.label)}</option>`
    ).join('');

    const wkOpts = `<option value="" ${!item.weekLabel ? 'selected' : ''}>📌 Allgemein (ohne Wochenbezug)</option>` +
      (appState?.weeks || []).map(w => {
        const one = normalizeWeekLabelOneLine(w.weekLabel);
        return `<option value="${escapeAttr(one)}" ${isSameWeekLabelOrId(item.weekLabel, w) ? 'selected' : ''}>${escapeHtml(one)}</option>`;
      }).join('');

    const taskOpts = buildTasksOptionsForModAndWeek(item.module, item.weekLabel, item.taskText);

    return `
      <div class="smart-sort-card">
        <div class="smart-sort-card-header">
          <strong>📄 Originaldatei: ${escapeHtml(item.fileName)} (${formatFileSize(item.sizeBytes)})</strong>
          <div style="display:flex; gap:6px; align-items:center;">
            <span class="smart-sort-reason">✨ ${escapeHtml(item.reason)}</span>
            <button type="button" class="btn btn-danger-outline btn-sm" onclick="removePendingQueueItem(${idx})">✖</button>
          </div>
        </div>
        <div class="smart-sort-grid">
          <div class="form-group">
            <label>Neuer Name (Anzeigename)</label>
            <input type="text"
                   id="queueTitleInput_${idx}"
                   class="full-width"
                   value="${escapeAttr(item.title)}"
                   placeholder="Eigenen Namen eingeben..."
                   oninput="updatePendingQueueItem(${idx}, 'title', this.value)">
          </div>
          <div class="form-group">
            <label>Kategorie</label>
            <select class="select-box full-width" onchange="updatePendingQueueItem(${idx}, 'category', this.value)">${catOpts}</select>
          </div>
          <div class="form-group">
            <label>Modul</label>
            <select class="select-box full-width" onchange="updatePendingQueueItem(${idx}, 'module', this.value)">${modOpts}</select>
          </div>
          <div class="form-group">
            <label>Semesterwoche</label>
            <select class="select-box full-width" onchange="updatePendingQueueItem(${idx}, 'weekLabel', this.value)">${wkOpts}</select>
          </div>
          <div class="form-group">
            <label>Aufgabe (optional)</label>
            <select class="select-box full-width" onchange="updatePendingQueueItem(${idx}, 'taskText', this.value)">${taskOpts}</select>
          </div>
        </div>
      </div>
    `;
  }).join('');
}

async function handleSaveUploadedDocs() {
  if (pendingUploadQueue.length === 0) {
    showToast('⚠️ Bitte zuerst mindestens eine Datei auswählen oder hineinziehen.');
    return;
  }
  startCancelableOperation(`Speichere ${pendingUploadQueue.length} Dokument(e)...`);
  try {
    const savedDocs = [];
    const topCustomTitle = (document.getElementById('docCustomTitleInput')?.value || '').trim();

    for (let i = 0; i < pendingUploadQueue.length; i++) {
      if (isCurrentActionCancelled()) break;
      const item = pendingUploadQueue[i];
      const cleanWeek = normalizeWeekLabelOneLine(item.weekLabel);
      const cleanTask = (typeof stripModuleBracketsFromText === 'function')
        ? stripModuleBracketsFromText(item.taskText || '', item.module)
        : (item.taskText || '');
      const nextOrd = getNextSortOrderInScope(item.module, cleanWeek, cleanTask);
      const fallbackBaseName = item.fileName.replace(/\.[^/.]+$/, '').trim() || 'Dokument';

      let finalTitle = (item.title || '').trim();
      if (!finalTitle && topCustomTitle) {
        finalTitle = pendingUploadQueue.length > 1 ? `${topCustomTitle} (${i + 1})` : topCustomTitle;
      }
      if (!finalTitle) {
        finalTitle = fallbackBaseName;
      }

      const newDoc = {
        id: `doc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        module: item.module,
        moduleShort: item.module,
        category: item.category,
        weekLabel: cleanWeek,
        taskText: cleanTask,
        taskHash: (cleanTask && typeof computeTaskHash === 'function')
          ? computeTaskHash(item.module, cleanWeek, cleanTask)
          : '',
        title: finalTitle,
        fileName: item.fileName,
        mimeType: inferMimeTypeFromFileName(item.fileName, item.mimeType),
        sizeBytes: item.sizeBytes ? item.sizeBytes : 0,
        hasLocalFile: true,
        manualOverride: true,
        needsDriveUpdate: true,
        sortOrder: nextOrd,
        uploadedAt: Date.now(),
        updatedAt: Date.now()
      };
      await putDocRecordInDB(newDoc, item.file);
      savedDocs.push(newDoc);
    }

    pendingUploadQueue = [];
    window._preselectedUploadTaskText = '';
    const customTitleInp = document.getElementById('docCustomTitleInput');
    if (customTitleInp) customTitleInp.value = '';

    closeModal('uploadDocModal');
    await sanitizeAndDeduplicateDocsSilent();
    saveState();
    if (typeof renderAll === 'function') renderAll();

    if (typeof isGoogleConnected === 'function' && isGoogleConnected() && typeof syncDocumentsWithGoogleDrive === 'function') {
      await syncDocumentsWithGoogleDrive(false);
    } else {
      showToast(`✅ ${savedDocs.length} Dokument(e) mit deinem Namen gespeichert!`);
    }
  } finally {
    hideLoading();
  }
}

/* =========================================================
9. BEARBEITEN VON NAME, KATEGORIE, MODUL, WOCHE & AUFGABE (editDocModal)
   ========================================================= */
function ensureEditDocModalExists() {
  if (document.getElementById('editDocModal')) return;
  const modalHtml = `
    <div class="modal-backdrop" id="editDocModal">
      <div class="modal">
        <div class="modal-header">
          <h3>✏️ Dokument-Name, Kategorie &amp; Zuordnung bearbeiten</h3>
          <button type="button" class="modal-close" onclick="closeModal('editDocModal')">&times;</button>
        </div>
        <div class="modal-body">
          <input type="hidden" id="editDocIdInput" value="">
          <div class="form-group" style="margin-bottom:12px;">
            <label for="editDocTitleInput">Anzeigename des Dokuments</label>
            <input type="text" id="editDocTitleInput" class="full-width" placeholder="Eigenen Namen für das Dokument eingeben">
            <small class="field-note" id="editDocOriginalFileNote"></small>
          </div>
          <div class="form-grid">
            <div class="form-group">
              <label for="editDocModuleSelect">Modul / Fach</label>
              <select id="editDocModuleSelect" class="select-box full-width" onchange="onEditDocModuleOrWeekChange()"></select>
            </div>
            <div class="form-group">
              <label for="editDocCategorySelect">Kategorie</label>
              <select id="editDocCategorySelect" class="select-box full-width" onchange="onEditDocCategoryChange()"></select>
            </div>
          </div>
          <div class="form-grid" style="margin-top:12px;">
            <div class="form-group">
              <label for="editDocWeekSelect">Semesterwoche</label>
              <select id="editDocWeekSelect" class="select-box full-width" onchange="onEditDocModuleOrWeekChange()"></select>
            </div>
            <div class="form-group">
              <label for="editDocTaskSelect">Zugeordnete Aufgabe (optional)</label>
              <select id="editDocTaskSelect" class="select-box full-width" onchange="onEditDocTaskSelectChange()"></select>
            </div>
          </div>
        </div>
        <div class="modal-footer">
          <button type="button" class="btn btn-danger-outline" style="margin-right:auto;" onclick="deleteDocFromEditModal()">🗑️ Löschen</button>
          <button type="button" class="btn btn-outline" onclick="closeModal('editDocModal')">Abbrechen</button>
          <button type="button" class="btn btn-primary" onclick="saveEditedDoc()">💾 Änderungen speichern</button>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function openEditDocModal(docId, event) {
  if (event) {
    event.stopPropagation();
    event.preventDefault();
  }
  closeAllDocActionMenus();
  const doc = cachedDocsList.find(d => d.id === docId);
  if (!doc) {
    showToast('⚠️ Dokument wurde nicht gefunden.');
    return;
  }
  ensureEditDocModalExists();

  document.getElementById('editDocIdInput').value = doc.id;
  document.getElementById('editDocTitleInput').value = doc.title ? doc.title : (doc.fileName ? doc.fileName.replace(/\.[^/.]+$/, '') : '');
  const noteEl = document.getElementById('editDocOriginalFileNote');
  if (noteEl) {
    noteEl.textContent = `Originaldatei: ${doc.fileName ? doc.fileName : 'Unbekannt'}`;
  }

  const modSel = document.getElementById('editDocModuleSelect');
  modSel.innerHTML = (appState?.modules || []).map(m =>
    `<option value="${escapeAttr(m.shortName)}">${escapeHtml(m.shortName)} – ${escapeHtml(m.fullName)}</option>`
  ).join('');
  modSel.value = getEffectiveDocModule(doc) || appState.modules[0].shortName;

  const catSel = document.getElementById('editDocCategorySelect');
  catSel.innerHTML = DOC_CATEGORIES.map(c =>
    `<option value="${escapeAttr(c.value)}">${escapeHtml(c.label)}</option>`
  ).join('');
  catSel.value = DOC_CATEGORIES.some(c => c.value === doc.category) ? doc.category : 'Vorlesung';

  const wkSel = document.getElementById('editDocWeekSelect');
  const normDocWk = getEffectiveDocWeekLabel(doc);
  wkSel.innerHTML = `<option value="">📌 Allgemein (ohne Wochenbezug)</option>` +
    (appState?.weeks || []).map(w => {
      const one = normalizeWeekLabelOneLine(w.weekLabel);
      return `<option value="${escapeAttr(one)}">${escapeHtml(one)}</option>`;
    }).join('');
  wkSel.value = normDocWk;

  const taskSel = document.getElementById('editDocTaskSelect');
  const cleanTask = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(doc.taskText || '', modSel.value)
    : (doc.taskText || '');
  taskSel.innerHTML = buildTasksOptionsForModAndWeek(modSel.value, normDocWk, cleanTask);

  openModal('editDocModal');
}

function onEditDocModuleOrWeekChange() {
  const modVal = document.getElementById('editDocModuleSelect')?.value || 'ModSim';
  const wkVal = document.getElementById('editDocWeekSelect')?.value || '';
  const taskSel = document.getElementById('editDocTaskSelect');
  if (!taskSel) return;
  taskSel.innerHTML = buildTasksOptionsForModAndWeek(modVal, wkVal, '');
}

function onEditDocCategoryChange() {}
function onEditDocTaskSelectChange() {}

async function saveEditedDoc() {
  const docId = document.getElementById('editDocIdInput')?.value;
  const doc = cachedDocsList.find(d => d.id === docId);
  if (!doc) return;

  const newTitle = (document.getElementById('editDocTitleInput')?.value || '').trim();
  const newMod = document.getElementById('editDocModuleSelect')?.value || getEffectiveDocModule(doc);
  const newCat = document.getElementById('editDocCategorySelect')?.value || doc.category;
  const newWeek = normalizeWeekLabelOneLine(document.getElementById('editDocWeekSelect')?.value || '');
  const newTask = (typeof stripModuleBracketsFromText === 'function')
    ? stripModuleBracketsFromText(document.getElementById('editDocTaskSelect')?.value || '', newMod)
    : (document.getElementById('editDocTaskSelect')?.value || '');

  const oldMod = getEffectiveDocModule(doc);
  const oldWk = getEffectiveDocWeekLabel(doc);
  const oldTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
    ? normalizeTaskTextForMatch(doc.taskText || '', oldMod)
    : String(doc.taskText || '').trim().toLowerCase();
  const newTaskNorm = (typeof normalizeTaskTextForMatch === 'function')
    ? normalizeTaskTextForMatch(newTask, newMod)
    : newTask.trim().toLowerCase();

  const scopeChanged = oldMod !== newMod || oldWk !== newWeek || oldTaskNorm !== newTaskNorm;

  doc.module = newMod;
  doc.moduleShort = newMod;
  doc.category = newCat;
  doc.weekLabel = newWeek;
  doc.taskText = newTask;
  doc.taskHash = (newTask && typeof computeTaskHash === 'function')
    ? computeTaskHash(newMod, newWeek, newTask)
    : '';
  doc.title = newTitle ? newTitle : (doc.fileName ? doc.fileName.replace(/\.[^/.]+$/, '') : 'Dokument');
  if (scopeChanged) {
    doc.sortOrder = getNextSortOrderInScope(newMod, newWeek, newTask);
  }
  doc.manualOverride = true;
  doc.needsDriveUpdate = true;
  doc.updatedAt = Date.now();

  await putDocRecordInDB(doc);
  await sanitizeAndDeduplicateDocsSilent();
  saveState();
  closeModal('editDocModal');
  if (typeof renderAll === 'function') renderAll();
  showToast(`✅ Dokument gespeichert (${doc.title})!`);

  if (typeof scheduleAutoDriveSync === 'function') {
    scheduleAutoDriveSync(500);
  }
}

async function deleteDocFromEditModal() {
  const docId = document.getElementById('editDocIdInput')?.value;
  closeModal('editDocModal');
  if (docId) await deleteModuleDoc(docId);
}

/* =========================================================
10. SELBSTHEILENDE DOKUMENT-VORSCHAU
       (ERZEUGT DAS VORSCHAU-MODAL AUTOMATISCH, FALLS ES IM HTML FEHLT!)
   ========================================================= */
function ensurePreviewDocModalExists() {
  if (document.getElementById('docPreviewModal')) return;
  const modalHtml = `
    <div class="modal-backdrop" id="docPreviewModal">
      <div class="modal modal-large">
        <div class="modal-header">
          <h3 id="docPreviewTitle">📄 Dokument-Vorschau</h3>
          <button type="button" class="modal-close" onclick="closePreviewModal()">&times;</button>
        </div>
        <div class="modal-body doc-preview-modal-body" id="docPreviewBody"></div>
        <div class="modal-footer">
          <button type="button" class="btn btn-outline btn-sm" id="docPreviewEditBtn" style="margin-right:auto;">✏️ Bearbeiten</button>
          <a id="docPreviewNewTabBtn" class="btn btn-outline btn-sm" target="_blank" rel="noopener">🔍 Vollbild / Neuer Tab</a>
          <a id="docPreviewDownloadBtn" class="btn btn-primary btn-sm" download>⬇️ Download</a>
          <button type="button" class="btn btn-outline btn-sm" onclick="closePreviewModal()">Schließen</button>
        </div>
      </div>
    </div>
  `;
  document.body.insertAdjacentHTML('beforeend', modalHtml);
}

function closePreviewModal() {
  closeModal('docPreviewModal');
  const body = document.getElementById('docPreviewBody');
  if (body) body.innerHTML = '';
  if (activePreviewObjectUrl) {
    URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = null;
  }
}

async function previewModuleDoc(docId) {
  closeAllDocActionMenus();
  ensurePreviewDocModalExists();

  let doc = cachedDocsList.find(d => d.id === docId);
  if (!doc) {
    await refreshDocsCache();
    doc = cachedDocsList.find(d => d.id === docId);
  }
  if (!doc) {
    showToast('⚠️ Dokument konnte nicht gefunden werden.');
    return;
  }

  const titleEl = document.getElementById('docPreviewTitle');
  const bodyEl = document.getElementById('docPreviewBody');
  const dlBtn = document.getElementById('docPreviewDownloadBtn');
  const newTabBtn = document.getElementById('docPreviewNewTabBtn');
  let editBtn = document.getElementById('docPreviewEditBtn');
  const effMod = getEffectiveDocModule(doc);

  if (titleEl) {
    titleEl.textContent = `📄 ${doc.title ? doc.title : doc.fileName} (${effMod} – ${doc.category ? doc.category : 'Vorlesung'})`;
  }

  if (bodyEl) {
    bodyEl.style.display = 'flex';
    bodyEl.style.flexDirection = 'column';
    bodyEl.style.alignItems = 'stretch';
    bodyEl.style.justifyContent = 'flex-start';
    bodyEl.style.padding = '12px';
    bodyEl.innerHTML = `
      <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; min-height:55vh; gap:12px;">
        <div class="spinner-ring"></div>
        <span style="font-weight:600; color:var(--text-muted);">Lade Vorschau für „${escapeHtml(doc.title ? doc.title : doc.fileName)}“...</span>
      </div>
    `;
  }

  if (editBtn) {
    editBtn.textContent = '✏️ Bearbeiten';
    editBtn.onclick = (ev) => {
      closePreviewModal();
      openEditDocModal(doc.id, ev);
    };
  }

  openModal('docPreviewModal');

  if (activePreviewObjectUrl) {
    URL.revokeObjectURL(activePreviewObjectUrl);
    activePreviewObjectUrl = null;
  }

  let blob = await getDocBlobFromDB(doc.id);

  if ((!blob || blob.size === 0) && doc.driveFileId && typeof ensureDriveDocContentLoaded === 'function') {
    try {
      blob = await ensureDriveDocContentLoaded(doc);
    } catch (e) {
      console.warn('Drive-Download für Vorschau Hinweis:', e);
    }
  }

  if (!blob || blob.size === 0) {
    if (doc.driveFileId) {
      const driveEmbedUrl = `https://drive.google.com/file/d/${encodeURIComponent(doc.driveFileId)}/preview`;
      const driveViewUrl = doc.webViewLink ? doc.webViewLink : `https://drive.google.com/file/d/${encodeURIComponent(doc.driveFileId)}/view`;
      if (newTabBtn) {
        newTabBtn.href = driveViewUrl;
        newTabBtn.style.display = 'inline-flex';
      }
      if (dlBtn) {
        dlBtn.href = driveViewUrl;
        dlBtn.removeAttribute('download');
        dlBtn.target = '_blank';
      }
      bodyEl.innerHTML = `
        <div class="doc-preview-mobile-bar" style="width:100%; margin-bottom:8px;">
          <span>☁️ <strong>Google Drive Vorschau:</strong></span>
          <a href="${escapeAttr(driveViewUrl)}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">🔍 In neuem Tab öffnen</a>
        </div>
        <iframe src="${escapeAttr(driveEmbedUrl)}" style="width:100%; height:68vh; border:1px solid var(--primary-border); border-radius:8px; background:#fff;" allow="autoplay"></iframe>
      `;
      return;
    }

    if (doc.webViewLink) {
      bodyEl.innerHTML = `
        <div style="text-align:center; padding:40px 20px;">
          <p style="margin-bottom:14px;">Diese Datei ist über Google Drive verknüpft:</p>
          <a href="${escapeAttr(doc.webViewLink)}" target="_blank" rel="noopener" class="btn btn-primary">☁️ Direkt in Google Drive öffnen</a>
        </div>
      `;
      return;
    }

    bodyEl.innerHTML = `
      <div style="text-align:center; padding:40px 20px; color:var(--text-muted);">
        <p style="font-size:2.2rem; margin-bottom:10px;">⚠️</p>
        <p><strong>Der Datei-Inhalt ist auf diesem Gerät noch nicht lokal gespeichert.</strong></p>
        <p style="font-size:0.82rem; margin-top:6px;">Klicke oben auf <strong>„☁️ Drive Sync“</strong> (oder lade die Datei erneut hoch), um die Vorschau zu laden.</p>
      </div>
    `;
    return;
  }

  const effectiveMime = inferMimeTypeFromFileName(doc.fileName ? doc.fileName : doc.title, doc.mimeType ? doc.mimeType : blob.type);
  const typedBlob = (blob.type === effectiveMime) ? blob : new Blob([blob], { type: effectiveMime });
  activePreviewObjectUrl = URL.createObjectURL(typedBlob);

  if (dlBtn) {
    dlBtn.href = activePreviewObjectUrl;
    dlBtn.target = '_self';
    dlBtn.download = doc.fileName ? doc.fileName : `${doc.title ? doc.title : 'Dokument'}.pdf`;
  }
  if (newTabBtn) {
    newTabBtn.href = activePreviewObjectUrl;
    newTabBtn.style.display = 'inline-flex';
  }

  const topActionBar = `
    <div class="doc-preview-mobile-bar" style="width:100%; margin-bottom:8px;">
      <span>📄 <strong>${escapeHtml(doc.title ? doc.title : doc.fileName)}</strong> (${formatFileSize(typedBlob.size)})</span>
      <a href="${activePreviewObjectUrl}" target="_blank" rel="noopener" class="btn btn-primary btn-sm">🔍 Vollbild / Neuer Tab</a>
    </div>
  `;

  if (effectiveMime.startsWith('image/')) {
    bodyEl.innerHTML = `
      ${topActionBar}
      <div style="width:100%; flex:1; display:flex; justify-content:center; align-items:center; background:var(--card-bg); border-radius:8px; padding:8px; border:1px solid var(--primary-border);">
        <img src="${activePreviewObjectUrl}" alt="${escapeAttr(doc.title)}" style="max-width:100%; max-height:66vh; border-radius:6px; object-fit:contain;">
      </div>
    `;
  } else if (effectiveMime === 'application/pdf') {
    bodyEl.innerHTML = `
      ${topActionBar}
      <iframe src="${activePreviewObjectUrl}" style="width:100%; height:68vh; min-height:480px; border:1px solid var(--primary-border); border-radius:8px; background:#FFFFFF;" title="${escapeAttr(doc.title)}"></iframe>
    `;
  } else {
    bodyEl.innerHTML = `
      ${topActionBar}
      <div style="text-align:center; padding:40px 20px; background:var(--card-bg); border-radius:8px; border:1px solid var(--primary-border);">
        <p style="font-size:3rem; margin-bottom:10px;">📦</p>
        <h4>${escapeHtml(doc.title ? doc.title : doc.fileName)}</h4>
        <p style="color:var(--text-muted); margin-top:6px;">Dateityp: ${escapeHtml(effectiveMime)} (${formatFileSize(typedBlob.size)})</p>
        <p style="margin-top:12px;">Klicke unten auf <strong>„⬇️ Download“</strong>, um diese Datei zu öffnen.</p>
      </div>
    `;
  }
}

async function downloadModuleDoc(docId) {
  const doc = cachedDocsList.find(d => d.id === docId);
  if (!doc) return;
  let blob = await getDocBlobFromDB(doc.id);
  if (!blob && doc.driveFileId && typeof ensureDriveDocContentLoaded === 'function') {
    startCancelableOperation('Lade Datei aus Google Drive herunter...');
    try {
      blob = await ensureDriveDocContentLoaded(doc);
    } finally {
      hideLoading();
    }
  }
  if (!blob) {
    if (doc.webViewLink) window.open(doc.webViewLink, '_blank');
    else if (doc.driveFileId) window.open(`https://drive.google.com/file/d/${encodeURIComponent(doc.driveFileId)}/view`, '_blank');
    else showToast('⚠️ Datei konnte nicht geladen werden.');
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = doc.fileName ? doc.fileName : `${doc.title ? doc.title : 'Dokument'}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function deleteModuleDoc(docId) {
  const doc = cachedDocsList.find(d => d.id === docId);
  if (!doc) return;

  if (typeof ensureTrashArrays === 'function') ensureTrashArrays();
  if (!window.appState) return;
  if (!Array.isArray(appState.deletedDocsHistory)) appState.deletedDocsHistory = [];

  const trashCopy = { ...doc, deletedAt: new Date().toISOString() };
  if (!appState.deletedDocsHistory.some(d => d && d.id === trashCopy.id)) {
    appState.deletedDocsHistory.unshift(trashCopy);
  }

  await deleteDocRecordFromDB(docId, false);
  await refreshDocsCache();
  saveState();
  if (typeof renderAll === 'function') renderAll();
  if (typeof renderTrashModalContent === 'function') renderTrashModalContent();
  showToast('🗑️ Dokument in den Gelöscht-Speicher verschoben.');
  if (typeof scheduleAutoDriveSync === 'function') scheduleAutoDriveSync();
}
// Fix v2