const state = {
  books: [],
  sortBy: localStorage.getItem('softpage_sort') || 'lastRead',
  currentBook: null,
  currentChapterIndex: 0,
  currentChapterData: null,
  currentVisiblePage: 1,
  ttsActive: false,
  pdfDoc: null,
  pdfPeekPage: 1,
  settings: loadSettings(),
};

function loadSettings() {
  try {
    return {
      theme: 'dark',
      font: 'serif',
      fontSize: 18,
      lineHeight: 1.7,
      align: 'left',
      ...JSON.parse(localStorage.getItem('softpage_settings') || '{}'),
    };
  } catch {
    return { theme: 'dark', font: 'serif', fontSize: 18, lineHeight: 1.7, align: 'left' };
  }
}

function saveSettings() {
  localStorage.setItem('softpage_settings', JSON.stringify(state.settings));
}

function applySettings() {
  const s = state.settings;
  document.documentElement.classList.remove('theme-light', 'theme-sepia', 'theme-gray', 'theme-dark');
  document.documentElement.classList.add(`theme-${s.theme}`);
  document.body.classList.remove('theme-light', 'theme-sepia', 'theme-gray', 'theme-dark');
  document.body.classList.add(`theme-${s.theme}`);

  const fontMap = {
    serif: "'Georgia', 'Times New Roman', serif",
    sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'Segoe UI', sans-serif",
    mono: "'SF Mono', 'Menlo', 'Consolas', monospace",
  };
  document.documentElement.style.setProperty('--font-reading', fontMap[s.font] || fontMap.serif);
  document.documentElement.style.setProperty('--font-size', `${s.fontSize}px`);
  document.documentElement.style.setProperty('--line-height', String(s.lineHeight));
  document.documentElement.style.setProperty('--text-align', s.align);

  document.querySelectorAll('.theme-pill').forEach((b) => b.classList.toggle('active', b.dataset.theme === s.theme));
  document.querySelectorAll('.font-pill').forEach((b) => b.classList.toggle('active', b.dataset.font === s.font));
  document.querySelectorAll('.align-pill').forEach((b) => b.classList.toggle('active', b.dataset.align === s.align));
  document.getElementById('rng-fontsize').value = s.fontSize;
  document.getElementById('val-fontsize').textContent = `${s.fontSize}px`;
  document.getElementById('rng-lineheight').value = s.lineHeight;
  document.getElementById('val-lineheight').textContent = String(s.lineHeight);

  const sunSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/></svg>';
  const moonSvg = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
  const nightIcon = s.theme === 'dark' ? sunSvg : moonSvg;
  const libNight = document.getElementById('btn-lib-night');
  const readerNight = document.getElementById('btn-reader-night');
  if (libNight) libNight.innerHTML = nightIcon;
  if (readerNight) readerNight.innerHTML = nightIcon;
}

function toggleNightMode() {
  state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
  applySettings();
  saveSettings();
}

function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.add('hidden'), 2400);
}

function getProgressKey(bookId) {
  return `softpage_progress_${bookId}`;
}

function getSavedProgress(bookId) {
  try {
    return JSON.parse(localStorage.getItem(getProgressKey(bookId)) || 'null');
  } catch {
    return null;
  }
}

function saveProgress(bookId, chapterIndex, scrollRatio, pageNumber) {
  localStorage.setItem(
    getProgressKey(bookId),
    JSON.stringify({ chapterIndex, scrollRatio, pageNumber, updatedAt: Date.now() })
  );
}

function getBookmarks(bookId) {
  try {
    return JSON.parse(localStorage.getItem(`softpage_bookmarks_${bookId}`) || '[]');
  } catch {
    return [];
  }
}

function saveBookmarks(bookId, list) {
  localStorage.setItem(`softpage_bookmarks_${bookId}`, JSON.stringify(list));
}

