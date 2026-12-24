/**
 * Registrants Table, Filters, Edit/Delete, and Excel (.xlsx) Export via SheetJS
 */
import { renderStatusBadge, escapeHtml } from './dashboard.js';
import { parseLocationParts, parseKwNumber } from './parser.js';

let allRecordsRef = [];
let filteredRecordsRef = [];
let currentPage = 1;
const PAGE_SIZE = 10;
let onEditCallback = null;
let onDeleteCallback = null;

export function initTableModule({ onEdit, onDelete }) {
  onEditCallback = onEdit;
  onDeleteCallback = onDelete;

  const filterIds = ['searchInput', 'filterStatus', 'filterProvince', 'filterExcessPower', 'filterBankLoan'];
  filterIds.forEach((id) => {
    const el = document.getElementById(id);
    if (el) {
      el.addEventListener(id === 'searchInput' ? 'input' : 'change', () => applyFiltersAndRender());
    }
  });

  document.getElementById('resetFiltersBtn')?.addEventListener('click', () => {
    document.getElementById('searchInput').value = '';
    document.getElementById('filterStatus').value = '';
    document.getElementById('filterProvince').value = '';
    document.getElementById('filterExcessPower').value = '';
    document.getElementById('filterBankLoan').value = '';
    applyFiltersAndRender();
  });

  document.getElementById('exportFilteredExcelBtn')?.addEventListener('click', () => {
    exportToExcel(filteredRecordsRef, 'lumos_solar_filtered');
  });

  document.getElementById('exportAllExcelBtn')?.addEventListener('click', () => {
    exportToExcel(allRecordsRef, 'lumos_solar_all');
  });

  // Edit Modal handlers
  const editModal = document.getElementById('editModal');
  const closeEdit = () => {
    editModal.hidden = true;
  };
  document.getElementById('closeEditModal')?.addEventListener('click', closeEdit);
  document.getElementById('cancelEditBtn')?.addEventListener('click', closeEdit);

  document.getElementById('editRecordForm')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const location = document.getElementById('edit_location').value.trim();
    const { district, province } = parseLocationParts(location);
    const systemSize = document.getElementById('edit_systemSize').value.trim();

    const updated = {
      requestId: document.getElementById('edit_requestId').value.trim(),
      status: document.getElementById('edit_status').value.trim(),
      fullName: document.getElementById('edit_fullName').value.trim(),
      phone: document.getElementById('edit_phone').value.trim(),
      location,
      district,
      province,
      installType: document.getElementById('edit_installType').value.trim(),
      systemSize,
      systemSizeKw: parseKwNumber(systemSize),
      excessPower: document.getElementById('edit_excessPower').value.trim(),
      bankLoan: document.getElementById('edit_bankLoan').value.trim(),
      callbackTime: document.getElementById('edit_callbackTime').value.trim(),
      confirmDeadline: document.getElementById('edit_confirmDeadline').value.trim(),
      viewableUntil: document.getElementById('edit_viewableUntil').value.trim(),
      interestConfirmedDate: document.getElementById('edit_interestConfirmedDate').value.trim(),
      provider: document.getElementById('edit_provider').value.trim()
    };

    const existing = allRecordsRef.find((r) => r.requestId === updated.requestId);
    if (existing) {
      updated.sourceFile = existing.sourceFile || '';
    }

    if (onEditCallback) {
      await onEditCallback(updated);
    }
    closeEdit();
  });
}

export function setTableRecords(records = []) {
  allRecordsRef = records;
  populateDynamicFilterOptions(records);
  applyFiltersAndRender();
}

export function getFilteredRecords() {
  return filteredRecordsRef;
}

function populateDynamicFilterOptions(records) {
  const statusSel = document.getElementById('filterStatus');
  const provSel = document.getElementById('filterProvince');
  if (!statusSel || !provSel) return;

  const curStatus = statusSel.value;
  const curProv = provSel.value;

  const statuses = [...new Set(records.map((r) => r.status).filter(Boolean))].sort();
  const provinces = [...new Set(records.map((r) => r.province).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b, 'th')
  );

  statusSel.innerHTML =
    '<option value="">ทุกสถานะ</option>' +
    statuses.map((s) => `<option value="${escapeHtml(s)}">${escapeHtml(s)}</option>`).join('');
  statusSel.value = curStatus;

  provSel.innerHTML =
    '<option value="">ทุกจังหวัด</option>' +
    provinces.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
  provSel.value = curProv;
}

