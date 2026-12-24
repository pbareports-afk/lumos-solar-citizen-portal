/**
 * PEA Excel Comparison / Reconciliation Module
 * Compares an uploaded PEA Excel (.xlsx/.xls/.csv) against Lumos Solar registrants in Google Sheet:
 * - Tier 1: Exact normalized name + matching phone/email
 * - Tier 2: Exact normalized name
 * - Tier 3: Fuzzy name (Levenshtein <= 2, tolerant of Thai OCR typos) + matching phone/email
 * - Exports a 4-sheet Excel comparison report (สรุป, ขาดจากระบบ Lumos, ตรงกันแล้ว, มีเฉพาะใน Lumos)
 */
import { escapeHtml, renderStatusBadge } from './dashboard.js';
import { normalizeThaiProvince, parseLocationParts, parseKwNumber } from './parser.js';
import { saveRecordsBatch } from './api.js';

const COMPARE_PAGE_SIZE = 10;

let getLumosRecordsFn = () => [];
let onDataChangedFn = async () => {};
let showToastFn = () => {};

let lastPeaFileName = '';
let peaRows = [];
let comparisonResult = null; // { matched: [], missingInLumos: [], onlyInLumosAll: [], onlyInLumosSameProv: [], peaProvinces: Set }
let activeSubTab = 'missing'; // 'missing' | 'matched' | 'onlyLumos'
let currentPage = 1;

export function initCompareModule({ getLumosRecords, onDataChanged, showToast }) {
  getLumosRecordsFn = getLumosRecords;
  onDataChangedFn = onDataChanged || (async () => {});
  showToastFn = showToast;

  const dropzone = document.getElementById('peaDropzone');
  const fileInput = document.getElementById('peaFileInput');
  const chooseBtn = document.getElementById('choosePeaFileBtn');

  chooseBtn?.addEventListener('click', (e) => {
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
    if (e.dataTransfer?.files?.[0]) {
      handlePeaFile(e.dataTransfer.files[0]);
    }
  });

  fileInput?.addEventListener('change', () => {
    if (fileInput.files?.[0]) {
      handlePeaFile(fileInput.files[0]);
      fileInput.value = '';
    }
  });

  // Sub-tabs
  document.querySelectorAll('.compare-tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      activeSubTab = btn.dataset.tab;
      currentPage = 1;
      document.querySelectorAll('.compare-tab-btn').forEach((b) => {
        b.classList.toggle('active', b.dataset.tab === activeSubTab);
      });
      renderCompareTable();
    });
  });

  // Filters
  document.getElementById('compareSearchInput')?.addEventListener('input', () => {
    currentPage = 1;
    renderCompareTable();
  });
  document.getElementById('compareProvinceFilter')?.addEventListener('change', () => {
    currentPage = 1;
    renderCompareTable();
  });
  document.getElementById('compareSameProvOnly')?.addEventListener('change', () => {
    currentPage = 1;
    updateCompareKpis();
    renderCompareTable();
  });

  // Export report & Sync-to-Sheet buttons
  document.getElementById('exportCompareExcelBtn')?.addEventListener('click', exportComparisonExcel);
  document.getElementById('syncMatchedPeaBtn')?.addEventListener('click', handleSyncMatchedFromPea);
  document.getElementById('importMissingPeaBtn')?.addEventListener('click', handleImportMissingFromPea);
}

/**
 * Re-run comparison if Lumos records were refreshed while a PEA file is already loaded
 */
export function refreshComparisonIfLoaded() {
  if (peaRows.length > 0) {
    runComparison();
  }
}

async function handlePeaFile(file) {
  if (!window.XLSX) {
    showToastFn('ไม่สามารถโหลดไลบรารี SheetJS ได้ กรุณาตรวจสอบอินเทอร์เน็ต', 'error');
    return;
  }

  try {
    const buffer = await file.arrayBuffer();
    const wb = window.XLSX.read(buffer, { type: 'array' });
    const firstSheetName = wb.SheetNames[0];
    const sheet = wb.Sheets[firstSheetName];
    const jsonRows = window.XLSX.utils.sheet_to_json(sheet, { defval: '', raw: false });

    if (!jsonRows.length) {
      showToastFn('ไม่พบข้อมูลในไฟล์ Excel ที่อัปโหลด', 'warning');
      return;
    }

    lastPeaFileName = file.name;
    peaRows = jsonRows.map((row, idx) => normalizePeaRow(row, idx + 2)).filter((r) => r.fullName || r.regId);

    if (!peaRows.length) {
      showToastFn('ไม่พบคอลัมน์ "ชื่อ-นามสกุล" ในไฟล์ Excel กรุณาตรวจสอบรูปแบบไฟล์', 'error');
      return;
    }

    runComparison();
    showToastFn(`โหลดไฟล์การไฟฟ้า "${file.name}" สำเร็จ (${peaRows.length.toLocaleString('th-TH')} รายการ)`, 'success');
  } catch (err) {
    showToastFn(`อ่านไฟล์ Excel ไม่สำเร็จ: ${err.message}`, 'error');
  }
}

/**
 * Maps PEA Excel columns flexibly (handles exact PEA headers and minor variations)
 */