// --- Offline IndexedDB Storage ---
const offlineDb = {
  _db: null,
  open() {
    if (this._db) return Promise.resolve(this._db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open('softpage_offline', 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chapters')) db.createObjectStore('chapters', { keyPath: 'key' });
      };
      req.onsuccess = () => { this._db = req.result; resolve(this._db); };
      req.onerror = () => reject(req.error);
    });
  },
  async put(store, val) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(val);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
  async get(store, key) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  },
  async getAll(store) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readonly');
      const req = tx.objectStore(store).getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  },
  async removeBook(bookId, numChapters) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(['books', 'chapters'], 'readwrite');
      tx.objectStore('books').delete(bookId);
      const chStore = tx.objectStore('chapters');
      for (let i = 0; i < (numChapters || 200); i++) {
        chStore.delete(`${bookId}:${i}`);
      }
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};

async function fetchBooks() {
  let offlineMap = new Map();
  try {
    const saved = await offlineDb.getAll('books');
    for (const b of saved) offlineMap.set(b.id, b);
  } catch {}

  try {
    const res = await fetch('/api/books');
    const data = await res.json();
    state.books = (data.books || []).map((b) => ({
      ...b,
      isOffline: Boolean(b.isOffline || offlineMap.has(b.id)),
      offlineCover: offlineMap.get(b.id)?.coverDataUrl || null,
    }));
  } catch {
    // Offline fallback
    state.books = [...offlineMap.values()].map((b) => ({
      id: b.id,
      title: b.meta.title,
      type: b.meta.type,
      numPages: b.meta.numPages,
      numChapters: b.meta.numChapters,
      hasCover: Boolean(b.coverDataUrl),
      offlineCover: b.coverDataUrl || null,
      isOffline: true,
    }));
    if (state.books.length) showToast('Modo sin conexión');
  }
  renderLibrary();
}

async function downloadBookOffline(bookId, btnEl) {
  try {
    btnEl.disabled = true;
    btnEl.textContent = 'Preparando…';
    const metaRes = await fetch(`/api/books/${bookId}/meta`);
    if (!metaRes.ok) throw new Error('Error al descargar');
    const meta = await metaRes.json();

    let coverDataUrl = null;
    if (meta.cover) {
      try {
        const covRes = await fetch(`/api/books/${bookId}/cover`);
        if (covRes.ok) {
          const blob = await covRes.blob();
          coverDataUrl = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onloadend = () => resolve(reader.result);
            reader.readAsDataURL(blob);
          });
        }
      } catch {}
    }

    for (let i = 0; i < meta.chapters.length; i++) {
      btnEl.textContent = `Guardando ${i + 1}/${meta.chapters.length}…`;
      const chRes = await fetch(`/api/books/${bookId}/chapter/${i}`);
      if (chRes.ok) {
        const chData = await chRes.json();
        await offlineDb.put('chapters', { key: `${bookId}:${i}`, data: chData });
      }
    }

    await offlineDb.put('books', { id: bookId, meta, coverDataUrl, savedAt: Date.now() });
    showToast('Libro guardado para leer sin conexión');
    await fetchBooks();
  } catch (err) {
    showToast(err.message || 'No se pudo guardar sin conexión');
    btnEl.disabled = false;
    btnEl.textContent = '📥 Guardar sin conexión';
  }
}

