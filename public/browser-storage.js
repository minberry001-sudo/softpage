(() => {
  const nativeFetch = window.fetch.bind(window);
  let dbPromise;
  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('softpage_library', 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('books')) db.createObjectStore('books', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('chapters')) db.createObjectStore('chapters', { keyPath: 'key' });
        if (!db.objectStoreNames.contains('pdfs')) db.createObjectStore('pdfs', { keyPath: 'id' });
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }
  async function getAll(store) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  }
  async function get(store, key) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const request = db.transaction(store).objectStore(store).get(key);
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    });
  }
  async function put(store, value) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(value);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }
  function response(value, status = 200) {
    return new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  }
  function apiPath(input) {
    try { return new URL(typeof input === 'string' ? input : input.url, location.href).pathname.split('/api/')[1] || null; }
    catch { return null; }
  }
  async function parseUpload(file) {
    if (!file || !/\.pdf$/i.test(file.name)) throw new Error('Elige un archivo PDF.');
    if (file.name !== 'Love By Chance VOL I - MAME12938.pdf') localStorage.removeItem('softpage_skip_bundled_pdf');
    const status = document.getElementById('upload-status-text');
    status.textContent = `Leyendo páginas de “${file.name}”…`;
    try { await navigator.storage?.persist?.(); } catch {}
    const { parsePdfFile } = await import('./browser-parser.js');
    const { meta, chapters } = await parsePdfFile(file, (done, total) => { status.textContent = `Procesando PDF: ${done} de ${total} páginas…`; });
    const bytes = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const id = [...new Uint8Array(digest)].slice(0, 16).map((part) => part.toString(16).padStart(2, '0')).join('');
    const book = { id, filename: file.name, title: meta.title, type: 'pdf', numPages: meta.numPages, numChapters: meta.numChapters,
      hasCover: false, parsed: true, isOffline: true, addedAt: Date.now(), meta };
    await put('books', book);
    await put('pdfs', { id, file: new Blob([bytes], { type: 'application/pdf' }) });
    const db = await openDb();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('chapters', 'readwrite');
      const store = tx.objectStore('chapters');
      chapters.forEach((chapter) => store.put({ key: `${id}:${chapter.index}`, data: chapter }));
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
    return { id, meta };
  }
  async function loadBundledPdf() {
    const statusBox = document.getElementById('upload-status');
    statusBox.classList.remove('hidden');
    try {
      const response = await nativeFetch(new URL('./book.pdf', location.href));
      if (!response.ok) throw new Error('No se pudo cargar el PDF incluido en SoftPage.');
      const file = new File([await response.blob()], 'Love By Chance VOL I - MAME12938.pdf', { type: 'application/pdf' });
      const result = await parseUpload(file);
      const saved = await get('books', result.id);
      await put('books', { ...saved, bundled: true });
    } finally {
      statusBox.classList.add('hidden');
    }
  }
  async function handleApi(path, init = {}) {
    const parts = path.split('/').filter(Boolean).map(decodeURIComponent);
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET' && parts[0] === 'books' && parts.length === 1) {
      let books = await getAll('books');
      if (!books.length && !localStorage.getItem('softpage_skip_bundled_pdf')) {
        try { await loadBundledPdf(); books = await getAll('books'); }
        catch (error) { window.dispatchEvent(new CustomEvent('softpage:pdf-error', { detail: error.message })); }
      }
      return response({ books });
    }
    if (method === 'POST' && parts[0] === 'upload') {
      try {
        const form = init.body instanceof FormData ? init.body : await new Request('https://local.invalid', init).formData();
        return response(await parseUpload(form.get('file')));
      } catch (error) { return response({ error: error.message || 'No se pudo procesar el PDF.' }, 400); }
    }
    if (parts[0] !== 'books' || !parts[1]) return response({ error: 'No encontrado' }, 404);
    const [, id, action, arg] = parts;
    const book = await get('books', id);
    if (!book) return response({ error: 'Documento no encontrado' }, 404);
    if (method === 'DELETE' && parts.length === 2) {
      if (book.bundled) localStorage.setItem('softpage_skip_bundled_pdf', '1');
      const db = await openDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(['books', 'chapters', 'pdfs'], 'readwrite');
        tx.objectStore('books').delete(id); tx.objectStore('pdfs').delete(id);
        for (let i = 0; i < book.numChapters; i++) tx.objectStore('chapters').delete(`${id}:${i}`);
        tx.oncomplete = resolve; tx.onerror = () => reject(tx.error);
      });
      return response({ ok: true });
    }
    if (method === 'GET' && action === 'meta') return response({ id, ...book.meta });
    if (method === 'GET' && action === 'chapter') {
      const chapter = await get('chapters', `${id}:${Number(arg)}`);
      return chapter ? response(chapter.data) : response({ error: 'Capítulo no encontrado' }, 404);
    }
    if (method === 'GET' && action === 'cover') return response({ error: 'Sin portada' }, 404);
    if (method === 'GET' && action === 'search') {
      const query = new URL(typeof init.url === 'string' ? init.url : location.href, location.href).searchParams.get('q')?.trim().toLowerCase() || '';
      const results = [];
      if (query.length >= 2) for (const chapter of book.meta.chapters) {
        const cached = await get('chapters', `${id}:${chapter.index}`);
        for (const page of cached?.data.pages || []) {
          const plain = page.html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '), pos = plain.toLowerCase().indexOf(query);
          if (pos >= 0) results.push({ chapterIndex: chapter.index, chapterTitle: chapter.title, pageNumber: page.pageNumber,
            snippet: `${pos > 45 ? '…' : ''}${plain.slice(Math.max(0, pos - 45), pos + query.length + 65)}${pos + query.length + 65 < plain.length ? '…' : ''}` });
          if (results.length >= 40) break;
        }
        if (results.length >= 40) break;
      }
      return response({ results });
    }
    return response({ error: 'No encontrado' }, 404);
  }
  window.softpageLocal = { getPdf: async (id) => (await get('pdfs', id))?.file || null };
  window.fetch = async (input, init = {}) => {
    const path = apiPath(input);
    if (path !== null) return handleApi(path, { ...init, url: input });
    return nativeFetch(input, init);
  };
})();
