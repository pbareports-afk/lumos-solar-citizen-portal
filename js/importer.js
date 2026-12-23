/**
 * Importer Module — Drag & Drop PDF / Word (.docx) / Images -> Google Drive OCR -> Review & Edit -> Save Batch
 */
import { extractImagesFromFile } from './fileExtractor.js';
import {
  parseRegistrantsFromOcrText,
  parseLocationParts,
  parseKwNumber,
  cleanAndNormalizeRecord
} from './parser.js';
import { isConnectedMode, runGoogleDriveOcr, saveRecordsBatch } from './api.js';
import { escapeHtml } from './dashboard.js';

let reviewItems = [];
let getExistingIdsFn = () => new Set();
let onSavedCallback = null;
let showToastFn = () => {};
let abortImportFlag = false;

export function initImporterModule({ getExistingIds, onSaved, showToast }) {
  getExistingIdsFn = getExistingIds;
  onSavedCallback = onSaved;
  showToastFn = showToast;

  const dropzone = document.getElementById('dropzone');
  const fileInput = document.getElementById('fileInput');
  const chooseFilesBtn = document.getElementById('chooseFilesBtn');

  chooseFilesBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    fileInput.click();
  });

  dropzone?.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    fileInput.click();
  });

  dropzone?.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('dragover');
  });

  dropzone?.addEventListener('dragleave', () => {
    dropzone.classList.remove('dragover');
  });

  dropzone?.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('dragover');
    if (e.dataTransfer?.files?.length) {
      handleFiles(Array.from(e.dataTransfer.files));
    }
  });

  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.length) {
      handleFiles(Array.from(fileInput.files));
      fileInput.value = '';
    }
  });

  document.getElementById('fixReviewTyposBtn')?.addEventListener('click', handleFixReviewTypos);

  document.getElementById('clearReviewBtn')?.addEventListener('click', () => {
    if (reviewItems.length && confirm('ล้างรายการที่รอตรวจสอบทั้งหมด?')) {
      reviewItems = [];
      renderReviewTable();
    }
  });

  document.getElementById('saveBatchBtn')?.addEventListener('click', handleSaveBatch);
  document.getElementById('stopImportBtn')?.addEventListener('click', () => {
    abortImportFlag = true;
    showToastFn('กำลังหยุดการอ่านข้อมูล... รายการที่ดึงแล้วจะยังคงอยู่ในตารางด้านล่าง', 'warning');
  });

  // Image zoom modal close
  const imageModal = document.getElementById('imageModal');
  document.getElementById('closeImageModal')?.addEventListener('click', () => {
    imageModal.hidden = true;
  });
  imageModal?.addEventListener('click', (e) => {
    if (e.target === imageModal) imageModal.hidden = true;
  });

  // Paste raw OCR text modal
  const pasteModal = document.getElementById('pasteModal');
  document.getElementById('pasteRawTextBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    document.getElementById('pasteTextarea').value = '';
    pasteModal.hidden = false;
  });
  document.getElementById('closePasteModal')?.addEventListener('click', () => (pasteModal.hidden = true));
  document.getElementById('cancelPasteBtn')?.addEventListener('click', () => (pasteModal.hidden = true));
  document.getElementById('parsePastedTextBtn')?.addEventListener('click', () => {
    const text = document.getElementById('pasteTextarea').value.trim();
    if (!text) return;
    const parsedList = parseRegistrantsFromOcrText(text, 'วางข้อความโดยตรง');
    parsedList.forEach((rec) => {
      reviewItems.push({ ...rec, _previewUrl: '' });
    });
    pasteModal.hidden = true;
    renderReviewTable();
    showToastFn(`แยกข้อมูลได้ ${parsedList.length} รายการ`, 'success');
  });
}