function applyFiltersAndRender(resetPage = true) {
  if (resetPage) currentPage = 1;
  const q = (document.getElementById('searchInput')?.value || '').trim().toLowerCase();
  const fStatus = document.getElementById('filterStatus')?.value || '';
  const fProv = document.getElementById('filterProvince')?.value || '';
  const fExcess = document.getElementById('filterExcessPower')?.value || '';
  const fLoan = document.getElementById('filterBankLoan')?.value || '';

  filteredRecordsRef = allRecordsRef.filter((r) => {
    if (fStatus && r.status !== fStatus) return false;
    if (fProv && r.province !== fProv) return false;
    if (fExcess && r.excessPower !== fExcess) return false;
    if (fLoan && r.bankLoan !== fLoan) return false;
    if (q) {
      const hay = [
        r.requestId,
        r.fullName,
        r.phone,
        r.location,
        r.district,
        r.province,
        r.installType,
        r.systemSize,
        r.provider
      ]
        .join(' ')
        .toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  renderTableRows(filteredRecordsRef);
}

function renderTableRows(rows) {
  const tbody = document.getElementById('registrantsTableBody');
  const cardsEl = document.getElementById('registrantsCardsContainer');
  const countEl = document.getElementById('tableCountText');
  const paginationBar = document.getElementById('paginationBar');
  if (!tbody) return;

  const totalFiltered = rows.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
  if (currentPage > totalPages) currentPage = totalPages;
  if (currentPage < 1) currentPage = 1;

  const startIdx = (currentPage - 1) * PAGE_SIZE;
  const endIdx = Math.min(startIdx + PAGE_SIZE, totalFiltered);
  const pageRows = rows.slice(startIdx, endIdx);

  if (countEl) {
    if (totalFiltered === 0) {
      countEl.textContent = `แสดง 0 จาก ${allRecordsRef.length.toLocaleString('th-TH')} รายการ`;
    } else {
      countEl.textContent = `แสดง ${(startIdx + 1).toLocaleString('th-TH')}–${endIdx.toLocaleString('th-TH')} จาก ${totalFiltered.toLocaleString('th-TH')} รายการ (ทั้งหมดในระบบ ${allRecordsRef.length.toLocaleString('th-TH')} รายการ)`;
    }
  }

  if (!pageRows.length) {
    tbody.innerHTML = '<tr><td colspan="9" class="empty-cell">ไม่พบข้อมูลที่ตรงกับเงื่อนไข</td></tr>';
    if (cardsEl) cardsEl.innerHTML = '<div class="empty-cell">ไม่พบข้อมูลที่ตรงกับเงื่อนไข</div>';
    if (paginationBar) paginationBar.hidden = true;
    return;
  }

  tbody.innerHTML = pageRows
    .map(
      (r) => `
      <tr>
        <td>
          <div class="cell-stack">
            <span class="ref-code">${escapeHtml(r.requestId)}</span>
            <div>${renderStatusBadge(r.status)}</div>
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="cell-primary">${escapeHtml(r.fullName || '-')}</span>
            ${
              r.phone
                ? r.phone.includes('@')
                  ? `<a class="phone-link" href="mailto:${escapeHtml(r.phone)}">${escapeHtml(r.phone)}</a>`
                  : `<a class="phone-link" href="tel:${escapeHtml(r.phone)}">${escapeHtml(r.phone)}</a>`
                : '<span class="cell-sub">-</span>'
            }
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="cell-primary">${escapeHtml(r.province || '-')}</span>
            <span class="cell-sub">${escapeHtml(formatDistrictOnly(r))}</span>
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="cell-primary">${escapeHtml(r.systemSize || '-')}</span>
            <span class="cell-sub">${escapeHtml(r.installType || '-')}</span>
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="cell-kv"><span class="cell-kv-label">ขายไฟ:</span> ${escapeHtml(r.excessPower || '-')}</span>
            <span class="cell-kv"><span class="cell-kv-label">สินเชื่อ:</span> ${escapeHtml(r.bankLoan || '-')}</span>
          </div>
        </td>
        <td>${escapeHtml(r.callbackTime || '-')}</td>
        <td>
          <div class="cell-stack">
            <span class="cell-kv"><span class="cell-kv-label">ติดต่อ:</span> ${escapeHtml(r.confirmDeadline || '-')}</span>
            <span class="cell-kv"><span class="cell-kv-label">ดูได้ถึง:</span> ${escapeHtml(r.viewableUntil || '-')}</span>
          </div>
        </td>
        <td>
          <div class="cell-stack">
            <span class="cell-kv"><span class="cell-kv-label">รับงาน:</span> ${escapeHtml(r.interestConfirmedDate || '-')}</span>
            <span class="cell-sub">${escapeHtml(r.provider || '-')}</span>
          </div>
        </td>
        <td>
          <div class="action-cell">
            <button class="icon-btn" data-action="edit" data-id="${escapeHtml(r.requestId)}" title="แก้ไข">
              <i data-lucide="pencil"></i>
            </button>
            <button class="icon-btn danger" data-action="delete" data-id="${escapeHtml(r.requestId)}" title="ลบ">
              <i data-lucide="trash-2"></i>
            </button>
          </div>
        </td>
      </tr>
    `
    )
    .join('');

  if (cardsEl) {
    cardsEl.innerHTML = pageRows
      .map(
        (r) => `
        <div class="reg-card">
          <div class="reg-card-top">
            <div>
              <div class="ref-code">${escapeHtml(r.requestId)}</div>
              <div class="reg-card-name">${escapeHtml(r.fullName || '-')}</div>
            </div>
            ${renderStatusBadge(r.status)}
          </div>
          ${
            r.phone
              ? `<a class="reg-card-contact" href="${r.phone.includes('@') ? 'mailto:' : 'tel:'}${escapeHtml(r.phone)}"><i data-lucide="${r.phone.includes('@') ? 'mail' : 'phone'}"></i><span>${escapeHtml(r.phone)}</span></a>`
              : ''
          }
          <div class="reg-card-grid">
            <div class="reg-card-field">
              <span class="reg-card-label">พื้นที่ติดตั้ง</span>
              <span class="reg-card-val">${escapeHtml(r.location || r.province || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ขนาด / รูปแบบติดตั้ง</span>
              <span class="reg-card-val"><strong>${escapeHtml(r.systemSize || '-')}</strong> · ${escapeHtml(r.installType || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ขายไฟส่วนเกิน</span>
              <span class="reg-card-val">${escapeHtml(r.excessPower || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">สินเชื่อธนาคาร</span>
              <span class="reg-card-val">${escapeHtml(r.bankLoan || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ช่วงเวลาสะดวก</span>
              <span class="reg-card-val">${escapeHtml(r.callbackTime || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ยืนยันรับงานเมื่อ</span>
              <span class="reg-card-val">${escapeHtml(r.interestConfirmedDate || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ยืนยันติดต่อภายใน</span>
              <span class="reg-card-val">${escapeHtml(r.confirmDeadline || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ดูข้อมูลได้ถึง</span>
              <span class="reg-card-val">${escapeHtml(r.viewableUntil || '-')}</span>
            </div>
          </div>
          <div class="reg-card-footer">
            <span class="reg-card-provider">${escapeHtml(r.provider || '-')}</span>
            <div class="reg-card-actions">
              <button class="btn btn-sm btn-outline" data-action="edit" data-id="${escapeHtml(r.requestId)}">
                <i data-lucide="pencil"></i>
                <span>แก้ไข</span>
              </button>
              <button class="btn btn-sm btn-danger" data-action="delete" data-id="${escapeHtml(r.requestId)}" aria-label="ลบ">
                <i data-lucide="trash-2"></i>
              </button>
            </div>
          </div>
        </div>
      `
      )
      .join('');
  }

  const actionRoots = [tbody, cardsEl].filter(Boolean);
  if (window.lucide) {
    window.lucide.createIcons({ nodes: actionRoots });
  }

  actionRoots.forEach((root) => {
    root.querySelectorAll('button[data-action="edit"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const rec = allRecordsRef.find((r) => r.requestId === btn.dataset.id);
        if (rec) openEditModal(rec);
      });
    });

    root.querySelectorAll('button[data-action="delete"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = btn.dataset.id;
        if (confirm(`ยืนยันการลบข้อมูลรหัส ${id} ออกจากระบบ?`)) {
          if (onDeleteCallback) await onDeleteCallback(id);
        }
      });
    });
  });

  renderPagination(totalFiltered, totalPages);
}

