/**
 * File Extractor (Browser-side, 100% Free)
 * - PDF: Uses pdf.js to render every page at high resolution (JPEG) + extracts embedded text if available
 * - Word (.docx): Uses JSZip to extract every embedded screenshot in word/media/* in document order
 * - Images (PNG/JPG/WEBP): Converts directly to optimized base64
 */

export async function extractImagesFromFile(file, onProgress = () => {}) {
  const name = file.name || 'file';
  const lower = name.toLowerCase();

  if (lower.endsWith('.pdf') || file.type === 'application/pdf') {
    return extractFromPdf(file, onProgress);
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

async function extractFromPdf(file, onProgress) {
  if (!window.pdfjsLib) {
    throw new Error('ไม่สามารถโหลดไลบรารี pdf.js ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
  }

  const arrayBuffer = await file.arrayBuffer();
  const pdf = await window.pdfjsLib.getDocument({ data: arrayBuffer }).promise;
  const totalPages = pdf.numPages;
  const items = [];

  for (let pageNum = 1; pageNum <= totalPages; pageNum++) {
    onProgress(`กำลังแปลงไฟล์ PDF: ${file.name} (หน้า ${pageNum}/${totalPages})`);
    const page = await pdf.getPage(pageNum);

    // Check if PDF page already has selectable Thai text (rare for screenshots, but instant if present)
    let embeddedText = '';
    try {
      const textContent = await page.getTextContent();
      embeddedText = textContent.items.map((it) => it.str).join('\n').trim();
    } catch {
      embeddedText = '';
    }

    // Render at crisp scale (2.0x) for accurate Thai OCR
    const viewport = page.getViewport({ scale: 2.0 });
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    canvas.width = viewport.width;
    canvas.height = viewport.height;

    await page.render({ canvasContext: ctx, viewport }).promise;

    const dataUrl = canvas.toDataURL('image/jpeg', 0.9);

    items.push({
      sourceLabel: `${file.name} (หน้า ${pageNum})`,
      dataUrl,
      mimeType: 'image/jpeg',
      // Only trust embeddedText if it actually contains the CB- request ID
      directText: /CB-[A-Z0-9]{6,}/i.test(embeddedText) ? embeddedText : ''
    });
  }

  return items;
}

async function extractFromDocx(file, onProgress) {
  if (!window.JSZip) {
    throw new Error('ไม่สามารถโหลดไลบรารี JSZip ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
  }

  onProgress(`กำลังแตกภาพจากไฟล์ Word: ${file.name}`);
  const arrayBuffer = await file.arrayBuffer();
  const zip = await window.JSZip.loadAsync(arrayBuffer);

  // Try to preserve exact order of images as they appear in word/document.xml
  const orderedPaths = await getDocxImageOrder(zip);

  // Collect all image files inside word/media/
  const allMediaPaths = [];
  zip.forEach((relativePath, zipEntry) => {
    if (!zipEntry.dir && /^word\/media\/.+\.(png|jpe?g|webp|bmp)$/i.test(relativePath)) {
      allMediaPaths.push(relativePath);
    }
  });

  // Merge orderedPaths first, then any remaining media files sorted naturally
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

    // Skip tiny icons (< 8KB) that are clearly not registrant screenshots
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

/**
 * Resize overly huge images (max width 1800px) and output clean JPEG for fast GAS upload
 */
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
