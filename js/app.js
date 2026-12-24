/**
 * Main Application Entrypoint — Lumos Solar Citizen Portal
 */
import {
  getGasUrl,
  setGasUrl,
  SAMPLE_DEMO_RECORDS,
  saveLocalDemoRecords
} from './config.js';
import {
  isConnectedMode,
  pingBackend,
  fetchAllRecords,
  saveRecordsBatch,
  updateSingleRecord,
  deleteSingleRecord
} from './api.js';
import { renderDashboard } from './dashboard.js';
import { initTableModule, setTableRecords, exportToExcel } from './table.js';
import { initImporterModule, renderReviewTable } from './importer.js';
import { initCompareModule, refreshComparisonIfLoaded } from './compare.js';
import { normalizeThaiProvince, parseLocationParts, cleanAndNormalizeRecord } from './parser.js';

const VIEW_META = {
  dashboard: {
    title: 'แดชบอร์ดภาพรวม',
    subtitle: 'สรุปข้อมูลผู้ลงทะเบียนโครงการโซลาร์ภาคประชาชน'
  },
  import: {
    title: 'นำเข้าไฟล์ PDF / Word / รูปแคป',
    subtitle: 'ดึงข้อมูลจากรูปภาพอัตโนมัติ (ฟรี 100%) พร้อมตรวจสอบก่อนบันทึกลง Google Sheet'
  },
  registrants: {
    title: 'รายชื่อผู้ลงทะเบียนทั้งหมด',
    subtitle: 'ค้นหา กรองข้อมูล แก้ไข และส่งออกเป็นไฟล์ Excel (.xlsx)'
  },
  compare: {
    title: 'เทียบรายชื่อกับไฟล์การไฟฟ้า (PEA)',
    subtitle: 'ตรวจสอบว่าตรงกับรายชื่อในระบบ Lumos กี่ราย และขาดใครไปบ้าง พร้อมส่งออกรายงาน Excel'
  },
  settings: {
    title: 'ตั้งค่าการเชื่อมต่อ Google Sheet',
    subtitle: 'เชื่อมต่อ Google Apps Script Web App สำหรับฐานข้อมูลและ Google Drive OCR ฟรี'
  }
};

let allRecords = [];

async function bootstrap() {
  if (window.lucide) {
    window.lucide.createIcons();
  }

  initNavigation();
  initSettingsView();

  initTableModule({
    onEdit: async (updatedRecord) => {
      try {
        await updateSingleRecord(updatedRecord);
        showToast(`อัปเดตข้อมูล ${updatedRecord.requestId} เรียบร้อย`, 'success');
        await reloadRecords();
      } catch (err) {
        showToast(`อัปเดตไม่สำเร็จ: ${err.message}`, 'error');
      }
    },
    onDelete: async (requestId) => {
      try {
        await deleteSingleRecord(requestId);
        showToast(`ลบข้อมูล ${requestId} เรียบร้อย`, 'success');
        await reloadRecords();
      } catch (err) {
        showToast(`ลบข้อมูลไม่สำเร็จ: ${err.message}`, 'error');
      }
    }
  });

  initImporterModule({
    getExistingIds: () => new Set(allRecords.map((r) => String(r.requestId || '').trim().toUpperCase())),
    onSaved: async () => {
      await reloadRecords();
    },
    showToast
  });

  initCompareModule({
    getLumosRecords: () => allRecords,
    onDataChanged: async () => {
      await reloadRecords();
    },
    showToast
  });

  // Topbar actions
  document.getElementById('refreshBtn')?.addEventListener('click', () => reloadRecords(true));
  document.getElementById('quickExportBtn')?.addEventListener('click', () => {
    exportToExcel(allRecords, 'lumos_solar_registrants');
  });
  document.getElementById('gotoRegistrantsBtn')?.addEventListener('click', () => {
    switchView('registrants');
  });
  document.getElementById('cleanupDataBtn')?.addEventListener('click', handleCleanupData);

  updateConnectionBadge();
  await reloadRecords();
}

