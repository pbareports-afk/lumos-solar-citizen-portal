/**
 * File Extractor (Browser-side, 100% Free)
 * - PDF:
 *    - 'auto': Extracts every embedded screenshot XObject directly at full original resolution!
 *      (So a PDF page with 4 pasted screenshots automatically splits into 4 crisp individual images.)
 *      Falls back to rendering the page if no embedded images are found.
 *    - 'grid-2x2': Slices each PDF page into 4 quadrants (Top-Left, Top-Right, Bottom-Left, Bottom-Right)
 *    - 'split-2v': Slices each PDF page into Top & Bottom halves
 *    - 'split-2h': Slices each PDF page into Left & Right halves
 *    - 'full-page': Renders each PDF page as a single image
 * - Word (.docx): Uses JSZip to extract every embedded screenshot in word/media/* in document order
 * - Images (PNG/JPG/WEBP): Converts directly to optimized base64
 */

export async function extractImagesFromFile(file, onProgress = () => {}, options = {}) {
  const pdfMode = options.pdfMode || 'auto';
  const name = file.name || 'file';
  const lower = name.toLowerCase();

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    return extractFromPdf(file, onProgress, options);
  }

  if (
    lower.endsWith('.docx') ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return extractFromDocx(file, onProgress);
  }

  if (file.type.startsWith('image/') || /\.(png|jpe?g|webp|bmp)$/i.test(lower)) {
    return extractFromImage(file, onProgress);
  }

  throw new Error(`ไม่รองรับไฟล์ประเภทนี้: ${name} (รองรับเฉพาะ .pdf, .docx, .png, .jpg)`);
}

