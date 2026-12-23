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
  updateSingleRecord,
  deleteSingleRecord
} from './api.js';
import { renderDashboard } from './dashboard.js';
import { initTableModule, setTableRecords, exportToExcel } from './table.js';
import { initImporterModule, renderReviewTable } from './importer.js';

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

  // Topbar actions
  document.getElementById('refreshBtn')?.addEventListener('click', () => reloadRecords(true));
  document.getElementById('quickExportBtn')?.addEventListener('click', () => {
    exportToExcel(allRecords, 'lumos_solar_registrants');
  });
  document.getElementById('gotoRegistrantsBtn')?.addEventListener('click', () => {
    switchView('registrants');
  });

  updateConnectionBadge();
  await reloadRecords();
}

function initNavigation() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');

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

  document.querySelectorAll('.nav-item[data-view]').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchView(btn.dataset.view);
      closeSidebar();
    });
  });
}

function switchView(viewName) {
  document.querySelectorAll('.nav-item[data-view]').forEach((b) => {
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
    allRecords = await fetchAllRecords();
    document.getElementById('navTotalCount').textContent = allRecords.length;
    renderDashboard(allRecords);
    setTableRecords(allRecords);
    renderReviewTable();
    if (notify) {
      showToast(`ซิงค์ข้อมูลล่าสุดแล้ว (${allRecords.length} รายการ)`, 'success');
    }
  } catch (err) {
    showToast(`โหลดข้อมูลไม่สำเร็จ: ${err.message}`, 'error');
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