export function normalizePeaRow(row, rowNum = 0) {
  const pick = (candidates) => {
    const keys = Object.keys(row);
    for (const cand of candidates) {
      if (row[cand] !== undefined && String(row[cand]).trim() !== '') {
        return String(row[cand]).trim();
      }
    }
    for (const k of keys) {
      const kClean = k.replace(/\s+/g, '');
      for (const cand of candidates) {
        if (kClean.includes(cand.replace(/\s+/g, '')) && String(row[k]).trim() !== '') {
          return String(row[k]).trim();
        }
      }
    }
    return '';
  };

  const fullName = pick(['ชื่อ-นามสกุล', 'ชื่อนามสกุล', 'ชื่อผู้ลงทะเบียน', 'ชื่อ']);
  const phoneRaw = pick(['เบอร์โทรศัพท์', 'เบอร์โทร', 'โทรศัพท์']);
  const email = pick(['อีเมล', 'Email', 'E-mail']);
  const provinceRaw = pick(['จังหวัด (ของสำนักงาน)', 'จังหวัด']);
  const province = normalizeThaiProvince(provinceRaw) || provinceRaw;

  return {
    _rowNum: rowNum,
    regId: pick(['เลขที่ลงทะเบียน', 'รหัสลงทะเบียน']),
    peaStatus: pick(['สถานะ']),
    channel: pick(['ช่องทาง']),
    regDate: pick(['วันลงทะเบียน']),
    fullName,
    phone: formatDigitsPhone(phoneRaw),
    phoneDigits: digitsOnly(phoneRaw),
    email: email.toLowerCase(),
    caNumber: pick(['หมายเลขผู้ใช้ไฟ (CA)', 'หมายเลขผู้ใช้ไฟ', 'CA']),
    address: pick(['ที่อยู่ติดตั้ง', 'ที่อยู่']),
    region: pick(['เขต']),
    province,
    peaOffice: pick(['การไฟฟ้าที่ดูแลพื้นที่', 'การไฟฟ้า']),
    installArea: pick(['พื้นที่ติดตั้ง']),
    roofType: pick(['ลักษณะหลังคา']),
    sizeKw: pick(['ขนาดที่ต้องการ (kW)', 'ขนาดที่ต้องการ', 'ขนาด']),
    excessPower: pick(['ขายไฟส่วนเกิน']),
    payment: pick(['การชำระเงิน']),
    loanBank: pick(['ธนาคารที่ขอสินเชื่อ']),
    provider: pick(['ชื่อผู้ให้บริการที่เลือก', 'ผู้ให้บริการ']),
    _normName: normalizeThaiPersonName(fullName)
  };
}

/**
 * Pure comparison engine (exported for automated unit testing too!)
 */
export function comparePeaWithLumos(peaList, lumosList) {
  // Filter valid Lumos records (skip blank placeholders)
  const validLumos = (lumosList || [])
    .filter((r) => String(r.fullName || '').trim() || String(r.phone || '').trim() || /^CB-/i.test(String(r.requestId || '').trim()))
    .map((r, idx) => ({
      ...r,
      _idx: idx,
      _normName: normalizeThaiPersonName(r.fullName),
      _phoneDigits: digitsOnly(r.phone),
      _email: String(r.phone || '').includes('@') ? String(r.phone).trim().toLowerCase() : '',
      _normProv: normalizeThaiProvince(r.province)
    }));

  const usedLumosIdx = new Set();
  const matched = [];
  const missingInLumos = [];
  const peaProvinces = new Set();

  // Build quick lookup maps by normalized name
  const lumosByName = new Map();
  for (const lr of validLumos) {
    if (!lr._normName) continue;
    if (!lumosByName.has(lr._normName)) lumosByName.set(lr._normName, []);
    lumosByName.get(lr._normName).push(lr);
  }

  for (const pea of peaList) {
    if (pea.province) peaProvinces.add(pea.province);

    let found = null;
    let matchType = '';

    // Tier 1: Exact normalized name + matching phone OR email
    const nameCandidates = (lumosByName.get(pea._normName) || []).filter((l) => !usedLumosIdx.has(l._idx));
    if (nameCandidates.length > 0) {
      const exactContact = nameCandidates.find(
        (l) =>
          (pea.phoneDigits && l._phoneDigits && pea.phoneDigits === l._phoneDigits) ||
          (pea.email && l._email && pea.email === l._email)
      );
      if (exactContact) {
        found = exactContact;
        matchType = 'ตรงทั้งชื่อและเบอร์/อีเมล';
      } else {
        // Tier 2: Exact normalized name
        found = nameCandidates[0];
        matchType = 'ชื่อตรงกัน';
      }
    }

    // Tier 3: Fuzzy Thai name (Levenshtein <= 2) + matching phone OR email (handles OCR typos in Thai names)
    if (!found && pea._normName && (pea.phoneDigits || pea.email)) {
      let bestCandidate = null;
      let bestDist = Infinity;

      for (const lr of validLumos) {
        if (usedLumosIdx.has(lr._idx) || !lr._normName) continue;
        const contactMatch =
          (pea.phoneDigits && lr._phoneDigits && pea.phoneDigits === lr._phoneDigits) ||
          (pea.email && lr._email && pea.email === lr._email);
        if (!contactMatch) continue;

        const d = levenshtein(stripToneMarks(pea._normName), stripToneMarks(lr._normName));
        if (d <= 2 && d < bestDist) {
          bestDist = d;
          bestCandidate = lr;
        }
      }

      if (bestCandidate) {
        found = bestCandidate;
        matchType = 'ชื่อใกล้เคียง + เบอร์ตรง (OCR)';
      }
    }

    if (found) {
      usedLumosIdx.add(found._idx);
      matched.push({ pea, lumos: found, matchType });
    } else {
      missingInLumos.push({ pea });
    }
  }

  const onlyInLumosAll = validLumos.filter((l) => !usedLumosIdx.has(l._idx));
  const onlyInLumosSameProv = onlyInLumosAll.filter((l) => peaProvinces.size === 0 || peaProvinces.has(l._normProv));

  return {
    matched,
    missingInLumos,
    onlyInLumosAll,
    onlyInLumosSameProv,
    peaProvinces
  };
}