function renderLibrary() {
  const grid = document.getElementById('books-grid');
  grid.innerHTML = '';

  const countEl = document.getElementById('lib-count');
  if (countEl) {
    countEl.textContent = `${state.books.length} ${state.books.length === 1 ? 'documento' : 'documentos'}`;
  }

  if (!state.books.length) {
    grid.innerHTML = '<p style="color:var(--text-muted)">No hay documentos todavía. Pulsa "+ Subir" para elegir un PDF de este dispositivo.</p>';
    return;
  }

  const sorted = [...state.books].sort((a, b) => {
    if (state.sortBy === 'addedAt') {
      return (b.addedAt || 0) - (a.addedAt || 0);
    }
    const pa = getSavedProgress(a.id)?.updatedAt || a.addedAt || 0;
    const pb = getSavedProgress(b.id)?.updatedAt || b.addedAt || 0;
    return pb - pa;
  });

  for (const book of sorted) {
    const card = document.createElement('div');
    card.className = 'book-card';

    const prog = getSavedProgress(book.id);
    let pct = 0;
    if (prog && book.numChapters) {
      pct = Math.min(100, Math.round(((prog.chapterIndex + (prog.scrollRatio || 0)) / book.numChapters) * 100));
    }

    const coverSrc = book.offlineCover || (book.hasCover ? `/api/books/${book.id}/cover` : null);
    const coverHtml = coverSrc
      ? `<img src="${coverSrc}" alt="${book.title}" loading="lazy" />`
      : `<div class="book-cover-fallback">${book.title}</div>`;

    const metaText = book.numPages
      ? `${book.numPages} págs · ${book.numChapters} caps`
      : 'Listo para procesar';

    card.innerHTML = `
      <div class="book-cover">
        ${coverHtml}
        <span class="book-badge">${book.type.toUpperCase()}</span>
      </div>
      <div class="book-info">
        <div class="book-title">${book.title}</div>
        <div class="book-meta">${metaText}</div>
        <div class="book-progress-track">
          <div class="book-progress-fill" style="width:${pct}%"></div>
        </div>
        <div class="card-actions">
          <button class="offline-btn${book.isOffline ? ' saved' : ''}" type="button">
            ${book.isOffline ? '✓ Sin conexión' : '📥 Offline'}
          </button>
          <button class="delete-btn" type="button" title="Eliminar documento" aria-label="Eliminar documento"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg></button>
        </div>
      </div>
    `;
    const offBtn = card.querySelector('.offline-btn');
    offBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (book.isOffline) {
        showToast('El documento ya está guardado en este dispositivo');
      } else {
        downloadBookOffline(book.id, offBtn);
      }
    });
    const delBtn = card.querySelector('.delete-btn');
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (!confirm(`¿Borrar "${book.title}"?`)) return;
      try {
        const res = await fetch(`/api/books/${book.id}`, { method: 'DELETE' });
        if (!res.ok) throw new Error('No se pudo borrar');
        await offlineDb.removeBook(book.id, book.numChapters).catch(() => {});
        localStorage.removeItem(getProgressKey(book.id));
        localStorage.removeItem(`softpage_bookmarks_${book.id}`);
        showToast('Documento eliminado');
        fetchBooks();
      } catch (err) {
        showToast(err.message);
      }
    });
    card.addEventListener('click', () => openBook(book.id));
    grid.appendChild(card);
  }
}

async function openBook(bookId) {
  showToast('Abriendo libro…');
  let meta = null;
  let offlineCover = null;
  const offlineBook = await offlineDb.get('books', bookId).catch(() => null);
  try {
    const res = await fetch(`/api/books/${bookId}/meta`);
    if (res.ok) meta = await res.json();
  } catch {}

  if (!meta && offlineBook) {
    meta = { id: bookId, ...offlineBook.meta };
    offlineCover = offlineBook.coverDataUrl;
  } else if (meta && offlineBook) {
    offlineCover = offlineBook.coverDataUrl;
  }

  if (!meta) {
    showToast('Error al abrir el libro (sin conexión)');
    return;
  }
  meta.offlineCover = offlineCover;
  state.currentBook = meta;
  state.pdfDoc = null;

  document.getElementById('library-view').classList.remove('active');
  document.getElementById('reader-view').classList.add('active');
  document.body.classList.add('bars-hidden');

  document.getElementById('topbar-book-title').textContent = meta.title;
  document.getElementById('btn-pdf-peek').classList.toggle('hidden', meta.type !== 'pdf');

  const slider = document.getElementById('chapter-slider');
  slider.min = 0;
  slider.max = Math.max(0, meta.chapters.length - 1);

  renderToc();

  const saved = getSavedProgress(bookId);
  const startChapter = saved && saved.chapterIndex < meta.chapters.length ? saved.chapterIndex : 0;
  await loadChapter(startChapter, saved ? saved.scrollRatio : 0);
}

