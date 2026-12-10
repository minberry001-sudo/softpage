const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const mammoth = require('mammoth');

let pdfjsPromise = null;
async function getPdfJs() {
  if (!pdfjsPromise) {
    const pdfjsPath = path.resolve(__dirname, '..', 'node_modules', 'pdfjs-dist', 'legacy', 'build', 'pdf.mjs');
    pdfjsPromise = import(pathToFileURL(pdfjsPath).href);
  }
  return pdfjsPromise;
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Minimal pure-Node PNG encoder for RGB/RGBA buffers extracted from PDF.
 */
function encodePng(width, height, rgbaBuffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) {
        c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
      }
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function chunk(type, data) {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const typeBuf = Buffer.from(type, 'ascii');
    const crcBuf = Buffer.alloc(4);
    const combined = Buffer.concat([typeBuf, data]);
    crcBuf.writeUInt32BE(crc32(combined), 0);
    return Buffer.concat([len, combined, crcBuf]);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    const rowStart = y * (stride + 1);
    raw[rowStart] = 0; // filter none
    rgbaBuffer.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    signature,
    chunk('IHDR', ihdr),
    chunk('IDAT', compressed),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

async function extractFirstPageCover(doc, cacheDir) {
  try {
    const page = await doc.getPage(1);
    const { OPS } = await getPdfJs();
    const opList = await page.getOperatorList();
    let bestImgName = null;

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
        bestImgName = opList.argsArray[i][0];
        break;
      }
    }

    if (!bestImgName) return null;

    const img = await new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(null);
        }
      }, 1500);

      page.objs.get(bestImgName, (obj) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(obj);
        }
      });
    });

    if (!img || !img.data || !img.width || !img.height) return null;

    const { width, height, data, kind } = img;
    let rgba;
    if (data.length === width * height * 4) {
      rgba = Buffer.from(data);
    } else if (data.length === width * height * 3) {
      rgba = Buffer.alloc(width * height * 4);
      for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
        rgba[j] = data[i];
        rgba[j + 1] = data[i + 1];
        rgba[j + 2] = data[i + 2];
        rgba[j + 3] = 255;
      }
    } else if (kind === 1 || data.length === width * height) {
      rgba = Buffer.alloc(width * height * 4);
      for (let i = 0, j = 0; i < data.length; i++, j += 4) {
        const v = data[i];
        rgba[j] = v;
        rgba[j + 1] = v;
        rgba[j + 2] = v;
        rgba[j + 3] = 255;
      }
    } else {
      return null;
    }

    const png = encodePng(width, height, rgba);
    const coverPath = path.join(cacheDir, 'cover.png');
    fs.writeFileSync(coverPath, png);
    return 'cover.png';
  } catch {
    return null;
  }
}

async function resolveOutline(doc) {
  const outline = await doc.getOutline().catch(() => null);
  if (!outline || !outline.length) return [];

  const flat = [];
  for (const item of outline) {
    let pageNum = null;
    try {
      let dest = item.dest;
      if (typeof dest === 'string') {
        dest = await doc.getDestination(dest);
      }
      if (Array.isArray(dest) && dest[0]) {
        const idx = await doc.getPageIndex(dest[0]);
        pageNum = idx + 1;
      }
    } catch {
      pageNum = null;
    }
    if (item.title && pageNum !== null) {
      flat.push({ title: item.title.trim(), page: pageNum });
    }
  }

  // Sort by page and deduplicate identical page+title
  flat.sort((a, b) => a.page - b.page);
  return flat;
}

function inspectFontBinary(data) {
  if (!data || data.length < 12) return null;
  const buf = Buffer.from(data);
  const numTables = buf.readUInt16BE(4);
  let headStyle = 0;
  let weight = 400;
  let fsSel = 0;
  let postItalic = 0;
  for (let i = 0; i < numTables; i++) {
    const off = 12 + i * 16;
    if (off + 16 > buf.length) break;
    const tag = buf.toString('ascii', off, off + 4);
    const tOff = buf.readUInt32BE(off + 8);
    if (tag === 'head' && tOff + 46 <= buf.length) {
      headStyle = buf.readUInt16BE(tOff + 44);
    } else if (tag === 'OS/2' && tOff + 64 <= buf.length) {
      weight = buf.readUInt16BE(tOff + 4);
      fsSel = buf.readUInt16BE(tOff + 62);
    } else if (tag === 'post' && tOff + 8 <= buf.length) {
      postItalic = buf.readInt32BE(tOff + 4);
    }
  }
  return {
    isBold: weight >= 600 || (headStyle & 1) !== 0 || (fsSel & 32) !== 0,
    isItalic: (headStyle & 2) !== 0 || (fsSel & 1) !== 0 || postItalic !== 0,
  };
}