function runComparison() {
  const lumosRecords = getLumosRecordsFn();
  comparisonResult = comparePeaWithLumos(peaRows, lumosRecords);
  currentPage = 1;

  document.getElementById('compareResultsSection').hidden = false;
  document.getElementById('compareFileNameLabel').textContent = `ไฟล์ที่เทียบ: ${lastPeaFileName} (${peaRows.length.toLocaleString('th-TH')} รายการ)`;

  // Populate province filter dropdown
  const provSel = document.getElementById('compareProvinceFilter');
  if (provSel) {
    const allProvs = new Set([...comparisonResult.peaProvinces]);
    comparisonResult.onlyInLumosAll.forEach((l) => {
      if (l._normProv) allProvs.add(l._normProv);
    });
    const sorted = [...allProvs].filter(Boolean).sort((a, b) => a.localeCompare(b, 'th'));
    provSel.innerHTML =
      '<option value="">ทุกจังหวัด</option>' +
      sorted.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
  }

  updateCompareKpis();
  renderCompareTable();
}

function updateCompareKpis() {
  if (!comparisonResult) return;
  const totalPea = peaRows.length;
  const matchedCount = comparisonResult.matched.length;
  const missingCount = comparisonResult.missingInLumos.length;
  const sameProvOnly = document.getElementById('compareSameProvOnly')?.checked ?? true;
  const onlyLumosCount = sameProvOnly
    ? comparisonResult.onlyInLumosSameProv.length
    : comparisonResult.onlyInLumosAll.length;

  const matchPct = totalPea > 0 ? ((matchedCount / totalPea) * 100).toFixed(1) : '0.0';
  const missingPct = totalPea > 0 ? ((missingCount / totalPea) * 100).toFixed(1) : '0.0';

  setText('cmpKpiPeaTotal', totalPea.toLocaleString('th-TH'));
  setText('cmpKpiPeaMeta', `${comparisonResult.peaProvinces.size} จังหวัดในไฟล์การไฟฟ้า`);

  setText('cmpKpiMatched', matchedCount.toLocaleString('th-TH'));
  setText('cmpKpiMatchedPct', `${matchPct}% ของไฟล์การไฟฟ้า`);

  setText('cmpKpiMissing', missingCount.toLocaleString('th-TH'));
  setText('cmpKpiMissingPct', `${missingPct}% ยังไม่พบในระบบ Lumos`);

  setText('cmpKpiOnlyLumos', onlyLumosCount.toLocaleString('th-TH'));
  setText('cmpKpiOnlyLumosMeta', sameProvOnly ? 'เฉพาะจังหวัดในไฟล์นี้' : 'ทุกจังหวัดในระบบ Lumos');

  setText('tabCountMissing', missingCount.toLocaleString('th-TH'));
  setText('tabCountMatched', matchedCount.toLocaleString('th-TH'));
  setText('tabCountOnlyLumos', onlyLumosCount.toLocaleString('th-TH'));

  setText('syncMatchedPeaBtnText', `อัปเดตทับที่ตรงกันด้วยข้อมูล PEA (${matchedCount.toLocaleString('th-TH')})`);
  setText('importMissingPeaBtnText', `นำเข้ารายชื่อที่ขาดเข้าระบบ (${missingCount.toLocaleString('th-TH')})`);

  const syncBtn = document.getElementById('syncMatchedPeaBtn');
  const importBtn = document.getElementById('importMissingPeaBtn');
  if (syncBtn) syncBtn.disabled = matchedCount === 0;
  if (importBtn) importBtn.disabled = missingCount === 0;
}