async function loadChapter(chapterIndex, restoreScrollRatio = 0, targetPage = null) {
  stopTts();
  const book = state.currentBook;
  if (!book) return;
  const idx = Math.max(0, Math.min(book.chapters.length - 1, chapterIndex));
  state.currentChapterIndex = idx;

  let data = null;
  const cachedCh = await offlineDb.get('chapters', `${book.id}:${idx}`).catch(() => null);
  if (cachedCh?.data) {
    data = cachedCh.data;
  } else {
    const res = await fetch(`/api/books/${book.id}/chapter/${idx}`);
    if (!res.ok) {
      showToast('No se pudo cargar el capítulo');
      return;
    }
    data = await res.json();
  }
  state.currentChapterData = data;

  document.getElementById('topbar-chapter-title').textContent = data.title;
  document.getElementById('chapter-slider').value = idx;

  const contentEl = document.getElementById('reader-content');
  let html = '';
  if (idx === 0 && (book.offlineCover || book.cover)) {
    const src = book.offlineCover || `/api/books/${book.id}/cover`;
    html += `<img class="cover-inline" src="${src}" alt="Portada" />`;
  }

  for (const p of data.pages) {
    html += `<div class="page-anchor" data-page="${p.pageNumber}"><span>Página ${p.pageNumber}</span></div>`;
    html += p.html || '';
  }
  contentEl.innerHTML = html;

  const footerNav = document.getElementById('chapter-footer-nav');
  if (idx + 1 < book.chapters.length) {
    const nextCh = book.chapters[idx + 1];
    footerNav.innerHTML = `
      <button class="next-chapter-card" id="btn-footer-next">
        <span>Siguiente: ${nextCh.title}</span>
        <span>→</span>
      </button>
    `;
    document.getElementById('btn-footer-next').addEventListener('click', () => loadChapter(idx + 1, 0));
  } else {
    footerNav.innerHTML = '<p style="text-align:center;color:var(--text-muted)">Fin del documento</p>';
  }

  const scroller = document.getElementById('reader-scroll');
  requestAnimationFrame(() => {
    if (targetPage) {
      const anchor = contentEl.querySelector(`.page-anchor[data-page="${targetPage}"]`);
      if (anchor) {
        anchor.scrollIntoView({ behavior: 'auto', block: 'start' });
      }
    } else if (restoreScrollRatio > 0) {
      scroller.scrollTop = restoreScrollRatio * (scroller.scrollHeight - scroller.clientHeight);
    } else {
      scroller.scrollTop = 0;
    }
    updateScrollIndicators();
  });

  renderToc();
}

function updateScrollIndicators() {
  const book = state.currentBook;
  if (!book) return;
  const scroller = document.getElementById('reader-scroll');
  const maxScroll = Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  const ratio = Math.max(0, Math.min(1, scroller.scrollTop / maxScroll));

  // Find current visible page anchor
  const anchors = scroller.querySelectorAll('.page-anchor');
  let currentPage = state.currentChapterData?.pages?.[0]?.pageNumber || 1;
  const threshold = scroller.getBoundingClientRect().top + 120;
  for (const a of anchors) {
    if (a.getBoundingClientRect().top <= threshold) {
      currentPage = Number(a.dataset.page);
    } else {
      break;
    }
  }
  state.currentVisiblePage = currentPage;

  const overallPct = Math.min(
    100,
    Math.round(((state.currentChapterIndex + ratio) / Math.max(1, book.chapters.length)) * 100)
  );
  document.getElementById('lbl-page').textContent = `Pág. ${currentPage} / ${book.numPages}`;
  document.getElementById('lbl-percent').textContent = `${overallPct}%`;

  saveProgress(book.id, state.currentChapterIndex, ratio, currentPage);
}