function initNavigation() {
  const appShell = document.querySelector('.app-shell');
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  const desktopToggleBtn = document.getElementById('toggleSidebarDesktopBtn');

  // Restore saved desktop sidebar collapsed state
  if (localStorage.getItem('lumos_sidebar_collapsed') === '1') {
    appShell?.classList.add('sidebar-collapsed');
  }
  updateDesktopSidebarIcon();

  desktopToggleBtn?.addEventListener('click', () => {
    const collapsed = appShell.classList.toggle('sidebar-collapsed');
    localStorage.setItem('lumos_sidebar_collapsed', collapsed ? '1' : '0');
    updateDesktopSidebarIcon();
  });

  function updateDesktopSidebarIcon() {
    const icon = document.getElementById('desktopSidebarIcon');
    if (!icon || !appShell) return;
    const isCollapsed = appShell.classList.contains('sidebar-collapsed');
    icon.setAttribute('data-lucide', isCollapsed ? 'panel-left-open' : 'panel-left-close');
    if (window.lucide) window.lucide.createIcons({ nodes: [desktopToggleBtn] });
  }

  const closeSidebar = () => {
    sidebar.classList.remove('open');
    backdrop.classList.remove('show');
  };

  document.getElementById('openSidebarBtn')?.addEventListener('click', () => {
    sidebar.classList.add('open');
    backdrop.classList.add('show');
  });
  document.getElementById('closeSidebarBtn')?.addEventListener('click', closeSidebar);
  backdrop?.addEventListener('click', closeSidebar);

  document.querySelectorAll('.nav-item[data-view], .bottom-nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
      closeSidebar();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    });
  });
}

function switchView(viewName) {
  document.querySelectorAll('.nav-item[data-view], .bottom-nav-item[data-view]').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === viewName);
  });
  document.querySelectorAll('.view').forEach((v) => {
    v.classList.toggle('active', v.id === `view-${viewName}`);
  });

  const meta = VIEW_META[viewName] || VIEW_META.dashboard;
  document.getElementById('pageTitle').textContent = meta.title;
  document.getElementById('pageSubtitle').textContent = meta.subtitle;

  if (viewName === 'dashboard') {
    renderDashboard(allRecords);
  }
}

function initSettingsView() {
  const urlInput = document.getElementById('gasUrlInput');
  urlInput.value = getGasUrl();

  document.getElementById('saveSettingsBtn')?.addEventListener('click', async () => {
    const val = urlInput.value.trim();
    setGasUrl(val);
    updateConnectionBadge();
    if (val) {
      await runConnectionTest();
      await reloadRecords();
    } else {
      showConnectionBox('สลับเป็นโหมดทดลอง (Demo Mode) เรียบร้อย', true);
      await reloadRecords();
    }
  });

  document.getElementById('testConnectionBtn')?.addEventListener('click', async () => {
    setGasUrl(urlInput.value.trim());
    updateConnectionBadge();
    await runConnectionTest();
  });

  document.getElementById('loadDemoDataBtn')?.addEventListener('click', async () => {
    if (isConnectedMode()) {
      showToast('คุณกำลังเชื่อมต่อ Google Sheet จริงอยู่ หากต้องการดู Demo ให้ล้าง URL ก่อน', 'warning');
      return;
    }
    saveLocalDemoRecords(SAMPLE_DEMO_RECORDS);
    await reloadRecords();
    showToast('โหลดข้อมูลตัวอย่างจากรูปแคป Lumos เรียบร้อย', 'success');
    switchView('dashboard');
  });
}

async function runConnectionTest() {
  if (!isConnectedMode()) {
    showConnectionBox('กรุณากรอก Google Apps Script Web App URL ก่อนทดสอบ', false);
    return;
  }

  showConnectionBox('กำลังทดสอบการเชื่อมต่อ Google Apps Script...', true);
  try {
    const res = await pingBackend();
    const ocrStatus = res.driveOcrAvailable
      ? 'พร้อมใช้งาน Google Drive OCR (ฟรี 100%)'
      : 'ยังไม่ได้เปิด Drive API ใน Apps Script (ไปที่ Services > + > Drive API)';
    showConnectionBox(`เชื่อมต่อสำเร็จ! | สถานะ OCR: ${ocrStatus}`, res.driveOcrAvailable);
    updateConnectionBadge(true);
  } catch (err) {
    showConnectionBox(`เชื่อมต่อไม่สำเร็จ: ${err.message}`, false);
    updateConnectionBadge(false);
  }
}

function showConnectionBox(message, isOk) {
  const box = document.getElementById('connectionTestResult');
  if (!box) return;
  box.hidden = false;
  box.className = `status-box ${isOk ? 'ok' : 'err'}`;
  box.textContent = message;
}