async function handleFiles(files) {
  const progressPanel = document.getElementById('progressPanel');
  const progressLabel = document.getElementById('progressLabel');
  const progressPct = document.getElementById('progressPct');
  const progressBar = document.getElementById('progressBar');
  const progressDetail = document.getElementById('progressDetail');

  progressPanel.hidden = false;
  progressBar.style.width = '5%';
  progressPct.textContent = '5%';
  progressLabel.textContent = `กำลังอ่านไฟล์ ${files.length} ไฟล์...`;
  progressDetail.textContent = '';

  const extractedPages = [];

  // Step 1: Extract all images from PDF / Word / Image files
  abortImportFlag = false;
  const stopBtn = document.getElementById('stopImportBtn');
  if (stopBtn) stopBtn.hidden = false;

  const pdfMode = document.getElementById('pdfModeSelect')?.value || 'auto';
  const pageStart = document.getElementById('pdfStartPage')?.value || '';
  const pageEnd = document.getElementById('pdfEndPage')?.value || '';

  for (const file of files) {
    try {
      const pages = await extractImagesFromFile(
        file,
        (msg) => {
          progressDetail.textContent = msg;
        },
        { pdfMode, pageStart, pageEnd }
      );
      extractedPages.push(...pages);
    } catch (err) {
      showToastFn(err.message || `ไม่สามารถอ่านไฟล์ ${file.name}`, 'error');
    }
  }

  if (extractedPages.length === 0) {
    progressPanel.hidden = true;
    if (stopBtn) stopBtn.hidden = true;
    return;
  }

  // Check if GAS is connected for Google Drive OCR
  const connected = isConnectedMode();
  if (!connected) {
    showToastFn(
      'ยังไม่ได้เชื่อม Google Apps Script — กรุณาใส่ Web App URL ในหน้า "ตั้งค่า Google Sheet" เพื่อเปิดใช้ Google Drive OCR ฟรี',
      'warning'
    );
  }

  // Step 2: Run OCR with 3 parallel workers for 3x faster batch processing
  let done = 0;
  let successRecords = 0;
  let nextIdx = 0;
  const CONCURRENCY = connected ? 3 : 1;

  async function worker() {
    while (!abortImportFlag) {
      const currentIdx = nextIdx++;
      if (currentIdx >= extractedPages.length) break;
      const page = extractedPages[currentIdx];

      let rawText = page.directText || '';
      if (!rawText && connected) {
        // Retry once with 1.5s backoff if Google Drive OCR temporarily rate-limits
        for (let attempt = 1; attempt <= 2; attempt++) {
          try {
            rawText = await runGoogleDriveOcr(page.dataUrl, page.mimeType);
            break;
          } catch (ocrErr) {
            if (attempt === 2) {
              showToastFn(`OCR ล้มเหลว (${page.sourceLabel}): ${ocrErr.message}`, 'error');
            } else {
              await new Promise((r) => setTimeout(r, 1500));
            }
          }
        }
      }

      const parsedList = parseRegistrantsFromOcrText(rawText, page.sourceLabel);
      parsedList.forEach((rec) => {
        // Skip completely blank cards (e.g. empty white grid slot or failed OCR with no data)
        if (!rec.requestId && !rec.fullName && !rec.phone && !rec.location) {
          return;
        }
        reviewItems.push({
          ...rec,
          _previewUrl: page.dataUrl
        });
        successRecords++;
      });

      done++;
      const pct = Math.round((done / extractedPages.length) * 100);
      progressLabel.textContent = `กำลังดึงข้อมูล (${done}/${extractedPages.length} รูป -> ได้แล้ว ${successRecords} คน)`;
      progressPct.textContent = `${pct}%`;
      progressBar.style.width = `${pct}%`;
      progressDetail.textContent = `ล่าสุด: ${page.sourceLabel}`;
      renderReviewTable();
    }
  }

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, extractedPages.length) }, () => worker()));

  if (stopBtn) stopBtn.hidden = true;
  progressLabel.textContent = abortImportFlag
    ? `หยุดชั่วคราวแล้ว (อ่านไปแล้ว ${done}/${extractedPages.length} รูป -> ${successRecords} รายการ)`
    : `ประมวลผลเสร็จสิ้น (${extractedPages.length} รูป -> ${successRecords} รายการ)`;
  progressDetail.textContent = 'กรุณาตรวจสอบความถูกต้องในตารางด้านล่าง แล้วกด "บันทึกลง Google Sheet"';
  showToastFn(`ดึงข้อมูลสำเร็จ ${successRecords} รายการ`, 'success');
}