function getFilteredCompareRows() {
  if (!comparisonResult) return [];
  const q = (document.getElementById('compareSearchInput')?.value || '').trim().toLowerCase();
  const fProv = document.getElementById('compareProvinceFilter')?.value || '';
  const sameProvOnly = document.getElementById('compareSameProvOnly')?.checked ?? true;

  let source = [];
  if (activeSubTab === 'missing') {
    source = comparisonResult.missingInLumos;
  } else if (activeSubTab === 'matched') {
    source = comparisonResult.matched;
  } else {
    source = (sameProvOnly ? comparisonResult.onlyInLumosSameProv : comparisonResult.onlyInLumosAll).map((lumos) => ({
      lumos
    }));
  }

  return source.filter((item) => {
    const prov = item.pea ? item.pea.province : item.lumos?._normProv || item.lumos?.province || '';
    if (fProv && prov !== fProv) return false;
    if (!q) return true;
    const hay = [
      item.pea?.regId,
      item.pea?.fullName,
      item.pea?.phone,
      item.pea?.email,
      item.pea?.caNumber,
      item.pea?.address,
      item.pea?.province,
      item.pea?.peaOffice,
      item.lumos?.requestId,
      item.lumos?.fullName,
      item.lumos?.phone,
      item.lumos?.location,
      item.lumos?.province
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });
}

function renderCompareTable() {
  const thead = document.getElementById('compareTableHead');
  const tbody = document.getElementById('compareTableBody');
  const cardsEl = document.getElementById('compareCardsContainer');
  const countEl = document.getElementById('compareCountText');
  if (!thead || !tbody) return;

  const rows = getFilteredCompareRows();
  const total = rows.length;
  const totalPages = Math.max(1, Math.ceil(total / COMPARE_PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  const startIdx = (currentPage - 1) * COMPARE_PAGE_SIZE;
  const endIdx = Math.min(startIdx + COMPARE_PAGE_SIZE, total);
  const pageRows = rows.slice(startIdx, endIdx);

  if (countEl) {
    countEl.textContent =
      total === 0
        ? 'แสดง 0 รายการ'
        : `แสดง ${(startIdx + 1).toLocaleString('th-TH')}–${endIdx.toLocaleString('th-TH')} จาก ${total.toLocaleString('th-TH')} รายการ`;
  }

  if (activeSubTab === 'missing') {
    thead.innerHTML = `
      <tr>
        <th style="width:13%;">เลขที่ลงทะเบียน / CA</th>
        <th style="width:15%;">ชื่อ-นามสกุล / ติดต่อ</th>
        <th style="width:13%;">จังหวัด / การไฟฟ้า</th>
        <th style="width:24%;">ที่อยู่ติดตั้ง (จาก PEA)</th>
        <th style="width:12%;">ขนาด / หลังคา</th>
        <th style="width:13%;">ขายไฟ / ชำระเงิน</th>
        <th style="width:10%;">วันลงทะเบียน</th>
      </tr>
    `;
    tbody.innerHTML = pageRows.length
      ? pageRows
          .map(
            ({ pea }) => `
            <tr>
              <td>
                <div class="cell-stack">
                  <span class="ref-code">${escapeHtml(pea.regId || '-')}</span>
                  <span class="cell-sub">CA: ${escapeHtml(pea.caNumber || '-')}</span>
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(pea.fullName)}</span>
                  ${renderContactLink(pea.phone || pea.email)}
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(pea.province || '-')}</span>
                  <span class="cell-sub">${escapeHtml(pea.peaOffice || '-')}</span>
                </div>
              </td>
              <td><span class="cell-kv">${escapeHtml(pea.address || '-')}</span></td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(pea.sizeKw ? `${pea.sizeKw} kW` : 'ยังไม่ระบุ')}</span>
                  <span class="cell-sub">${escapeHtml(pea.roofType || '-')}</span>
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-kv">${escapeHtml(pea.excessPower || '-')}</span>
                  <span class="cell-sub">${escapeHtml(pea.payment || '-')}${pea.loanBank ? ` (${escapeHtml(pea.loanBank)})` : ''}</span>
                </div>
              </td>
              <td><span class="cell-sub">${escapeHtml((pea.regDate || '').slice(0, 16))}</span></td>
            </tr>
          `
          )
          .join('')
      : '<tr><td colspan="7" class="empty-cell">ยินดีด้วย! ไม่มีรายชื่อตกหล่นในหมวดนี้</td></tr>';

    if (cardsEl) {
      cardsEl.innerHTML = pageRows.length
        ? pageRows
            .map(
              ({ pea }) => `
              <div class="reg-card">
                <div class="reg-card-top">
                  <div>
                    <div class="ref-code">PEA: ${escapeHtml(pea.regId || '-')}</div>
                    <div class="reg-card-name">${escapeHtml(pea.fullName)}</div>
                  </div>
                  <span class="badge badge-red">ขาดจากระบบ</span>
                </div>
                ${renderCardContact(pea.phone || pea.email)}
                <div class="reg-card-grid">
                  <div class="reg-card-field"><span class="reg-card-label">จังหวัด / การไฟฟ้า</span><span class="reg-card-val">${escapeHtml(pea.province || '-')} · ${escapeHtml(pea.peaOffice || '-')}</span></div>
                  <div class="reg-card-field"><span class="reg-card-label">ขนาด / หลังคา</span><span class="reg-card-val"><strong>${escapeHtml(pea.sizeKw ? `${pea.sizeKw} kW` : '-')}</strong> · ${escapeHtml(pea.roofType || '-')}</span></div>
                  <div class="reg-card-field full"><span class="reg-card-label">ที่อยู่ติดตั้ง (CA: ${escapeHtml(pea.caNumber || '-')})</span><span class="reg-card-val">${escapeHtml(pea.address || '-')}</span></div>
                </div>
              </div>
            `
            )
            .join('')
        : '<div class="empty-cell">ไม่มีรายชื่อตกหล่นในหมวดนี้</div>';
    }
  } else if (activeSubTab === 'matched') {
    thead.innerHTML = `
      <tr>
        <th style="width:14%;">รหัส PEA / Lumos CB</th>
        <th style="width:16%;">ชื่อ (การไฟฟ้า ↔ Lumos)</th>
        <th style="width:13%;">เบอร์ / อีเมล</th>
        <th style="width:14%;">จังหวัด / การไฟฟ้า</th>
        <th style="width:13%;">ขนาด / หลังคา</th>
        <th style="width:15%;">ผลการจับคู่</th>
        <th style="width:15%;">สถานะใน Lumos</th>
      </tr>
    `;
    tbody.innerHTML = pageRows.length
      ? pageRows
          .map(
            ({ pea, lumos, matchType }) => `
            <tr>
              <td>
                <div class="cell-stack">
                  <span class="ref-code">${escapeHtml(lumos.requestId || '-')}</span>
                  <span class="cell-sub">PEA: ${escapeHtml(pea.regId || '-')}</span>
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(pea.fullName)}</span>
                  ${pea.fullName !== lumos.fullName ? `<span class="cell-sub">ในระบบ: ${escapeHtml(lumos.fullName)}</span>` : ''}
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  ${renderContactLink(pea.phone || pea.email)}
                  ${lumos.phone && digitsOnly(lumos.phone) !== pea.phoneDigits ? `<span class="cell-sub">Lumos: ${escapeHtml(lumos.phone)}</span>` : ''}
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(pea.province || lumos.province || '-')}</span>
                  <span class="cell-sub">${escapeHtml(pea.peaOffice || lumos.location || '-')}</span>
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(pea.sizeKw ? `${pea.sizeKw} kW` : lumos.systemSize || '-')}</span>
                  <span class="cell-sub">${escapeHtml(pea.roofType || lumos.installType || '-')}</span>
                </div>
              </td>
              <td><span class="badge ${matchType.includes('ทั้งชื่อ') ? 'badge-green' : 'badge-blue'}">${escapeHtml(matchType)}</span></td>
              <td>${renderStatusBadge(lumos.status)}</td>
            </tr>
          `
          )
          .join('')
      : '<tr><td colspan="7" class="empty-cell">ไม่พบรายการที่ตรงกัน</td></tr>';

    if (cardsEl) {
      cardsEl.innerHTML = pageRows.length
        ? pageRows
            .map(
              ({ pea, lumos, matchType }) => `
              <div class="reg-card">
                <div class="reg-card-top">
                  <div>
                    <div class="ref-code">${escapeHtml(lumos.requestId)} · PEA ${escapeHtml(pea.regId)}</div>
                    <div class="reg-card-name">${escapeHtml(pea.fullName)}</div>
                  </div>
                  ${renderStatusBadge(lumos.status)}
                </div>
                ${renderCardContact(pea.phone || lumos.phone)}
                <div class="reg-card-grid">
                  <div class="reg-card-field"><span class="reg-card-label">ผลการจับคู่</span><span class="reg-card-val">${escapeHtml(matchType)}</span></div>
                  <div class="reg-card-field"><span class="reg-card-label">จังหวัด / การไฟฟ้า</span><span class="reg-card-val">${escapeHtml(pea.province || '-')} · ${escapeHtml(pea.peaOffice || '-')}</span></div>
                </div>
              </div>
            `
            )
            .join('')
        : '<div class="empty-cell">ไม่พบรายการที่ตรงกัน</div>';
    }
  } else {
    thead.innerHTML = `
      <tr>
        <th style="width:15%;">รหัสคำขอ (Lumos)</th>
        <th style="width:17%;">ชื่อ-นามสกุล / ติดต่อ</th>
        <th style="width:16%;">จังหวัด / พื้นที่ติดตั้ง</th>
        <th style="width:14%;">ขนาด / รูปแบบ</th>
        <th style="width:14%;">ขายไฟ / สินเชื่อ</th>
        <th style="width:12%;">สถานะ</th>
        <th style="width:12%;">ยืนยันติดต่อภายใน</th>
      </tr>
    `;
    tbody.innerHTML = pageRows.length
      ? pageRows
          .map(
            ({ lumos }) => `
            <tr>
              <td><span class="ref-code">${escapeHtml(lumos.requestId || '-')}</span></td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(lumos.fullName || '-')}</span>
                  ${renderContactLink(lumos.phone)}
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(lumos.province || '-')}</span>
                  <span class="cell-sub">${escapeHtml(lumos.location || '-')}</span>
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-primary">${escapeHtml(lumos.systemSize || '-')}</span>
                  <span class="cell-sub">${escapeHtml(lumos.installType || '-')}</span>
                </div>
              </td>
              <td>
                <div class="cell-stack">
                  <span class="cell-kv">${escapeHtml(lumos.excessPower || '-')}</span>
                  <span class="cell-sub">${escapeHtml(lumos.bankLoan || '-')}</span>
                </div>
              </td>
              <td>${renderStatusBadge(lumos.status)}</td>
              <td><span class="cell-sub">${escapeHtml(lumos.confirmDeadline || '-')}</span></td>
            </tr>
          `
          )
          .join('')
      : '<tr><td colspan="7" class="empty-cell">ไม่พบรายการที่มีเฉพาะในระบบ Lumos</td></tr>';

    if (cardsEl) {
      cardsEl.innerHTML = pageRows.length
        ? pageRows
            .map(
              ({ lumos }) => `
              <div class="reg-card">
                <div class="reg-card-top">
                  <div>
                    <div class="ref-code">${escapeHtml(lumos.requestId)}</div>
                    <div class="reg-card-name">${escapeHtml(lumos.fullName || '-')}</div>
                  </div>
                  ${renderStatusBadge(lumos.status)}
                </div>
                ${renderCardContact(lumos.phone)}
                <div class="reg-card-grid">
                  <div class="reg-card-field"><span class="reg-card-label">พื้นที่ติดตั้ง</span><span class="reg-card-val">${escapeHtml(lumos.location || lumos.province || '-')}</span></div>
                  <div class="reg-card-field"><span class="reg-card-label">ขนาด / รูปแบบ</span><span class="reg-card-val">${escapeHtml(lumos.systemSize || '-')} · ${escapeHtml(lumos.installType || '-')}</span></div>
                </div>
              </div>
            `
            )
            .join('')
        : '<div class="empty-cell">ไม่พบรายการ</div>';
    }
  }

  if (cardsEl && window.lucide) {
    window.lucide.createIcons({ nodes: [cardsEl] });
  }

  renderComparePagination(total, totalPages);
}

function renderComparePagination(total, totalPages) {
  const bar = document.getElementById('comparePaginationBar');
  const info = document.getElementById('comparePaginationInfo');
  const controls = document.getElementById('comparePaginationControls');
  if (!bar || !info || !controls) return;

  if (total <= COMPARE_PAGE_SIZE) {
    bar.hidden = true;
    info.textContent = '';
    controls.innerHTML = '';
    return;
  }

  bar.hidden = false;
  info.textContent = `หน้า ${currentPage} จาก ${totalPages} (แสดงหน้าละ ${COMPARE_PAGE_SIZE} รายการ)`;

  let html = `<button type="button" class="page-btn" data-cpage="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>← ก่อนหน้า</button>`;
  const pages = buildPageNums(currentPage, totalPages);
  for (const p of pages) {
    if (p === '...') {
      html += '<span class="page-ellipsis">...</span>';
    } else {
      html += `<button type="button" class="page-btn ${p === currentPage ? 'active' : ''}" data-cpage="${p}">${p}</button>`;
    }
  }
  html += `<button type="button" class="page-btn" data-cpage="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''}>หน้าถัดไป →</button>`;
  controls.innerHTML = html;

  controls.querySelectorAll('button[data-cpage]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const t = Number(btn.dataset.cpage);
      if (t >= 1 && t <= totalPages && t !== currentPage) {
        currentPage = t;
        renderCompareTable();
      }
    });
  });
}

