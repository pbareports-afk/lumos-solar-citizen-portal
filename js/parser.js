/**
 * Structured Thai OCR Parser for โครงการโซลาร์ภาคประชาชน (Lumos Solar)
 * Extracts all 17 fields cleanly, even if OCR outputs label+value on same line or next line,
 * and automatically splits multiple screenshots if more than one appears on the same page.
 */

const KNOWN_STATUSES = [
  'ติดต่อแล้ว',
  'รอติดต่อ',
  'ยังไม่ติดต่อ',
  'กำลังดำเนินการ',
  'ยืนยันแล้ว',
  'นัดสำรวจแล้ว',
  'เสนอราคาแล้ว',
  'ปิดการขาย',
  'ยกเลิก',
  'หมดอายุ'
];

const TABLE_LABELS = [
  'พื้นที่ติดตั้ง',
  'รูปแบบการติดตั้ง',
  'ขนาดระบบที่วางแผน',
  'ขายไฟส่วนเกิน',
  'สินเชื่อธนาคาร',
  'ช่วงเวลาสะดวกให้ติดต่อกลับ',
  'ยืนยันการติดต่อภายใน',
  'ดูข้อมูลได้ถึง'
];

/**
 * Parse raw OCR text into 1 or more registrant record objects
 */
export function parseRegistrantsFromOcrText(rawText, sourceFile = '') {
  if (!rawText || !rawText.trim()) {
    return [createEmptyRecord(sourceFile, rawText)];
  }

  const normalized = normalizeOcrText(rawText);

  // Split into multiple blocks if a single page has multiple "คำขอติดต่อกลับ" screenshots
  const blocks = splitIntoBlocks(normalized);
  const results = [];

  for (const block of blocks) {
    const parsed = parseSingleBlock(block, sourceFile);
    if (parsed.requestId || parsed.fullName || parsed.phone || parsed.location) {
      results.push(parsed);
    }
  }

  return results.length > 0 ? results : [createEmptyRecord(sourceFile, rawText)];
}

function normalizeOcrText(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u200B|\uFEFF/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

function splitIntoBlocks(text) {
  // Look for "คำขอติดต่อกลับ" headings to split multi-card pages
  const indices = [];
  const regex = /คำขอติดต่อกลับ\s*[:：]?\s*CB-[A-Z0-9]+/gi;
  let match;
  while ((match = regex.exec(text)) !== null) {
    indices.push(match.index);
  }

  if (indices.length <= 1) {
    return [text];
  }

  const blocks = [];
  for (let i = 0; i < indices.length; i++) {
    const start = indices[i];
    const end = i + 1 < indices.length ? indices[i + 1] : text.length;
    blocks.push(text.slice(start, end).trim());
  }
  return blocks;
}

function parseSingleBlock(block, sourceFile) {
  const lines = block
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // 1. Request ID (e.g. CB-3JP94JNAHJCR)
  const idMatch = block.match(/\b(CB-[A-Z0-9]{6,20})\b/i);
  const requestId = idMatch ? idMatch[1].toUpperCase() : '';

  // 2. Phone number (Thai mobile or landline)
  const phoneMatch = block.match(/(?:\+66|0)\s*[2-9]\d?\s*[-.\s]?\s*\d{3}\s*[-.\s]?\s*\d{3,4}/);
  const phone = phoneMatch ? formatThaiPhone(phoneMatch[0]) : '';

  // 3. Status badge (usually near top right: ติดต่อแล้ว, รอติดต่อ, etc.)
  let status = '';
  const topSection = lines.slice(0, 8).join('\n');
  for (const st of KNOWN_STATUSES) {
    if (topSection.includes(st)) {
      status = st;
      break;
    }
  }

  // 4. Full Name: usually appears between header (คำขอติดต่อกลับ) and phone/พื้นที่ติดตั้ง
  const fullName = extractFullName(lines, requestId, status, phone);

  // 5-12. Key-Value Table Fields
  const location = extractLabelValue(lines, 'พื้นที่ติดตั้ง');
  const { district, province } = parseLocationParts(location);
  const installType = extractLabelValue(lines, 'รูปแบบการติดตั้ง');
  const systemSize = extractLabelValue(lines, 'ขนาดระบบที่วางแผน');
  const systemSizeKw = parseKwNumber(systemSize);
  const excessPower = extractLabelValue(lines, 'ขายไฟส่วนเกิน');
  const bankLoan = extractLabelValue(lines, 'สินเชื่อธนาคาร');
  const callbackTime = extractLabelValue(lines, 'ช่วงเวลาสะดวกให้ติดต่อกลับ');
  const confirmDeadline = extractLabelValue(lines, 'ยืนยันการติดต่อภายใน');
  const viewableUntil = extractLabelValue(lines, 'ดูข้อมูลได้ถึง');

  // 13. Confirmed Interest Date ("คุณยืนยันว่าสนใจรับงานเมื่อ 21 ธ.ค. 2569")
  let interestConfirmedDate = '';
  const interestMatch = block.match(/ยืนยันว่าสนใจรับงานเมื่อ\s*([^\n]+)/);
  if (interestMatch) {
    interestConfirmedDate = interestMatch[1].trim();
  }

  // 14. Service Provider ("ผู้ให้บริการ: บริษัท ลูมอส โซลาร์ จำกัด (P00777)")
  let provider = '';
  const providerMatch = block.match(/ผู้ให้บริการ\s*[:：]\s*([^\n]+)/);
  if (providerMatch) {
    provider = providerMatch[1].replace(/ดูคำขออื่น.*$/, '').trim();
  }

  return {
    requestId,
    status,
    fullName,
    phone,
    location,
    district,
    province,
    installType,
    systemSize,
    systemSizeKw,
    excessPower,
    bankLoan,
    callbackTime,
    confirmDeadline,
    viewableUntil,
    interestConfirmedDate,
    provider,
    sourceFile,
    _rawText: block
  };
}

function extractFullName(lines, requestId, status, phone) {
  const stopIdx = lines.findIndex(
    (l) => l.includes('พื้นที่ติดตั้ง') || (phone && l.replace(/\D/g, '').includes(phone.replace(/\D/g, '')))
  );
  const limit = stopIdx > 0 ? stopIdx : Math.min(lines.length, 6);

  for (let i = 0; i < limit; i++) {
    let line = lines[i];
    if (!line) continue;
    if (line.includes('คำขอติดต่อกลับ')) continue;
    if (requestId && line.toUpperCase().includes(requestId)) continue;
    if (status && line === status) continue;
    if (/^[\d\-\s+()📞☎]+$/.test(line)) continue;
    if (TABLE_LABELS.some((lbl) => line.startsWith(lbl))) continue;

    // Remove trailing status badge if OCR merged name + status on same line
    for (const st of KNOWN_STATUSES) {
      if (line.endsWith(st) && line.length > st.length + 2) {
        line = line.slice(0, -st.length).trim();
      }
    }

    if (line.length >= 2) {
      return line;
    }
  }
  return '';
}

function extractLabelValue(lines, label) {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const idx = line.indexOf(label);
    if (idx === -1) continue;

    // Case A: Value is on the same line after the label
    const rest = line.slice(idx + label.length).replace(/^[\s:：\-]+/, '').trim();
    if (rest && !isAnotherLabel(rest)) {
      return rest;
    }

    // Case B: Value is on the next non-empty line
    if (i + 1 < lines.length) {
      const nextLine = lines[i + 1].trim();
      if (nextLine && !isAnotherLabel(nextLine)) {
        return nextLine;
      }
    }
  }
  return '';
}