function updateConnectionBadge(verified = null) {
  const dot = document.getElementById('connectionDot');
  const title = document.getElementById('connectionTitle');
  const sub = document.getElementById('connectionSub');

  if (isConnectedMode()) {
    dot.className = 'connection-dot connected';
    title.textContent = verified === false ? 'เชื่อมต่อมีปัญหา' : 'เชื่อม Google Sheet แล้ว';
    sub.textContent = 'Google Apps Script + Drive OCR';
  } else {
    dot.className = 'connection-dot disconnected';
    title.textContent = 'โหมดทดลอง (Demo)';
    sub.textContent = 'ไปที่ตั้งค่าเพื่อเชื่อม Google Sheet';
  }
}

async function reloadRecords(notify = false) {
  try {
    const rawRecords = await fetchAllRecords();
    // Auto-normalize province names on load so Dashboard & Filters never show OCR typos (e.g. ก่าแพงเพชร -> กำแพงเพชร)
    allRecords = rawRecords.map((r) => {
      const fixedProv = normalizeThaiProvince(r.province || parseLocationParts(r.location).province);
      let fixedLoc = r.location || '';
      if (fixedProv && r.province && r.province !== fixedProv && fixedLoc.includes(r.province)) {
        fixedLoc = fixedLoc.replace(r.province, fixedProv);
      }
      return {
        ...r,
        province: fixedProv || r.province || '',
        location: fixedLoc
      };
    });

    const validCount = allRecords.filter(
      (r) => String(r.fullName || '').trim() || String(r.phone || '').trim() || /^CB-/i.test(String(r.requestId || '').trim())
    ).length;

    document.getElementById('navTotalCount').textContent = validCount;
    renderDashboard(allRecords);
    setTableRecords(allRecords);
    renderReviewTable();
    refreshComparisonIfLoaded();
    if (notify) {
      showToast(`ซิงค์ข้อมูลล่าสุดแล้ว (${validCount} รายการ)`, 'success');
    }
  } catch (err) {
    showToast(`โหลดข้อมูลไม่สำเร็จ: ${err.message}`, 'error');
  }
}

async function handleCleanupData() {
  const rawRecords = await fetchAllRecords();
  const emptyManualRows = rawRecords.filter(
    (r) => !String(r.fullName || '').trim() && !String(r.phone || '').trim() && !/^CB-/i.test(String(r.requestId || '').trim())
  );

  const CHECK_FIELDS = [
    'fullName',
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

  const recordsToFix = [];
  for (const r of rawRecords) {
    if (emptyManualRows.includes(r)) continue;
    const cleaned = cleanAndNormalizeRecord(r);
    const changed = CHECK_FIELDS.some((f) => String(r[f] || '') !== String(cleaned[f] || ''));
    if (changed) {
      recordsToFix.push(cleaned);
    }
  }

  if (emptyManualRows.length === 0 && recordsToFix.length === 0) {
    showToast('ข้อมูลใน Google Sheet สะอาดเรียบร้อยแล้ว ไม่มีแถวว่างหรือคำผิด', 'success');
    return;
  }

  const msg = `พบข้อมูลที่ต้องทำความสะอาดใน Google Sheet:\n- แถวว่าง (MANUAL-...): ${emptyManualRows.length} แถว\n- รายการที่มีคำผิด/ชื่อจังหวัดเพี้ยน: ${recordsToFix.length} รายการ\n\nยืนยันให้ระบบซ่อมแซมและลบแถวว่างอัตโนมัติ?`;
  if (!confirm(msg)) return;

  const btn = document.getElementById('cleanupDataBtn');
  if (btn) {
    btn.disabled = true;
    btn.textContent = 'กำลังทำความสะอาด...';
  }

  try {
    if (recordsToFix.length > 0) {
      await saveRecordsBatch(recordsToFix, 'overwrite');
    }
    for (const emptyRow of emptyManualRows) {
      if (emptyRow.requestId) {
        await deleteSingleRecord(emptyRow.requestId);
      }
    }
    showToast(
      `ทำความสะอาดสำเร็จ! แก้ชื่อจังหวัด ${recordsToFix.length} รายการ และลบแถวว่าง ${emptyManualRows.length} แถว`,
      'success'
    );
    await reloadRecords();
  } catch (err) {
    showToast(`ทำความสะอาดไม่สำเร็จ: ${err.message}`, 'error');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = '<i data-lucide="wand-2"></i><span>ซ่อมชื่อจังหวัด & ลบแถวว่าง</span>';
      if (window.lucide) window.lucide.createIcons({ nodes: [btn] });
    }
  }
}

export function showToast(message, type = 'success') {
  const container = document.getElementById('toastContainer');
  if (!container) return;
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  el.textContent = message;
  container.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 4200);
}

bootstrap();