/**
 * Merge authoritative PEA Excel fields onto an existing matched Lumos record,
 * preserving Lumos-specific fields (requestId CB-..., status, callbackTime, confirmDeadline, viewableUntil, interestConfirmedDate).
 */
export function buildMergedRecordFromPea(pea, lumos) {
  const { district, province: addrProv } = parseLocationParts(pea.address);
  const province = pea.province || addrProv || lumos.province || '';
  const finalDistrict = district || lumos.district || '';
  const compactLoc = finalDistrict && province
    ? `${province.includes('กรุงเทพ') ? 'เขต' : 'อ.'}${finalDistrict} จ.${province}`
    : (lumos.location || pea.address || '');

  const installType = formatPeaInstallType(pea.installArea, pea.roofType) || lumos.installType || '';
  const kwNum = parseKwNumber(pea.sizeKw);
  const systemSize = kwNum > 0 ? `${kwNum} kW` : (lumos.systemSize || 'ยังไม่ระบุ');
  const bankLoan = formatPeaBankLoan(pea.payment, pea.loanBank) || lumos.bankLoan || '';

  return {
    requestId: lumos.requestId,
    status: lumos.status || pea.peaStatus || '',
    fullName: pea.fullName || lumos.fullName || '',
    phone: pea.phone || pea.email || lumos.phone || '',
    location: compactLoc,
    district: finalDistrict,
    province,
    installType,
    systemSize,
    systemSizeKw: kwNum > 0 ? kwNum : (Number(lumos.systemSizeKw) || 0),
    excessPower: pea.excessPower || lumos.excessPower || '',
    bankLoan,
    callbackTime: lumos.callbackTime || 'ยังไม่ระบุ',
    confirmDeadline: lumos.confirmDeadline || '',
    viewableUntil: lumos.viewableUntil || '',
    interestConfirmedDate: lumos.interestConfirmedDate || '',
    provider: lumos.provider || 'บริษัท ลูมอส โซลาร์ จำกัด (P00777)',
    sourceFile: lumos.sourceFile || `PEA Sync: ${lastPeaFileName}`
  };
}

