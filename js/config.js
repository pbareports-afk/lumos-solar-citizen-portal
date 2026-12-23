/**
 * Configuration for Lumos Solar Citizen Portal
 * คุณสามารถใส่ DEFAULT_GAS_URL ตรงนี้ได้เลยหากต้องการให้ทีมงานทุกคนเปิดเว็บ GitHub Pages แล้วเชื่อม Google Sheet อัตโนมัติ
 */

export const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbxOwQtEYN3TP864vT4W-86ES_FofQUZ-RosHPuEjkSzDu21eZbzz3Aj1ly-TgYLeyWNcw/exec';

const STORAGE_KEY_URL = 'lumos_solar_gas_url';
const STORAGE_KEY_LOCAL_DB = 'lumos_solar_demo_records';

export function getGasUrl() {
  const saved = localStorage.getItem(STORAGE_KEY_URL);
  return (saved !== null ? saved : DEFAULT_GAS_URL).trim();
}

export function setGasUrl(url) {
  localStorage.setItem(STORAGE_KEY_URL, (url || '').trim());
}

export function loadLocalDemoRecords() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY_LOCAL_DB);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveLocalDemoRecords(records) {
  localStorage.setItem(STORAGE_KEY_LOCAL_DB, JSON.stringify(records || []));
}

/**
 * Sample record based on the exact screenshot example provided by Lumos
 */
export const SAMPLE_DEMO_RECORDS = [
  {
    requestId: 'CB-3JP94JNAHJCR',
    status: 'ติดต่อแล้ว',
    fullName: 'สุกัญญา ปัญญาใส',
    phone: '091-737-7903',
    location: 'อ.เด่นชัย จ.แพร่',
    district: 'เด่นชัย',
    province: 'แพร่',
    installType: 'บนหลังคา · สังกะสี',
    systemSize: '3 kW',
    systemSizeKw: 3,
    excessPower: 'ขายไฟ',
    bankLoan: 'ไม่ขอสินเชื่อ',
    callbackTime: 'ยังไม่ระบุ',
    confirmDeadline: '24 ธ.ค. 2569 09:36 น.',
    viewableUntil: '19 ก.พ. 2570 14:02 น.',
    interestConfirmedDate: '21 ธ.ค. 2569',
    provider: 'บริษัท ลูมอส โซลาร์ จำกัด (P00777)',
    sourceFile: 'ตัวอย่างระบบ (Demo)',
    importedAt: '2026-12-23 13:00:00',
    updatedAt: '2026-12-23 13:00:00'
  }
];