function detectFontStyle(fontName, styles, fontStyleCache) {
  if (fontStyleCache && fontStyleCache.has(fontName)) {
    return fontStyleCache.get(fontName);
  }
  const style = styles?.[fontName] || {};
  const family = (style.fontFamily || '').toLowerCase();
  const combined = `${fontName || ''} ${family}`.toLowerCase();
  const isBold = /bold|black|heavy|semibold|demi/.test(combined);
  const isItalic = /italic|oblique|slanted/.test(combined);
  return { isBold, isItalic, family };
}

/**
 * Reconstructs a single PDF page into structured semantic lines & paragraphs.
 */
function reconstructPageBlocks(textContent, pageWidth, pageHeight, fontStyleCache) {
  const styles = textContent.styles || {};
  const rawItems = textContent.items.filter((it) => typeof it.str === 'string' && it.str.length > 0);
  if (!rawItems.length) return [];

  // Group items into visual lines by Y coordinate (tolerance 3.5pt)
  const lines = [];
  for (const item of rawItems) {
    const [, , , , x, y] = item.transform;
    const h = item.height || Math.abs(item.transform[3]) || 12;
    const text = item.str;
    if (!text.trim() && text !== ' ') continue;

    let line = lines.find((l) => Math.abs(l.y - y) <= 3.5);
    if (!line) {
      line = { y, minX: x, maxX: x + (item.width || 0), height: h, spans: [] };
      lines.push(line);
    }
    line.minX = Math.min(line.minX, x);
    line.maxX = Math.max(line.maxX, x + (item.width || 0));
    line.height = Math.max(line.height, h);
    line.spans.push({
      x,
      width: item.width || 0,
      str: text,
      height: h,
      fontName: item.fontName,
    });
  }

  // Sort lines top-to-bottom (PDF Y goes bottom-to-top)
  lines.sort((a, b) => b.y - a.y);

  // Filter isolated page number footers/headers
  const cleanedLines = lines.filter((line) => {
    const joined = line.spans
      .sort((a, b) => a.x - b.x)
      .map((s) => s.str)
      .join('')
      .trim();
    if (!joined) return false;
    const isBottomOrTop = line.y < 52 || line.y > pageHeight - 45;
    if (isBottomOrTop && /^\d{1,4}$/.test(joined)) return false;
    return true;
  });

  if (!cleanedLines.length) return [];

  // Estimate dominant body font size and line spacing
  const heights = cleanedLines.map((l) => Math.round(l.height * 2) / 2);
  const freq = {};
  for (const h of heights) freq[h] = (freq[h] || 0) + 1;
  const bodySize = Number(Object.entries(freq).sort((a, b) => b[1] - a[1])[0]?.[0] || 12);

  const spacings = [];
  for (let i = 1; i < cleanedLines.length; i++) {
    const dy = cleanedLines[i - 1].y - cleanedLines[i].y;
    if (dy > 4 && dy < bodySize * 2.2) spacings.push(dy);
  }
  spacings.sort((a, b) => a - b);
  // Use the 25th percentile so pages with many short paragraphs (e.g. glossary)
  // don't mistake paragraph gaps for normal line spacing.
  const medianSpacing = spacings.length ? spacings[Math.floor(spacings.length * 0.25)] : bodySize * 1.35;

  function renderLineHtml(line) {
    const sorted = [...line.spans].sort((a, b) => a.x - b.x);
    let html = '';
    let prevEnd = null;
    for (const sp of sorted) {
      if (prevEnd !== null && sp.x - prevEnd > 2.2 && !sp.str.startsWith(' ') && !html.endsWith(' ')) {
        html += ' ';
      }
      const { isBold, isItalic } = detectFontStyle(sp.fontName, styles, fontStyleCache);
      let chunk = escapeHtml(sp.str);
      if (isBold && isItalic) chunk = `<strong><em>${chunk}</em></strong>`;
      else if (isBold) chunk = `<strong>${chunk}</strong>`;
      else if (isItalic) chunk = `<em>${chunk}</em>`;
      html += chunk;
      prevEnd = sp.x + sp.width;
    }
    return html.trim();
  }

  function plainLineText(line) {
    return [...line.spans]
      .sort((a, b) => a.x - b.x)
      .map((s) => s.str)
      .join('')
      .trim();
  }

  const blocks = [];
  let currentPara = null;

  function flushPara() {
    if (currentPara && currentPara.html.trim()) {
      blocks.push(currentPara);
    }
    currentPara = null;
  }

  for (let i = 0; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    const plain = plainLineText(line);
    const html = renderLineHtml(line);
    const dy = i > 0 ? cleanedLines[i - 1].y - line.y : 0;

    const lineCenter = (line.minX + line.maxX) / 2;
    const isCentered = Math.abs(lineCenter - pageWidth / 2) < 45 && line.minX > 110;
    const isHeadingSize = line.height >= bodySize + 1.5;
    const isChapterPattern = /^(CAP[IÍ]TULO|CHAPTER|GLOSARIO|PR[ÓO]LOGO|EP[IÍ]LOGO|EXTRA|PARTE)\b/i.test(plain);

    // Scene break (large vertical gap)
    if (i > 0 && dy > medianSpacing * 2.1) {
      flushPara();
      blocks.push({ type: 'spacer' });
    }

    if (isHeadingSize || isChapterPattern) {
      flushPara();
      blocks.push({
        type: 'heading',
        centered: isCentered,
        html,
        text: plain,
      });
      continue;
    }

    if (isCentered && plain.length < 70) {
      flushPara();
      blocks.push({
        type: 'centered',
        html,
        text: plain,
      });
      continue;
    }

    // Start new paragraph if vertical gap > normal line spacing, or dialogue/glossary start
    const isNewParaGap = i > 0 && dy > medianSpacing * 1.25;
    const startsDialogue = /^[—–\-«"“]/.test(plain);
    const startsGlossaryTerm = /^.{1,30}\s*[–\-]\s+/.test(plain) && i > 0;
    const prevLine = i > 0 ? cleanedLines[i - 1] : null;
    const prevEndedShort = prevLine && prevLine.maxX < pageWidth - 135;

    if (!currentPara || isNewParaGap || prevEndedShort || (startsDialogue && prevEndedShort) || startsGlossaryTerm) {
      flushPara();
      currentPara = { type: 'paragraph', html };
    } else {
      // Join wrapped line seamlessly
      const prevPlain = currentPara.html;
      if (prevPlain.endsWith('-') && !prevPlain.endsWith('—') && !prevPlain.endsWith(' -')) {
        currentPara.html = prevPlain.slice(0, -1) + html;
      } else {
        currentPara.html += ' ' + html;
      }
    }
  }
  flushPara();

  return blocks;
}

function blocksToHtml(blocks) {
  return blocks
    .map((b) => {
      if (b.type === 'spacer') return '<div class="scene-break" aria-hidden="true"></div>';
      if (b.type === 'heading') {
        return `<h2 class="doc-heading${b.centered ? ' is-centered' : ''}">${b.html}</h2>`;
      }
      if (b.type === 'centered') {
        return `<p class="doc-centered">${b.html}</p>`;
      }
      return `<p>${b.html}</p>`;
    })
    .join('\n');
}

async function parsePdfBook(filePath, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const { getDocument } = await getPdfJs();
  const data = new Uint8Array(fs.readFileSync(filePath));
  const doc = await getDocument({ data, useSystemFonts: true, fontExtraProperties: true, verbosity: 0 }).promise;
  const fontStyleCache = new Map();

  const numPages = doc.numPages;
  const outline = await resolveOutline(doc);
  const coverFile = await extractFirstPageCover(doc, cacheDir);

  // Build chapter ranges from outline (or chunk every 15 pages if no outline)
  const chapters = [];
  if (outline.length > 0) {
    if (outline[0].page > 1) {
      chapters.push({
        index: 0,
        title: 'Portada e Inicio',
        startPage: 1,
        endPage: outline[0].page - 1,
      });
    }
    for (let i = 0; i < outline.length; i++) {
      const startPage = outline[i].page;
      const nextPage = i + 1 < outline.length ? outline[i + 1].page : numPages + 1;
      const endPage = Math.max(startPage, nextPage - 1);
      // Merge if same startPage as previous
      if (chapters.length > 0 && chapters[chapters.length - 1].startPage === startPage) {
        chapters[chapters.length - 1].title += ` — ${outline[i].title}`;
        chapters[chapters.length - 1].endPage = Math.max(chapters[chapters.length - 1].endPage, endPage);
      } else {
        chapters.push({
          index: chapters.length,
          title: outline[i].title,
          startPage,
          endPage,
        });
      }
    }
  } else {
    const chunkSize = 15;
    for (let p = 1; p <= numPages; p += chunkSize) {
      const end = Math.min(numPages, p + chunkSize - 1);
      chapters.push({
        index: chapters.length,
        title: `Páginas ${p}–${end}`,
        startPage: p,
        endPage: end,
      });
    }
  }

  // Extract all pages and save per-chapter JSON
  for (let cIdx = 0; cIdx < chapters.length; cIdx++) {
    const ch = chapters[cIdx];
    const pages = [];
    let wordCount = 0;

    for (let p = ch.startPage; p <= ch.endPage; p++) {
      const page = await doc.getPage(p);
      const vp = page.getViewport({ scale: 1.0 });
      const tc = await page.getTextContent();
      const unseenFonts = Object.keys(tc.styles || {}).filter((fn) => !fontStyleCache.has(fn));
      if (unseenFonts.length > 0) {
        await page.getOperatorList();
        for (const fn of unseenFonts) {
          try {
            const fontObj = page.commonObjs.get(fn);
            const parsed = inspectFontBinary(fontObj?.data);
            if (parsed) fontStyleCache.set(fn, parsed);
          } catch {
            // fallback to style-name heuristic
          }
        }
      }
      const blocks = reconstructPageBlocks(tc, vp.width, vp.height, fontStyleCache);
      const html = blocksToHtml(blocks);
      const plainWords = html.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
      wordCount += plainWords;

      pages.push({
        pageNumber: p,
        html,
      });
    }

    ch.wordCount = wordCount;
    ch.readingMinutes = Math.max(1, Math.round(wordCount / 220));
    fs.writeFileSync(
      path.join(cacheDir, `chapter_${cIdx}.json`),
      JSON.stringify({ index: cIdx, title: ch.title, startPage: ch.startPage, endPage: ch.endPage, pages })
    );
  }

  const meta = {
    title: path.basename(filePath, path.extname(filePath)),
    type: 'pdf',
    numPages,
    numChapters: chapters.length,
    cover: coverFile,
    chapters: chapters.map(({ index, title, startPage, endPage, wordCount, readingMinutes }) => ({
      index,
      title,
      startPage,
      endPage,
      wordCount,
      readingMinutes,
    })),
  };
  fs.writeFileSync(path.join(cacheDir, 'meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}

async function parseDocxBook(filePath, cacheDir) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const result = await mammoth.convertToHtml({ path: filePath });
  const fullHtml = result.value || '<p>(Documento vacío)</p>';

  // Split into chapters by <h1> or <h2> if present, otherwise by ~2500 words
  const parts = fullHtml.split(/(?=<h[12][^>]*>)/i).filter((s) => s.trim());
  const chapters = [];

  if (parts.length > 1) {
    parts.forEach((part, idx) => {
      const m = part.match(/<h[12][^>]*>(.*?)<\/h[12]>/i);
      const title = m ? m[1].replace(/<[^>]+>/g, '').trim() : `Sección ${idx + 1}`;
      const wordCount = part.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
      chapters.push({
        index: idx,
        title: title || `Sección ${idx + 1}`,
        startPage: idx + 1,
        endPage: idx + 1,
        wordCount,
        readingMinutes: Math.max(1, Math.round(wordCount / 220)),
      });
      fs.writeFileSync(
        path.join(cacheDir, `chapter_${idx}.json`),
        JSON.stringify({ index: idx, title: title || `Sección ${idx + 1}`, pages: [{ pageNumber: idx + 1, html: part }] })
      );
    });
  } else {
    const wordCount = fullHtml.replace(/<[^>]+>/g, ' ').trim().split(/\s+/).filter(Boolean).length;
    chapters.push({
      index: 0,
      title: path.basename(filePath, path.extname(filePath)),
      startPage: 1,
      endPage: 1,
      wordCount,
      readingMinutes: Math.max(1, Math.round(wordCount / 220)),
    });
    fs.writeFileSync(
      path.join(cacheDir, 'chapter_0.json'),
      JSON.stringify({ index: 0, title: chapters[0].title, pages: [{ pageNumber: 1, html: fullHtml }] })
    );
  }

  const meta = {
    title: path.basename(filePath, path.extname(filePath)),
    type: 'docx',
    numPages: chapters.length,
    numChapters: chapters.length,
    cover: null,
    chapters,
  };
  fs.writeFileSync(path.join(cacheDir, 'meta.json'), JSON.stringify(meta, null, 2));
  return meta;
}

function getFileId(filePath) {
  const stat = fs.statSync(filePath);
  const hash = crypto.createHash('md5').update(`${filePath}:${stat.size}:${stat.mtimeMs}`).digest('hex').slice(0, 12);
  return hash;
}

async function ensureBookParsed(filePath, cacheRoot) {
  const id = getFileId(filePath);
  const cacheDir = path.join(cacheRoot, id);
  const metaPath = path.join(cacheDir, 'meta.json');
  if (fs.existsSync(metaPath)) {
    return { id, meta: JSON.parse(fs.readFileSync(metaPath, 'utf8')) };
  }
  const ext = path.extname(filePath).toLowerCase();
  const meta = ext === '.docx' ? await parseDocxBook(filePath, cacheDir) : await parsePdfBook(filePath, cacheDir);
  return { id, meta };
}

module.exports = {
  ensureBookParsed,
  getFileId,
};