/**
 * Convert a missing PEA Excel row into a new Lumos record (keyed by PEA-<regId>)
 */
export function buildNewRecordFromPea(pea, fileName = '') {
  const { district, province: addrProv } = parseLocationParts(pea.address);
  const province = pea.province || addrProv || '';
  const compactLoc = district && province
    ? `${province.includes('กรุงเทพ') ? 'เขต' : 'อ.'}${district} จ.${province}`
    : (pea.address || '');

  const kwNum = parseKwNumber(pea.sizeKw);
  const regKey = pea.regId ? `PEA-${pea.regId}` : `PEA-${Date.now()}-${pea._rowNum}`;

  return {
    requestId: regKey,
    status: pea.peaStatus || 'ได้รับสิทธิ์ (PEA)',
    fullName: pea.fullName || '',
    phone: pea.phone || pea.email || '',
    location: compactLoc,
    district: district || '',
    province,
    installType: formatPeaInstallType(pea.installArea, pea.roofType),
    systemSize: kwNum > 0 ? `${kwNum} kW` : 'ยังไม่ระบุ',
    systemSizeKw: kwNum,
    excessPower: pea.excessPower || '',
    bankLoan: formatPeaBankLoan(pea.payment, pea.loanBank),
    callbackTime: 'ยังไม่ระบุ',
    confirmDeadline: '',
    viewableUntil: '',
    interestConfirmedDate: '',
    provider: 'บริษัท ลูมอส โซลาร์ จำกัด (P00777)',
    sourceFile: `PEA Excel: ${fileName || lastPeaFileName}`
  };
}

function formatPeaInstallType(area, roof) {
  const a = String(area || '').trim();
  const r = String(roof || '')
    .replace(/\s*\(Metal Sheet\)/i, '')
    .trim();
  if (a && r) return `${a} · ${r}`;
  return a || r || '';
}

function formatPeaBankLoan(payment, bank) {
  const p = String(payment || '').trim();
  const b = String(bank || '').trim();
  if (p.includes('ขอสินเชื่อ')) {
    return b ? `ขอสินเชื่อ · ${b}` : 'ขอสินเชื่อ';
  }
  if (p === 'จ่ายเอง') return 'ไม่ขอสินเชื่อ';
  return p || '';
}

async function saveInChunks(records, duplicateMode, onChunkProgress = () => {}) {
  const CHUNK_SIZE = 120;
  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  for (let i = 0; i < records.length; i += CHUNK_SIZE) {
    const chunk = records.slice(i, i + CHUNK_SIZE);
    onChunkProgress(Math.min(i + chunk.length, records.length), records.length);
    const res = await saveRecordsBatch(chunk, duplicateMode);
    inserted += res.inserted || 0;
    updated += res.updated || 0;
    skipped += res.skipped || 0;
  }

  return { inserted, updated, skipped };
}