function formatDistrictOnly(r) {
  if (r.district) {
    const isBkk = String(r.province || '').includes('กรุงเทพ') || String(r.location || '').includes('เขต');
    return `${isBkk ? 'เขต' : 'อ.'}${r.district}`;
  }
  const loc = String(r.location || '').trim();
  if (!loc) return '-';
  // Strip trailing "จ.xxx" / "จังหวัดxxx" so province is not repeated
  const cleaned = loc.replace(/\s*(?:จ[.,\s]|จังหวัด)\s*[^\s,]+.*$/, '').trim();
  return cleaned || loc;
}

function renderPagination(totalFiltered, totalPages) {
  const bar = document.getElementById('paginationBar');
  const info = document.getElementById('paginationInfo');
  const controls = document.getElementById('paginationControls');
  if (!bar || !info || !controls) return;

  if (totalFiltered <= PAGE_SIZE) {
    bar.hidden = true;
    info.textContent = '';
    controls.innerHTML = '';
    return;
  }

  bar.hidden = false;
  info.textContent = `หน้า ${currentPage.toLocaleString('th-TH')} จาก ${totalPages.toLocaleString('th-TH')} (แสดงหน้าละ ${PAGE_SIZE} รายการ)`;

  const pages = buildPageNumbers(currentPage, totalPages);
  let html = `<button type="button" class="page-btn" data-page="${currentPage - 1}" ${currentPage === 1 ? 'disabled' : ''}>← ก่อนหน้า</button>`;

  for (const p of pages) {
    if (p === '...') {
      html += '<span class="page-ellipsis">...</span>';
    } else {
      html += `<button type="button" class="page-btn ${p === currentPage ? 'active' : ''}" data-page="${p}">${p}</button>`;
    }
  }

  html += `<button type="button" class="page-btn" data-page="${currentPage + 1}" ${currentPage === totalPages ? 'disabled' : ''}>หน้าถัดไป →</button>`;
  controls.innerHTML = html;

  controls.querySelectorAll('button[data-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = Number(btn.dataset.page);
      if (!isNaN(target) && target >= 1 && target <= totalPages && target !== currentPage) {
        currentPage = target;
        renderTableRows(filteredRecordsRef);
      }
    });
  });
}