function renderToc() {
  const book = state.currentBook;
  if (!book) return;
  const tocEl = document.getElementById('toc-list');
  tocEl.innerHTML = '';
  for (const ch of book.chapters) {
    const btn = document.createElement('button');
    btn.className = `toc-item${ch.index === state.currentChapterIndex ? ' current' : ''}`;
    btn.innerHTML = `
      <span>${ch.title}</span>
      <span class="toc-sub">Pág. ${ch.startPage}</span>
    `;
    btn.addEventListener('click', () => {
      closeSheet('sheet-toc');
      loadChapter(ch.index, 0);
    });
    tocEl.appendChild(btn);
  }
}

function renderBookmarks() {
  const book = state.currentBook;
  if (!book) return;
  const list = getBookmarks(book.id);
  const el = document.getElementById('bookmarks-list');
  if (!list.length) {
    el.innerHTML = '<p style="color:var(--text-muted)">No tienes marcadores guardados en este libro.</p>';
    return;
  }
  el.innerHTML = '';
  list.forEach((bm, idx) => {
    const btn = document.createElement('button');
    btn.className = 'bookmark-item';
    btn.innerHTML = `
      <div>
        <div><strong>${bm.chapterTitle}</strong></div>
        <div class="toc-sub">Página ${bm.pageNumber}</div>
      </div>
      <span class="toc-sub" data-del="${idx}">Eliminar</span>
    `;
    btn.addEventListener('click', (e) => {
      if (e.target.dataset.del !== undefined) {
        list.splice(Number(e.target.dataset.del), 1);
        saveBookmarks(book.id, list);
        renderBookmarks();
        return;
      }
      closeSheet('sheet-toc');
      loadChapter(bm.chapterIndex, bm.scrollRatio, bm.pageNumber);
    });
    el.appendChild(btn);
  });
}

function openSheet(id) {
  document.getElementById(id).classList.remove('hidden');
}

function closeSheet(id) {
  document.getElementById(id).classList.add('hidden');
}

function stopTts() {
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
  state.ttsActive = false;
  document.getElementById('tts-label').textContent = 'Escuchar';
}

function toggleTts() {
  if (!('speechSynthesis' in window)) {
    showToast('Tu navegador no soporta lectura en voz alta');
    return;
  }
  if (state.ttsActive) {
    stopTts();
    return;
  }
  const text = document.getElementById('reader-content').innerText.trim();
  if (!text) return;
  const utter = new SpeechSynthesisUtterance(text);
  utter.lang = 'es-ES';
  utter.rate = 1.02;
  utter.onend = () => stopTts();
  state.ttsActive = true;
  document.getElementById('tts-label').textContent = 'Pausar';
  window.speechSynthesis.speak(utter);
}

async function openPdfPeek(pageNumber) {
  if (!state.currentBook || state.currentBook.type !== 'pdf') return;
  openSheet('modal-pdf');
  if (!state.pdfDoc) {
    const pdfjs = await import('./vendor/pdf.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', location.href).href;
    const pdfFile = await window.softpageLocal.getPdf(state.currentBook.id);
    if (!pdfFile) throw new Error('Vuelve a elegir el PDF para ver la página original.');
    state.pdfDoc = await pdfjs.getDocument({ data: new Uint8Array(await pdfFile.arrayBuffer()) }).promise;
  }
  await renderPdfPeekPage(pageNumber);
}

async function renderPdfPeekPage(pageNum) {
  if (!state.pdfDoc) return;
  const clamped = Math.max(1, Math.min(state.pdfDoc.numPages, pageNum));
  state.pdfPeekPage = clamped;
  document.getElementById('pdf-page-label').textContent = `Página ${clamped} / ${state.pdfDoc.numPages}`;
  const page = await state.pdfDoc.getPage(clamped);
  const vp = page.getViewport({ scale: 1.5 });
  const canvas = document.getElementById('pdf-canvas');
  const ctx = canvas.getContext('2d');
  canvas.width = vp.width;
  canvas.height = vp.height;
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
}

