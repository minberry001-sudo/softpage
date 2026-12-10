function escapeHtml(value) {
  return String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function fontFlags(fontName, styles) {
  const font = `${fontName || ''} ${styles?.[fontName]?.fontFamily || ''}`.toLowerCase();
  return { bold: /bold|black|heavy|semibold|demi/.test(font), italic: /italic|oblique|slanted/.test(font) };
}

function pageBlocks(content, width, height) {
  const lines = [];
  for (const item of content.items.filter((part) => typeof part.str === 'string' && part.str.trim())) {
    const [, , , , x, y] = item.transform;
    let line = lines.find((part) => Math.abs(part.y - y) <= 3.5);
    if (!line) { line = { y, minX: x, maxX: x, height: item.height || 12, spans: [] }; lines.push(line); }
    line.minX = Math.min(line.minX, x);
    line.maxX = Math.max(line.maxX, x + (item.width || 0));
    line.height = Math.max(line.height, item.height || Math.abs(item.transform[3]) || 12);
    line.spans.push({ x, width: item.width || 0, str: item.str, fontName: item.fontName });
  }
  lines.sort((a, b) => b.y - a.y);
  const clean = lines.filter((line) => {
    const text = line.spans.sort((a, b) => a.x - b.x).map((span) => span.str).join('').trim();
    return text && !((line.y < 52 || line.y > height - 45) && /^\d{1,4}$/.test(text));
  });
  if (!clean.length) return [];
  const freq = {};
  for (const line of clean) { const size = Math.round(line.height * 2) / 2; freq[size] = (freq[size] || 0) + 1; }
  const bodySize = Number(Object.entries(freq).sort((a, b) => b[1] - a[1])[0]?.[0] || 12);
  const gaps = [];
  for (let i = 1; i < clean.length; i++) { const gap = clean[i - 1].y - clean[i].y; if (gap > 4 && gap < bodySize * 2.2) gaps.push(gap); }
  gaps.sort((a, b) => a - b);
  const lineGap = gaps.length ? gaps[Math.floor(gaps.length * 0.25)] : bodySize * 1.35;
  const plain = (line) => [...line.spans].sort((a, b) => a.x - b.x).map((span) => span.str).join('').trim();
  const htmlLine = (line) => {
    let html = '', end = null;
    for (const span of [...line.spans].sort((a, b) => a.x - b.x)) {
      if (end !== null && span.x - end > 2.2 && !span.str.startsWith(' ') && !html.endsWith(' ')) html += ' ';
      let text = escapeHtml(span.str);
      const style = fontFlags(span.fontName, content.styles);
      if (style.bold && style.italic) text = `<strong><em>${text}</em></strong>`;
      else if (style.bold) text = `<strong>${text}</strong>`;
      else if (style.italic) text = `<em>${text}</em>`;
      html += text; end = span.x + span.width;
    }
    return html.trim();
  };
  const blocks = [];
  let para = null;
  const flush = () => { if (para) blocks.push({ type: 'paragraph', html: para }); para = null; };
  for (let i = 0; i < clean.length; i++) {
    const line = clean[i], text = plain(line), html = htmlLine(line), dy = i ? clean[i - 1].y - line.y : 0;
    const centered = Math.abs((line.minX + line.maxX) / 2 - width / 2) < 45 && line.minX > 110;
    const heading = line.height >= bodySize + 1.5 || /^(CAP[IÍ]TULO|CHAPTER|GLOSARIO|PR[ÓO]LOGO|EP[IÍ]LOGO|EXTRA|PARTE)\b/i.test(text);
    if (i && dy > lineGap * 2.1) { flush(); blocks.push({ type: 'spacer' }); }
    if (heading) { flush(); blocks.push({ type: 'heading', centered, html }); continue; }
    if (centered && text.length < 70) { flush(); blocks.push({ type: 'centered', html }); continue; }
    const previous = i ? clean[i - 1] : null;
    const previousShort = previous && previous.maxX < width - 135;
    const newPara = i && dy > lineGap * 1.25;
    if (!para || newPara || previousShort || (/^[—–\-«"“]/.test(text) && previousShort) || (/^.{1,30}\s*[–\-]\s+/.test(text) && i)) {
      flush(); para = html;
    } else if (para.endsWith('-') && !para.endsWith('—') && !para.endsWith(' -')) para = para.slice(0, -1) + html;
    else para += ` ${html}`;
  }
  flush();
  return blocks.map((block) => block.type === 'spacer' ? '<div class="scene-break" aria-hidden="true"></div>'
    : block.type === 'heading' ? `<h2 class="doc-heading${block.centered ? ' is-centered' : ''}">${block.html}</h2>`
      : block.type === 'centered' ? `<p class="doc-centered">${block.html}</p>` : `<p>${block.html}</p>`);
}

async function flattenOutline(doc) {
  const outline = await doc.getOutline().catch(() => null);
  const items = [];
  async function visit(list) {
    for (const item of list || []) {
      let page = null;
      try {
        let dest = item.dest;
        if (typeof dest === 'string') dest = await doc.getDestination(dest);
        if (Array.isArray(dest) && dest[0]) page = (await doc.getPageIndex(dest[0])) + 1;
      } catch {}
      if (item.title && page) items.push({ title: item.title.trim(), page });
      await visit(item.items);
    }
  }
  await visit(outline);
  return items.sort((a, b) => a.page - b.page);
}

export async function parsePdfFile(file, onProgress = () => {}) {
  const pdfjs = await import('./vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('./vendor/pdf.worker.mjs', import.meta.url).href;
  const loadingTask = pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()), useSystemFonts: true, verbosity: 0 });
  const doc = await loadingTask.promise;
  const outline = await flattenOutline(doc);
  const chapters = [];
  if (outline.length) {
    if (outline[0].page > 1) chapters.push({ index: 0, title: 'Portada e Inicio', startPage: 1, endPage: outline[0].page - 1 });
    for (let i = 0; i < outline.length; i++) {
      const startPage = outline[i].page, endPage = Math.max(startPage, (outline[i + 1]?.page || doc.numPages + 1) - 1);
      const previous = chapters.at(-1);
      if (previous?.startPage === startPage) { previous.title += ` — ${outline[i].title}`; previous.endPage = Math.max(previous.endPage, endPage); }
      else chapters.push({ index: chapters.length, title: outline[i].title, startPage, endPage });
    }
  } else {
    for (let page = 1; page <= doc.numPages; page += 15) chapters.push({ index: chapters.length, title: `Páginas ${page}–${Math.min(doc.numPages, page + 14)}`, startPage: page, endPage: Math.min(doc.numPages, page + 14) });
  }
  let done = 0;
  for (const chapter of chapters) {
    const pages = []; let wordCount = 0;
    for (let pageNumber = chapter.startPage; pageNumber <= chapter.endPage; pageNumber++) {
      const page = await doc.getPage(pageNumber), viewport = page.getViewport({ scale: 1 }), content = await page.getTextContent();
      const html = pageBlocks(content, viewport.width, viewport.height).join('\n');
      wordCount += html.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
      pages.push({ pageNumber, html }); done++;
      if (done % 5 === 0 || done === doc.numPages) onProgress(done, doc.numPages);
    }
    chapter.wordCount = wordCount;
    chapter.readingMinutes = Math.max(1, Math.round(wordCount / 220));
    chapter.pages = pages;
  }
  const meta = { title: file.name.replace(/\.pdf$/i, ''), type: 'pdf', numPages: doc.numPages, numChapters: chapters.length,
    cover: null, chapters: chapters.map(({ index, title, startPage, endPage, wordCount, readingMinutes }) => ({ index, title, startPage, endPage, wordCount, readingMinutes })) };
  // Do not call destroy on the PDF document proxy; PDF.js does not expose that method.
  return { meta, chapters };
}