async function handleSyncMatchedFromPea() {
  if (!comparisonResult || comparisonResult.matched.length === 0) return;

  const count = comparisonResult.matched.length;
  const ok = confirm(
    `ยืนยันอัปเดตทับข้อมูลเดิมใน Google Sheet จำนวน ${count.toLocaleString('th-TH')} รายการ ด้วยข้อมูลทางการจากไฟล์การไฟฟ้า?\n\n` +
      `• อัปเดต: ชื่อ-นามสกุล, เบอร์/อีเมล, พื้นที่/จังหวัด, รูปแบบหลังคา, ขนาด kW, ขายไฟ, สินเชื่อ\n` +
      `• คงค่าเดิมไว้: รหัสคำขอ (CB-...), สถานะการติดต่อ, ช่วงเวลาสะดวก, กำหนดติดต่อ`
  );
  if (!ok) return;

  const btn = document.getElementById('syncMatchedPeaBtn');
  if (btn) btn.disabled = true;

  try {
    const mergedRecords = comparisonResult.matched.map(({ pea, lumos }) => buildMergedRecordFromPea(pea, lumos));
    const res = await saveInChunks(mergedRecords, 'overwrite', (done, total) => {
      setText('syncMatchedPeaBtnText', `กำลังอัปเดต ${done}/${total}...`);
    });
    showToastFn(`อัปเดตข้อมูลจากไฟล์การไฟฟ้าสำเร็จ! (อัปเดตทับ ${res.updated.toLocaleString('th-TH')} รายการ)`, 'success');
    await onDataChangedFn();
  } catch (err) {
    showToastFn(`อัปเดตไม่สำเร็จ: ${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
    updateCompareKpis();
  }
}

async function handleImportMissingFromPea() {
  if (!comparisonResult || comparisonResult.missingInLumos.length === 0) return;

  const count = comparisonResult.missingInLumos.length;
  const ok = confirm(
    `ยืนยันนำเข้ารายชื่อที่ขาดจากไฟล์การไฟฟ้าจำนวน ${count.toLocaleString('th-TH')} รายการ เพิ่มลงใน Google Sheet ของ Lumos?\n\n` +
      `• ระบบจะสร้างรหัสอ้างอิงเป็น PEA-<เลขที่ลงทะเบียน> เพื่อไม่ให้ซ้ำกัน`
  );
  if (!ok) return;

  const btn = document.getElementById('importMissingPeaBtn');
  if (btn) btn.disabled = true;

  try {
    const newRecords = comparisonResult.missingInLumos.map(({ pea }) => buildNewRecordFromPea(pea, lastPeaFileName));
    const res = await saveInChunks(newRecords, 'skip', (done, total) => {
      setText('importMissingPeaBtnText', `กำลังนำเข้า ${done}/${total}...`);
    });
    showToastFn(
      `นำเข้ารายชื่อจากการไฟฟ้าสำเร็จ! เพิ่มใหม่ ${res.inserted.toLocaleString('th-TH')} รายการ${res.skipped ? `, ข้ามซ้ำ ${res.skipped}` : ''}`,
      'success'
    );
    await onDataChangedFn();
  } catch (err) {
    showToastFn(`นำเข้าไม่สำเร็จ: ${err.message}`, 'error');
  } finally {
    if (btn) btn.disabled = false;
    updateCompareKpis();
  }
}

function exportComparisonExcel() {
  if (!comparisonResult || !window.XLSX) {
    showToastFn('กรุณาอัปโหลดไฟล์การไฟฟ้าก่อนส่งออกรายงาน', 'warning');
    return;
  }

  const sameProvOnly = document.getElementById('compareSameProvOnly')?.checked ?? true;
  const onlyLumosList = sameProvOnly ? comparisonResult.onlyInLumosSameProv : comparisonResult.onlyInLumosAll;
  const totalPea = peaRows.length;
  const matchPct = totalPea > 0 ? ((comparisonResult.matched.length / totalPea) * 100).toFixed(1) + '%' : '0%';

  const wb = window.XLSX.utils.book_new();

  // Sheet 1: Summary
  const summaryRows = [
    { 'หัวข้อ': 'ชื่อไฟล์การไฟฟ้า', 'จำนวน / รายละเอียด': lastPeaFileName },
    { 'หัวข้อ': 'รายชื่อในไฟล์การไฟฟ้าทั้งหมด (ราย)', 'จำนวน / รายละเอียด': totalPea },
    { 'หัวข้อ': 'ตรงกันในระบบ Lumos (ราย)', 'จำนวน / รายละเอียด': comparisonResult.matched.length },
    { 'หัวข้อ': 'อัตราการตรงกัน (%)', 'จำนวน / รายละเอียด': matchPct },
    { 'หัวข้อ': 'ขาดจากระบบ Lumos (ยังไม่มีข้อมูล)', 'จำนวน / รายละเอียด': comparisonResult.missingInLumos.length },
    { 'หัวข้อ': `มีเฉพาะในระบบ Lumos (${sameProvOnly ? 'เฉพาะจังหวัดในไฟล์นี้' : 'ทุกจังหวัด'})`, 'จำนวน / รายละเอียด': onlyLumosList.length },
    { 'หัวข้อ': 'วันที่เทียบข้อมูล', 'จำนวน / รายละเอียด': new Date().toLocaleString('th-TH') }
  ];
  const wsSummary = window.XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 42 }, { wch: 30 }];
  window.XLSX.utils.book_append_sheet(wb, wsSummary, 'สรุปผลการเทียบ');

  // Sheet 2: Missing in Lumos
  const missingRows = comparisonResult.missingInLumos.map(({ pea }, i) => ({
    'ลำดับ': i + 1,
    'เลขที่ลงทะเบียน (PEA)': pea.regId,
    'ชื่อ-นามสกุล': pea.fullName,
    'เบอร์โทรศัพท์': pea.phone,
    'อีเมล': pea.email,
    'หมายเลขผู้ใช้ไฟ (CA)': pea.caNumber,
    'จังหวัด': pea.province,
    'การไฟฟ้าที่ดูแลพื้นที่': pea.peaOffice,
    'ที่อยู่ติดตั้ง': pea.address,
    'ขนาด (kW)': pea.sizeKw,
    'ลักษณะหลังคา': pea.roofType,
    'ขายไฟส่วนเกิน': pea.excessPower,
    'การชำระเงิน': pea.payment,
    'ธนาคารที่ขอสินเชื่อ': pea.loanBank,
    'วันลงทะเบียน': pea.regDate
  }));
  const wsMissing = window.XLSX.utils.json_to_sheet(missingRows.length ? missingRows : [{ 'หมายเหตุ': 'ไม่มีรายชื่อตกหล่น' }]);
  wsMissing['!cols'] = [{ wch: 7 }, { wch: 16 }, { wch: 24 }, { wch: 15 }, { wch: 22 }, { wch: 16 }, { wch: 15 }, { wch: 24 }, { wch: 42 }, { wch: 10 }, { wch: 20 }, { wch: 12 }, { wch: 12 }, { wch: 16 }, { wch: 20 }];
  window.XLSX.utils.book_append_sheet(wb, wsMissing, 'ขาดจากระบบ_Lumos');

  // Sheet 3: Matched
  const matchedRows = comparisonResult.matched.map(({ pea, lumos, matchType }, i) => ({
    'ลำดับ': i + 1,
    'ผลการจับคู่': matchType,
    'รหัสคำขอ Lumos': lumos.requestId,
    'สถานะใน Lumos': lumos.status,
    'เลขที่ลงทะเบียน PEA': pea.regId,
    'ชื่อ-นามสกุล (PEA)': pea.fullName,
    'ชื่อ-นามสกุล (Lumos)': lumos.fullName,
    'เบอร์โทร (PEA)': pea.phone,
    'เบอร์โทร (Lumos)': lumos.phone,
    'หมายเลขผู้ใช้ไฟ (CA)': pea.caNumber,
    'จังหวัด': pea.province,
    'การไฟฟ้าที่ดูแลพื้นที่': pea.peaOffice,
    'ที่อยู่ติดตั้ง (PEA)': pea.address,
    'ขนาด (kW)': pea.sizeKw || lumos.systemSize
  }));
  const wsMatched = window.XLSX.utils.json_to_sheet(matchedRows.length ? matchedRows : [{ 'หมายเหตุ': 'ไม่พบรายการที่ตรงกัน' }]);
  wsMatched['!cols'] = [{ wch: 7 }, { wch: 24 }, { wch: 18 }, { wch: 14 }, { wch: 16 }, { wch: 22 }, { wch: 22 }, { wch: 15 }, { wch: 15 }, { wch: 16 }, { wch: 15 }, { wch: 24 }, { wch: 40 }, { wch: 10 }];
  window.XLSX.utils.book_append_sheet(wb, wsMatched, 'ตรงกันแล้ว');

  // Sheet 4: Only in Lumos
  const onlyRows = onlyLumosList.map((l, i) => ({
    'ลำดับ': i + 1,
    'รหัสคำขอ Lumos': l.requestId,
    'สถานะ': l.status,
    'ชื่อ-นามสกุล': l.fullName,
    'เบอร์โทรศัพท์': l.phone,
    'จังหวัด': l.province,
    'พื้นที่ติดตั้ง': l.location,
    'ขนาดระบบ': l.systemSize,
    'รูปแบบการติดตั้ง': l.installType,
    'ยืนยันติดต่อภายใน': l.confirmDeadline
  }));
  const wsOnly = window.XLSX.utils.json_to_sheet(onlyRows.length ? onlyRows : [{ 'หมายเหตุ': 'ไม่มีรายการ' }]);
  wsOnly['!cols'] = [{ wch: 7 }, { wch: 18 }, { wch: 14 }, { wch: 24 }, { wch: 15 }, { wch: 15 }, { wch: 24 }, { wch: 12 }, { wch: 22 }, { wch: 22 }];
  window.XLSX.utils.book_append_sheet(wb, wsOnly, 'มีเฉพาะใน_Lumos');

  const dateTag = new Date().toISOString().slice(0, 10);
  window.XLSX.writeFile(wb, `รายงานเทียบการไฟฟ้า_Lumos_${dateTag}.xlsx`);
  showToastFn('ส่งออกรายงานผลการเทียบเป็น Excel เรียบร้อยแล้ว', 'success');
}

/* Helpers */
export function normalizeThaiPersonName(name) {
  return String(name || '')
    .replace(/\u200B|\uFEFF/g, '')
    .replace(/\u0E4D\u0E32/g, 'ำ')
    .replace(/^(?:ว่าที่\s*ร\.?ต\.?|นางสาว|น\.ส\.|นาย|นาง|ด\.ช\.|ด\.ญ\.|คุณ|ร\.ต\.ต\.|จ\.ส\.อ\.|พ\.ต\.ท\.|ดร\.)\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function stripToneMarks(s) {
  return String(s || '').replace(/[\u0E48-\u0E4C]/g, '');
}

function digitsOnly(val) {
  let d = String(val || '').replace(/\D/g, '');
  if (d.startsWith('66') && d.length >= 10) d = '0' + d.slice(2);
  return d;
}

function formatDigitsPhone(val) {
  const d = digitsOnly(val);
  if (d.length === 10) return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 9) return `${d.slice(0, 2)}-${d.slice(2, 5)}-${d.slice(5)}`;
  return String(val || '').trim();
}

function levenshtein(a, b) {
  const m = a.length;
  const n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[m][n];
}

function renderContactLink(contact) {
  if (!contact) return '<span class="cell-sub">-</span>';
  const href = contact.includes('@') ? `mailto:${escapeHtml(contact)}` : `tel:${escapeHtml(contact)}`;
  return `<a class="phone-link" href="${href}">${escapeHtml(contact)}</a>`;
}

function renderCardContact(contact) {
  if (!contact) return '';
  const isMail = contact.includes('@');
  return `<a class="reg-card-contact" href="${isMail ? 'mailto:' : 'tel:'}${escapeHtml(contact)}"><i data-lucide="${isMail ? 'mail' : 'phone'}"></i><span>${escapeHtml(contact)}</span></a>`;
}

function buildPageNums(current, total) {
  if (total <= 7) return Array.from({ length: total }, (_, i) => i + 1);
  const pages = [1];
  if (current > 3) pages.push('...');
  for (let i = Math.max(2, current - 1); i <= Math.min(total - 1, current + 1); i++) pages.push(i);
  if (current < total - 2) pages.push('...');
  pages.push(total);
  return pages;
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}