function buildPageNumbers(current, total) {
  if (total <= 7) {
    return Array.from({ length: total }, (_, i) => i + 1);
  }
  const pages = [1];
  if (current > 3) pages.push('...');
  const start = Math.max(2, current - 1);
  const end = Math.min(total - 1, current + 1);
  for (let i = start; i <= end; i++) pages.push(i);
  if (current < total - 2) pages.push('...');
  pages.push(total);
  return pages;
}

function openEditModal(rec) {
  const fields = [
    'requestId',
    'status',
    'fullName',
    'phone',
    'location',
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
  fields.forEach((f) => {
    const el = document.getElementById(`edit_${f}`);
    if (el) el.value = rec[f] || '';
  });
  document.getElementById('editModal').hidden = false;
}

/**
 * Export records to a clean, formatted Excel (.xlsx) workbook with 2 sheets:
 * 1. รายชื่อผู้ลงทะเบียน (all 20 columns with Thai headers)
 * 2. สรุปภาพรวม (Summary KPIs & Province breakdown)
 */
export function exportToExcel(records, filePrefix = 'lumos_solar_registrants') {
  if (!window.XLSX) {
    alert('ไม่สามารถโหลดไลบรารี SheetJS ได้ กรุณาตรวจสอบอินเทอร์เน็ต');
    return false;
  }

  if (!records || records.length === 0) {
    alert('ไม่มีข้อมูลสำหรับส่งออก Excel');
    return false;
  }

  const rows = records.map((r, idx) => ({
    'ลำดับ': idx + 1,
    'รหัสคำขอติดต่อกลับ': r.requestId || '',
    'สถานะคำขอ': r.status || '',
    'ชื่อ-นามสกุล': r.fullName || '',
    'เบอร์โทรศัพท์': r.phone || '',
    'พื้นที่ติดตั้ง': r.location || '',
    'อำเภอ/เขต': r.district || '',
    'จังหวัด': r.province || '',
    'รูปแบบการติดตั้ง': r.installType || '',
    'ขนาดระบบที่วางแผน': r.systemSize || '',
    'ขนาด (kW)': Number(r.systemSizeKw) || 0,
    'ขายไฟส่วนเกิน': r.excessPower || '',
    'สินเชื่อธนาคาร': r.bankLoan || '',
    'ช่วงเวลาสะดวกให้ติดต่อกลับ': r.callbackTime || '',
    'ยืนยันการติดต่อภายใน': r.confirmDeadline || '',
    'ดูข้อมูลได้ถึง': r.viewableUntil || '',
    'วันที่ยืนยันสนใจรับงาน': r.interestConfirmedDate || '',
    'ผู้ให้บริการ': r.provider || '',
    'ไฟล์ต้นทาง': r.sourceFile || '',
    'วันที่บันทึกเข้าระบบ': r.importedAt || ''
  }));

  const wb = window.XLSX.utils.book_new();
  const ws = window.XLSX.utils.json_to_sheet(rows);

  // Set readable column widths
  ws['!cols'] = [
    { wch: 7 },  // ลำดับ
    { wch: 20 }, // รหัสคำขอ
    { wch: 14 }, // สถานะ
    { wch: 24 }, // ชื่อ-นามสกุล
    { wch: 15 }, // เบอร์โทร
    { wch: 24 }, // พื้นที่ติดตั้ง
    { wch: 15 }, // อำเภอ
    { wch: 15 }, // จังหวัด
    { wch: 22 }, // รูปแบบการติดตั้ง
    { wch: 14 }, // ขนาดระบบ
    { wch: 11 }, // kW
    { wch: 14 }, // ขายไฟส่วนเกิน
    { wch: 16 }, // สินเชื่อธนาคาร
    { wch: 18 }, // ช่วงเวลาสะดวก
    { wch: 24 }, // ยืนยันติดต่อภายใน
    { wch: 24 }, // ดูข้อมูลได้ถึง
    { wch: 18 }, // ยืนยันรับงานเมื่อ
    { wch: 32 }, // ผู้ให้บริการ
    { wch: 24 }, // ไฟล์ต้นทาง
    { wch: 20 }  // วันที่บันทึก
  ];

  window.XLSX.utils.book_append_sheet(wb, ws, 'ผู้ลงทะเบียน');

  // Summary sheet
  const totalKw = records.reduce((s, r) => s + (Number(r.systemSizeKw) || 0), 0);
  const contacted = records.filter((r) => String(r.status || '').includes('ติดต่อแล้ว')).length;
  const sellPower = records.filter((r) => String(r.excessPower || '').trim() === 'ขายไฟ').length;
  const wantLoan = records.filter(
    (r) => String(r.bankLoan || '').includes('ขอสินเชื่อ') && !String(r.bankLoan || '').includes('ไม่ขอ')
  ).length;

  const summaryRows = [
    { 'หัวข้อสรุป': 'จำนวนผู้ลงทะเบียนทั้งหมด (ราย)', 'ค่า': records.length },
    { 'หัวข้อสรุป': 'กำลังผลิตวางแผนรวม (kW)', 'ค่า': totalKw },
    { 'หัวข้อสรุป': 'สถานะติดต่อแล้ว (ราย)', 'ค่า': contacted },
    { 'หัวข้อสรุป': 'ต้องการขายไฟส่วนเกิน (ราย)', 'ค่า': sellPower },
    { 'หัวข้อสรุป': 'ต้องการขอสินเชื่อธนาคาร (ราย)', 'ค่า': wantLoan },
    { 'หัวข้อสรุป': 'วันที่ส่งออกไฟล์', 'ค่า': new Date().toLocaleString('th-TH') }
  ];

  const wsSummary = window.XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 34 }, { wch: 22 }];
  window.XLSX.utils.book_append_sheet(wb, wsSummary, 'สรุปภาพรวม');

  const dateTag = new Date().toISOString().slice(0, 10);
  window.XLSX.writeFile(wb, `${filePrefix}_${dateTag}.xlsx`);
  return true;
}