export function renderReviewTable() {
  const reviewCard = document.getElementById('reviewCard');
  const tbody = document.getElementById('reviewTableBody');
  const countEl = document.getElementById('reviewCount');
  const queueBadge = document.getElementById('importQueueBadge');
  const dupSummary = document.getElementById('duplicateSummary');
  const dupSummaryText = document.getElementById('duplicateSummaryText');

  if (!reviewItems.length) {
    reviewCard.hidden = true;
    if (queueBadge) queueBadge.hidden = true;
    return;
  }

  reviewCard.hidden = false;
  countEl.textContent = reviewItems.length;
  if (queueBadge) {
    queueBadge.hidden = false;
    queueBadge.textContent = reviewItems.length;
  }

  const existingIds = getExistingIdsFn();
  const seenInBatch = new Set();
  let dupCount = 0;

  tbody.innerHTML = reviewItems
    .map((item, idx) => {
      const idUpper = String(item.requestId || '').trim().toUpperCase();
      const isDupExisting = idUpper && existingIds.has(idUpper);
      const isDupBatch = idUpper && seenInBatch.has(idUpper);
      if (idUpper) seenInBatch.add(idUpper);
      if (isDupExisting || isDupBatch) dupCount++;

      let dupBadge = '<span class="badge badge-green">รายการใหม่</span>';
      if (isDupExisting) {
        dupBadge = '<span class="badge badge-amber">ซ้ำในระบบ</span>';
      } else if (isDupBatch) {
        dupBadge = '<span class="badge badge-red">ซ้ำในชุดนี้</span>';
      } else if (!idUpper) {
        dupBadge = '<span class="badge badge-red">ไม่มีรหัส CB</span>';
      }

      const thumbHtml = item._previewUrl
        ? `<button type="button" class="thumb-btn" data-zoom="${idx}" title="คลิกเพื่อดูภาพต้นฉบับ"><img src="${item._previewUrl}" alt="thumb" /></button>`
        : `<button type="button" class="thumb-btn" data-zoom="${idx}" title="ดูข้อความ OCR"><i data-lucide="file-text"></i></button>`;

      return `
        <tr data-row="${idx}">
          <td>${thumbHtml}</td>
          <td>${dupBadge}</td>
          <td><input class="cell-input" data-idx="${idx}" data-field="requestId" value="${escapeHtml(item.requestId)}" placeholder="CB-..." /></td>
          <td><input class="cell-input narrow" data-idx="${idx}" data-field="status" value="${escapeHtml(item.status)}" /></td>
          <td><input class="cell-input" data-idx="${idx}" data-field="fullName" value="${escapeHtml(item.fullName)}" /></td>
          <td><input class="cell-input" data-idx="${idx}" data-field="phone" value="${escapeHtml(item.phone)}" /></td>
          <td><input class="cell-input" data-idx="${idx}" data-field="location" value="${escapeHtml(item.location)}" /></td>
          <td><input class="cell-input narrow" data-idx="${idx}" data-field="province" value="${escapeHtml(item.province)}" placeholder="จังหวัด" /></td>
          <td><input class="cell-input" data-idx="${idx}" data-field="installType" value="${escapeHtml(item.installType)}" /></td>
          <td><input class="cell-input narrow" data-idx="${idx}" data-field="systemSize" value="${escapeHtml(item.systemSize)}" /></td>
          <td><input class="cell-input narrow" data-idx="${idx}" data-field="excessPower" value="${escapeHtml(item.excessPower)}" /></td>
          <td><input class="cell-input narrow" data-idx="${idx}" data-field="bankLoan" value="${escapeHtml(item.bankLoan)}" /></td>
          <td><input class="cell-input narrow" data-idx="${idx}" data-field="callbackTime" value="${escapeHtml(item.callbackTime)}" /></td>
          <td><input class="cell-input wide" data-idx="${idx}" data-field="confirmDeadline" value="${escapeHtml(item.confirmDeadline)}" /></td>
          <td><input class="cell-input wide" data-idx="${idx}" data-field="viewableUntil" value="${escapeHtml(item.viewableUntil)}" /></td>
          <td><input class="cell-input" data-idx="${idx}" data-field="interestConfirmedDate" value="${escapeHtml(item.interestConfirmedDate)}" /></td>
          <td><input class="cell-input wide" data-idx="${idx}" data-field="provider" value="${escapeHtml(item.provider)}" /></td>
          <td>
            <button type="button" class="icon-btn danger" data-remove="${idx}" title="ลบแถวนี้">
              <i data-lucide="x"></i>
            </button>
          </td>
        </tr>
      `;
    })
    .join('');

  if (dupCount > 0) {
    dupSummary.hidden = false;
    dupSummaryText.textContent = `พบเลขอ้างอิง (CB-...) ที่ซ้ำกับข้อมูลเดิมในระบบจำนวน ${dupCount} รายการ — คุณสามารถเลือก "อัปเดตทับข้อมูลเดิม" หรือ "ข้ามรายการซ้ำ" ด้านบนขวา`;
  } else {
    dupSummary.hidden = true;
  }

  if (window.lucide) {
    window.lucide.createIcons({ nodes: [tbody] });
  }

  // Bind inline edits
  tbody.querySelectorAll('.cell-input').forEach((input) => {
    input.addEventListener('change', () => {
      const idx = Number(input.dataset.idx);
      const field = input.dataset.field;
      const val = input.value.trim();
      if (!reviewItems[idx]) return;
      reviewItems[idx][field] = val;

      if (field === 'location') {
        const { district, province } = parseLocationParts(val);
        reviewItems[idx].district = district;
        if (province) {
          reviewItems[idx].province = province;
          const provInput = tbody.querySelector(`.cell-input[data-idx="${idx}"][data-field="province"]`);
          if (provInput) provInput.value = province;
        }
      }
      if (field === 'systemSize') {
        reviewItems[idx].systemSizeKw = parseKwNumber(val);
      }
      if (field === 'requestId') {
        renderReviewTable(); // re-check duplicate badge
      }
    });
  });

  // Bind thumbnail zoom
  tbody.querySelectorAll('[data-zoom]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const item = reviewItems[Number(btn.dataset.zoom)];
      if (!item) return;
      const imgEl = document.getElementById('imageModalImg');
      document.getElementById('imageModalTitle').textContent = item.sourceFile || 'ภาพต้นฉบับ';
      document.getElementById('imageModalRawText').textContent = item._rawText || '(ไม่มีข้อความ OCR)';
      if (item._previewUrl) {
        imgEl.src = item._previewUrl;
        imgEl.hidden = false;
      } else {
        imgEl.hidden = true;
      }
      document.getElementById('imageModal').hidden = false;
    });
  });

  // Bind remove row
  tbody.querySelectorAll('[data-remove]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const idx = Number(btn.dataset.remove);
      reviewItems.splice(idx, 1);
      renderReviewTable();
    });
  });
}