// Event Listeners
document.getElementById('file-input').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const statusEl = document.getElementById('upload-status');
  const statusText = document.getElementById('upload-status-text');
  statusEl.classList.remove('hidden');
  statusText.textContent = `Preparando "${file.name}"…`;

  try {
    const fd = new FormData();
    fd.append('file', file);
    const res = await fetch('./api/upload', { method: 'POST', body: fd });
    if (!res.ok) {
      const error = await res.json().catch(() => ({}));
      throw new Error(error.error || 'No se pudo procesar el PDF.');
    }
    await fetchBooks();
    showToast('Documento listo para leer');
  } catch (err) {
    showToast(err.message);
  } finally {
    statusEl.classList.add('hidden');
    e.target.value = '';
  }
});

document.getElementById('btn-back').addEventListener('click', () => {
  stopTts();
  document.getElementById('reader-view').classList.remove('active');
  document.getElementById('library-view').classList.add('active');
  fetchBooks();
});

let lastScrollTop = 0;
document.getElementById('reader-scroll').addEventListener('scroll', (e) => {
  const st = e.target.scrollTop;
  if (st - lastScrollTop > 28 && st > 60) {
    document.body.classList.add('bars-hidden');
  }
  lastScrollTop = st;
  clearTimeout(updateScrollIndicators._t);
  updateScrollIndicators._t = setTimeout(updateScrollIndicators, 120);
});

document.getElementById('reader-content').addEventListener('click', (e) => {
  if (window.getSelection()?.toString()) return;
  if (e.target.closest('button, a')) return;
  document.body.classList.toggle('bars-hidden');
});

document.getElementById('btn-prev-ch').addEventListener('click', () => loadChapter(state.currentChapterIndex - 1, 0));
document.getElementById('btn-next-ch').addEventListener('click', () => loadChapter(state.currentChapterIndex + 1, 0));
document.getElementById('chapter-slider').addEventListener('change', (e) => loadChapter(Number(e.target.value), 0));

async function forceAppUpdate() {
  showToast('Actualizando app…');
  try {
    if ('caches' in window) {
      const keys = await caches.keys();
      await Promise.all(keys.map((k) => caches.delete(k)));
    }
    if ('serviceWorker' in navigator) {
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map((r) => r.unregister()));
    }
  } catch {}
  const updateUrl = new URL('./', location.href);
  updateUrl.searchParams.set('v', Date.now());
  window.location.replace(updateUrl);
}

document.getElementById('btn-force-update').addEventListener('click', forceAppUpdate);
document.getElementById('btn-lib-night').addEventListener('click', toggleNightMode);
document.getElementById('btn-reader-night').addEventListener('click', toggleNightMode);
document.getElementById('btn-aa').addEventListener('click', () => openSheet('sheet-aa'));
document.getElementById('btn-toc').addEventListener('click', () => {
  renderBookmarks();
  openSheet('sheet-toc');
});
document.getElementById('btn-search').addEventListener('click', () => openSheet('sheet-search'));
document.getElementById('btn-tts').addEventListener('click', toggleTts);
document.getElementById('btn-pdf-peek').addEventListener('click', () => openPdfPeek(state.currentVisiblePage));
document.getElementById('pdf-prev-page').addEventListener('click', () => renderPdfPeekPage(state.pdfPeekPage - 1));
document.getElementById('pdf-next-page').addEventListener('click', () => renderPdfPeekPage(state.pdfPeekPage + 1));

document.getElementById('btn-bookmark').addEventListener('click', () => {
  const book = state.currentBook;
  if (!book) return;
  const scroller = document.getElementById('reader-scroll');
  const ratio = scroller.scrollTop / Math.max(1, scroller.scrollHeight - scroller.clientHeight);
  const list = getBookmarks(book.id);
  list.unshift({
    chapterIndex: state.currentChapterIndex,
    chapterTitle: state.currentChapterData?.title || `Capítulo ${state.currentChapterIndex + 1}`,
    pageNumber: state.currentVisiblePage,
    scrollRatio: ratio,
  });
  saveBookmarks(book.id, list);
  showToast(`Marcador guardado (Pág. ${state.currentVisiblePage})`);
});