async function extractFromPdf(file, onProgress, options = {}) {
  const pdfMode = options.pdfMode || 'auto';
  if (!window.pdfjsLib) {
    throw new Error('ไม่สามารถโหลดไลบรารี pdf.js ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
  }

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const totalPages = pdf.numPages;
  const startPage = Math.max(1, Math.min(totalPages, parseInt(options.pageStart, 10) || 1));
  const endPage = Math.max(startPage, Math.min(totalPages, parseInt(options.pageEnd, 10) || totalPages));
  const items = [];

  for (let pageNum = startPage; pageNum <= endPage; pageNum++) {
    onProgress(`กำลังอ่านไฟล์ PDF: ${file.name} (หน้า ${pageNum}/${endPage} จากทั้งหมด ${totalPages} หน้า)`);
    const page = await pdf.getPage(pageNum);

    // Mode 1: Auto — Try extracting individual embedded screenshot images directly from PDF XObjects!
    if (pdfMode === 'auto') {
      const embeddedImgs = await extractEmbeddedImagesFromPdfPage(page);
      if (embeddedImgs.length > 0) {
        for (let idx = 0; idx < embeddedImgs.length; idx++) {
          const normalized = await normalizeImageForOcr(embeddedImgs[idx]);
          items.push({
            sourceLabel: `${file.name} (หน้า ${pageNum} - รูปที่ ${idx + 1})`,
            dataUrl: normalized.dataUrl,
            mimeType: normalized.mimeType,
            directText: ''
          });
        }
        continue;
      }
    }

    // Check selectable text layer (only for full-page / auto fallback when no embedded images)
    let embeddedText = '';
    if (pdfMode === 'auto' || pdfMode === 'full-page') {
      try {
        const textContent = await page.getTextContent();
        embeddedText = textContent.items.map((it) => it.str).join('\n').trim();
      } catch {
        embeddedText = '';
      }
    }

    // Render full page at high resolution (higher scale when slicing into 2, 4, or 6 pieces)
    const scale =
      pdfMode === 'grid-2x3'
        ? 3.0
        : pdfMode === 'grid-2x2'
        ? 2.8
        : pdfMode === 'split-2v' || pdfMode === 'split-2h'
        ? 2.4
        : 2.2;
    const viewport = page.getViewport({ scale });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;

    if (pdfMode === 'grid-2x3') {
      const slices = sliceCanvasGrid(canvas, 2, 3);
      slices.forEach((dataUrl, i) => {
        if (!isMostlyBlankCanvasData(dataUrl)) {
          items.push({
            sourceLabel: `${file.name} (หน้า ${pageNum} - ช่อง ${i + 1})`,
            dataUrl,
            mimeType: 'image/jpeg',
            directText: ''
          });
        }
      });
    } else if (pdfMode === 'grid-2x2') {
      const slices = sliceCanvasGrid(canvas, 2, 2);
      slices.forEach((dataUrl, i) => {
        if (!isMostlyBlankCanvasData(dataUrl)) {
          items.push({
            sourceLabel: `${file.name} (หน้า ${pageNum} - ช่อง ${i + 1})`,
            dataUrl,
            mimeType: 'image/jpeg',
            directText: ''
          });
        }
      });
    } else if (pdfMode === 'split-2v') {
      const slices = sliceCanvasGrid(canvas, 1, 2);
      slices.forEach((dataUrl, i) => {
        items.push({
          sourceLabel: `${file.name} (หน้า ${pageNum} - ${i === 0 ? 'ครึ่งบน' : 'ครึ่งล่าง'})`,
          dataUrl,
          mimeType: 'image/jpeg',
          directText: ''
        });
      });
    } else if (pdfMode === 'split-2h') {
      const slices = sliceCanvasGrid(canvas, 2, 1);
      slices.forEach((dataUrl, i) => {
        items.push({
          sourceLabel: `${file.name} (หน้า ${pageNum} - ${i === 0 ? 'ครึ่งซ้าย' : 'ครึ่งขวา'})`,
          dataUrl,
          mimeType: 'image/jpeg',
          directText: ''
        });
      });
    } else {
      items.push({
        sourceLabel: `${file.name} (หน้า ${pageNum})`,
        dataUrl: canvas.toDataURL('image/jpeg', 0.92),
        mimeType: 'image/jpeg',
        directText: /CB-[A-Z0-9]{6,}/i.test(embeddedText) ? embeddedText : ''
      });
    }
  }

  return items;
}

/**
 * Extracts all embedded screenshot images (XObjects) from a PDF page at original full resolution.
 * Filters out tiny icons/logos (< 220px).
 */
async function extractEmbeddedImagesFromPdfPage(page) {
  try {
    const OPS = window.pdfjsLib.OPS;
    const opList = await page.getOperatorList();
    const seenNames = new Set();
    const results = [];

    for (let i = 0; i < opList.fnArray.length; i++) {
      const fn = opList.fnArray[i];
      if (
        fn !== OPS.paintImageXObject &&
        fn !== OPS.paintJpegXObject &&
        fn !== OPS.paintInlineImageXObject
      ) {
        continue;
      }

      let imgObj = null;
      if (fn === OPS.paintInlineImageXObject) {
        imgObj = opList.argsArray[i][0];
      } else {
        const imgName = opList.argsArray[i][0];
        if (!imgName || seenNames.has(imgName)) continue;
        seenNames.add(imgName);
        imgObj = await getPdfObjSafe(page, imgName);
      }

      if (!imgObj || !imgObj.width || !imgObj.height) continue;
      // Ignore tiny icons, badges, or thin lines
      if (imgObj.width < 220 || imgObj.height < 220) continue;

      const dataUrl = pdfImageObjectToDataUrl(imgObj);
      if (dataUrl) {
        results.push(dataUrl);
      }
    }

    return results;
  } catch (err) {
    console.warn('PDF embedded image extraction fallback:', err);
    return [];
  }
}

function getPdfObjSafe(page, name) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 1500);
    try {
      const store = name.startsWith('g_') ? page.commonObjs : page.objs;
      store.get(name, (obj) => {
        clearTimeout(timeout);
        resolve(obj || null);
      });
    } catch {
      clearTimeout(timeout);
      resolve(null);
    }
  });
}

function pdfImageObjectToDataUrl(imgObj) {
  const { width, height } = imgObj;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, height);

  if (imgObj.bitmap) {
    ctx.drawImage(imgObj.bitmap, 0, 0, width, height);
    return canvas.toDataURL('image/jpeg', 0.94);
  }

  if (imgObj.data) {
    const src = imgObj.data;
    const imgData = ctx.createImageData(width, height);
    const dst = imgData.data;
    const pixelCount = width * height;

    if (src.length === pixelCount * 4) {
      dst.set(src);
    } else if (src.length === pixelCount * 3) {
      for (let p = 0, s = 0, d = 0; p < pixelCount; p++, s += 3, d += 4) {
        dst[d] = src[s];
        dst[d + 1] = src[s + 1];
        dst[d + 2] = src[s + 2];
        dst[d + 3] = 255;
      }
    } else if (src.length === pixelCount) {
      for (let p = 0, d = 0; p < pixelCount; p++, d += 4) {
        const v = src[p];
        dst[d] = v;
        dst[d + 1] = v;
        dst[d + 2] = v;
        dst[d + 3] = 255;
      }
    } else {
      return null;
    }

    ctx.putImageData(imgData, 0, 0);
    return canvas.toDataURL('image/jpeg', 0.94);
  }

  return null;
}