function isAnotherLabel(text) {
  return (
    TABLE_LABELS.some((lbl) => text.startsWith(lbl)) ||
    text.startsWith('คุณยืนยันว่าสนใจรับงาน') ||
    text.startsWith('ใช้ข้อมูลนี้') ||
    text.startsWith('ผู้ให้บริการ')
  );
}

export function parseLocationParts(location) {
  const loc = String(location || '').trim();
  if (!loc) return { district: '', province: '' };

  let district = '';
  let province = '';

  const distMatch = loc.match(/(?:อ\.|อำเภอ|เขต)\s*(.+?)(?=\s*(?:จ\.|จังหวัด|กรุงเทพ)|$)/);
  if (distMatch) {
    district = distMatch[1].replace(/,\s*$/, '').trim();
  }

  const provMatch = loc.match(/(?:จ\.|จังหวัด)\s*([^\s,]+)/);
  if (provMatch) {
    province = provMatch[1].trim();
  } else if (loc.includes('กรุงเทพ')) {
    province = 'กรุงเทพมหานคร';
  }

  return { district, province };
}

export function parseKwNumber(systemSize) {
  const m = String(systemSize || '').match(/(\d+(?:\.\d+)?)/);
  return m ? parseFloat(m[1]) : 0;
}

function formatThaiPhone(raw) {
  let digits = raw.replace(/\D/g, '');
  if (digits.startsWith('66') && digits.length >= 10) {
    digits = '0' + digits.slice(2);
  }
  if (digits.length === 10) {
    return `${digits.slice(0, 3)}-${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  if (digits.length === 9) {
    return `${digits.slice(0, 2)}-${digits.slice(2, 5)}-${digits.slice(5)}`;
  }
  return raw.trim();
}

export function createEmptyRecord(sourceFile = '', rawText = '') {
  return {
    requestId: '',
    status: '',
    fullName: '',
    phone: '',
    location: '',
    district: '',
    province: '',
    installType: '',
    systemSize: '',
    systemSizeKw: 0,
    excessPower: '',
    bankLoan: '',
    callbackTime: '',
    confirmDeadline: '',
    viewableUntil: '',
    interestConfirmedDate: '',
    provider: 'บริษัท ลูมอส โซลาร์ จำกัด (P00777)',
    sourceFile,
    _rawText: rawText || ''
  };
}