document.querySelectorAll('.close-sheet').forEach((btn) => {
  btn.addEventListener('click', () => closeSheet(btn.dataset.close));
});
document.querySelectorAll('.sheet-backdrop').forEach((bd) => {
  bd.addEventListener('click', (e) => {
    if (e.target === bd) bd.classList.add('hidden');
  });
});

document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById(btn.dataset.tab).classList.add('active');
  });
});

// Aa settings controls
document.querySelectorAll('.theme-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.settings.theme = btn.dataset.theme;
    applySettings();
    saveSettings();
  });
});
document.querySelectorAll('.font-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.settings.font = btn.dataset.font;
    applySettings();
    saveSettings();
  });
});
document.querySelectorAll('.align-pill').forEach((btn) => {
  btn.addEventListener('click', () => {
    state.settings.align = btn.dataset.align;
    applySettings();
    saveSettings();
  });
});
document.getElementById('rng-fontsize').addEventListener('input', (e) => {
  state.settings.fontSize = Number(e.target.value);
  applySettings();
  saveSettings();
});
document.getElementById('rng-lineheight').addEventListener('input', (e) => {
  state.settings.lineHeight = Number(e.target.value);
  applySettings();
  saveSettings();
});

// Search
document.getElementById('search-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const q = document.getElementById('search-input').value.trim();
  if (q.length < 2 || !state.currentBook) return;
  const resEl = document.getElementById('search-results');
  resEl.innerHTML = '<p style="color:var(--text-muted)">Buscando…</p>';
  let results = [];
  try {
    const res = await fetch(`/api/books/${state.currentBook.id}/search?q=${encodeURIComponent(q)}`);
    if (!res.ok) throw new Error();
    const data = await res.json();
    results = data.results || [];
  } catch {
    // Offline search across IndexedDB chapters
    const ql = q.toLowerCase();
    for (const ch of state.currentBook.chapters) {
      const cached = await offlineDb.get('chapters', `${state.currentBook.id}:${ch.index}`).catch(() => null);
      if (!cached?.data?.pages) continue;
      for (const page of cached.data.pages) {
        const plain = page.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
        const pos = plain.toLowerCase().indexOf(ql);
        if (pos !== -1) {
          const start = Math.max(0, pos - 45);
          const end = Math.min(plain.length, pos + q.length + 65);
          results.push({
            chapterIndex: ch.index,
            chapterTitle: ch.title,
            pageNumber: page.pageNumber,
            snippet: (start > 0 ? '…' : '') + plain.slice(start, end) + (end < plain.length ? '…' : ''),
          });
          if (results.length >= 40) break;
        }
      }
      if (results.length >= 40) break;
    }
  }
  const data = { results };
  if (!data.results?.length) {
    resEl.innerHTML = '<p style="color:var(--text-muted)">Sin resultados.</p>';
    return;
  }
  resEl.innerHTML = '';
  for (const r of data.results) {
    const btn = document.createElement('button');
    btn.className = 'search-item';
    btn.innerHTML = `
      <div>
        <div><strong>${r.chapterTitle}</strong> · Pág. ${r.pageNumber}</div>
        <div class="toc-sub" style="white-space:normal;margin-top:4px">${r.snippet}</div>
      </div>
    `;
    btn.addEventListener('click', () => {
      closeSheet('sheet-search');
      loadChapter(r.chapterIndex, 0, r.pageNumber);
    });
    resEl.appendChild(btn);
  }
});

// Init
window.addEventListener('softpage:pdf-error', (event) => showToast(event.detail || 'No se pudo procesar el PDF incluido.'));
const sortSelect = document.getElementById('sort-select');
if (sortSelect) {
  sortSelect.value = state.sortBy;
  sortSelect.addEventListener('change', (e) => {
    state.sortBy = e.target.value;
    localStorage.setItem('softpage_sort', state.sortBy);
    renderLibrary();
  });
}
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
applySettings();
fetchBooks();