function handleFixReviewTypos() {
  if (!reviewItems.length) return;

  const CHECK_FIELDS = [
    'requestId',
    'status',
    'phone',
    'location',
    'district',
    'province',
    'installType',
    'systemSize',
    'excessPower',
    'bankLoan',
    'callbackTime',
    'confirmDeadline',
    'viewableUntil',
    'interestConfirmedDate',
    'provider'
  ];

  let fixedFieldsCount = 0;
  let removedEmptyCount = 0;
  const cleanedList = [];

  for (const item of reviewItems) {
    const cleaned = cleanAndNormalizeRecord(item);
    // Remove completely empty rows
    if (!cleaned.requestId && !cleaned.fullName && !cleaned.phone && !cleaned.location) {
      removedEmptyCount++;
      continue;
    }

    for (const f of CHECK_FIELDS) {
      if (String(item[f] || '') !== String(cleaned[f] || '')) {
        fixedFieldsCount++;
      }
    }
    cleanedList.push(cleaned);
  }

  reviewItems = cleanedList;
  renderReviewTable();

  if (fixedFieldsCount === 0 && removedEmptyCount === 0) {
    showToastFn('ตรวจสอบแล้ว ข้อมูลทุกช่องถูกต้องตามรูปแบบมาตรฐานเรียบร้อยครับ', 'success');
  } else {
    showToastFn(
      `ซ่อมคำผิดเรียบร้อย! แก้ไข ${fixedFieldsCount} ช่อง${removedEmptyCount ? ` และลบแถวว่าง ${removedEmptyCount} แถว` : ''}`,
      'success'
    );
  }
}

async function handleSaveBatch() {
  if (!reviewItems.length) return;

  const saveBtn = document.getElementById('saveBatchBtn');
  const duplicateMode = document.getElementById('duplicateModeSelect')?.value || 'overwrite';

  // Strip internal preview blobs and skip any completely empty rows so MANUAL-... placeholders are never saved
  const payloadRecords = reviewItems
    .filter((item) => String(item.requestId || '').trim() || String(item.fullName || '').trim() || String(item.phone || '').trim())
    .map((item) => {
      const clean = { ...item };
      delete clean._previewUrl;
      delete clean._rawText;
      return clean;
    });

  if (payloadRecords.length === 0) {
    showToastFn('ไม่มีรายการที่มีข้อมูลสำหรับบันทึก', 'warning');
    return;
  }

  saveBtn.disabled = true;
  saveBtn.innerHTML = '<span>กำลังบันทึก...</span>';

  try {
    const res = await saveRecordsBatch(payloadRecords, duplicateMode);
    showToastFn(
      `บันทึกสำเร็จ! เพิ่มใหม่ ${res.inserted} รายการ, อัปเดต ${res.updated} รายการ, ข้ามซ้ำ ${res.skipped} รายการ`,
      'success'
    );
    reviewItems = [];
    renderReviewTable();
    document.getElementById('progressPanel').hidden = true;
    if (onSavedCallback) await onSavedCallback();
  } catch (err) {
    showToastFn(`บันทึกไม่สำเร็จ: ${err.message}`, 'error');
  } finally {
    saveBtn.disabled = false;
    saveBtn.innerHTML = '<i data-lucide="save"></i><span>บันทึกลง Google Sheet</span>';
    if (window.lucide) window.lucide.createIcons({ nodes: [saveBtn] });
  }
}