function sliceCanvasGrid(sourceCanvas, cols, rows) {
  const slices = [];
  const sw = Math.floor(sourceCanvas.width / cols);
  const sh = Math.floor(sourceCanvas.height / rows);

  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const sub = document.createElement('canvas');
      sub.width = sw;
      sub.height = sh;
      const sctx = sub.getContext('2d');
      sctx.fillStyle = '#FFFFFF';
      sctx.fillRect(0, 0, sw, sh);
      sctx.drawImage(sourceCanvas, c * sw, r * sh, sw, sh, 0, 0, sw, sh);
      slices.push(sub.toDataURL('image/jpeg', 0.92));
    }
  }
  return slices;
}

function isMostlyBlankCanvasData(dataUrl) {
  // Very small JPEG (< 6KB) is almost certainly an empty white quadrant
  return !dataUrl || dataUrl.length < 8000;
}

async function extractFromDocx(file, onProgress) {
  if (!window.JSZip) {
    throw new Error('ไม่สามารถโหลดไลบรารี JSZip ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
  }

  onProgress(`กำลังแตกภาพจากไฟล์ Word: ${file.name}`);
  const arrayBuffer = await file.arrayBuffer();
  const zip = await window.JSZip.loadAsync(arrayBuffer);

  const orderedPaths = await getDocxImageOrder(zip);

  const allMediaPaths = [];
  zip.forEach((relativePath, zipEntry) => {
    if (!zipEntry.dir && /^word\/media\/.+\.(png|jpe?g|webp|bmp)$/i.test(relativePath)) {
      allMediaPaths.push(relativePath);
    }
  });

  const finalPaths = [];
  const seen = new Set();
  for (const p of orderedPaths) {
    if (allMediaPaths.includes(p) && !seen.has(p)) {
      seen.add(p);
      finalPaths.push(p);
    }
  }
  allMediaPaths
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .forEach((p) => {
      if (!seen.has(p)) {
        seen.add(p);
        finalPaths.push(p);
      }
    });

  if (finalPaths.length === 0) {
    throw new Error(`ไม่พบรูปภาพแคปหน้าจอภายในไฟล์ Word: ${file.name}`);
  }

  const items = [];
  let imgIndex = 0;

  for (const mediaPath of finalPaths) {
    const entry = zip.file(mediaPath);
    if (!entry) continue;

    const ext = mediaPath.split('.').pop().toLowerCase();
    const mimeType = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    const base64 = await entry.async('base64');

    if (base64.length < 10000) continue;

    imgIndex++;
    onProgress(`กำลังเตรียมรูปจาก Word: ${file.name} (รูปที่ ${imgIndex}/${finalPaths.length})`);

    const rawDataUrl = `data:${mimeType};base64,${base64}`;
    const normalized = await normalizeImageForOcr(rawDataUrl);

    items.push({
      sourceLabel: `${file.name} (รูปที่ ${imgIndex})`,
      dataUrl: normalized.dataUrl,
      mimeType: normalized.mimeType,
      directText: ''
    });
  }

  if (items.length === 0) {
    throw new Error(`ไม่พบรูปภาพขนาดใช้งานได้ภายในไฟล์ Word: ${file.name}`);
  }

  return items;
}

async function getDocxImageOrder(zip) {
  try {
    const relsFile = zip.file('word/_rels/document.xml.rels');
    const docFile = zip.file('word/document.xml');
    if (!relsFile || !docFile) return [];

    const relsXml = await relsFile.async('string');
    const docXml = await docFile.async('string');

    const relMap = {};
    const relRegex = /Id="(rId\d+)"[^>]*Target="([^"]+)"/g;
    let m;
    while ((m = relRegex.exec(relsXml)) !== null) {
      const target = m[2].replace(/^\/+/, '');
      relMap[m[1]] = target.startsWith('word/') ? target : `word/${target}`;
    }

    const ordered = [];
    const embedRegex = /r:embed="(rId\d+)"/g;
    while ((m = embedRegex.exec(docXml)) !== null) {
      const resolved = relMap[m[1]];
      if (resolved) ordered.push(resolved);
    }
    return ordered;
  } catch {
    return [];
  }
}

async function extractFromImage(file, onProgress) {
  onProgress(`กำลังเตรียมรูปภาพ: ${file.name}`);
  const rawDataUrl = await readFileAsDataUrl(file);
  const normalized = await normalizeImageForOcr(rawDataUrl);

  return [
    {
      sourceLabel: file.name,
      dataUrl: normalized.dataUrl,
      mimeType: normalized.mimeType,
      directText: ''
    }
  ];
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('ไม่สามารถอ่านไฟล์รูปภาพได้'));
    reader.readAsDataURL(file);
  });
}

function normalizeImageForOcr(dataUrl) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1800;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      resolve({
        dataUrl: canvas.toDataURL('image/jpeg', 0.92),
        mimeType: 'image/jpeg'
      });
    };
    img.onerror = () => {
      resolve({ dataUrl, mimeType: 'image/jpeg' });
    };
    img.src = dataUrl;
  });
}
