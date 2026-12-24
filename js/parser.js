/**
 * Structured Thai OCR Parser for โครงการโซลาร์ภาคประชาชน (Lumos Solar)
 * Tuned specifically for real Google Drive OCR output:
 * - Fuzzy Thai label matching (tolerates missing tone marks like พื้นทีติดตั้ง / ค่าขอติดต่อกลับ)
 * - Handles 2-column grouped label/value blocks (e.g. Label1, Label2, Value1, Value2)
 * - Handles floating status badges placed anywhere in the OCR output
 * - Splits multiple cards cleanly by unique CB-... header IDs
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

// Each table field with fuzzy matcher (matches even if Drive OCR drops Thai tone marks or misreads ส->ล)
const TABLE_FIELD_SPECS = [
  { key: 'location', matchers: ['พื้นที่ติดตั้ง', 'พื้นทีติดตั้ง', 'พืนทีติดตัง', 'พีนทีติดตัง'] },
  { key: 'installType', matchers: ['รูปแบบการติดตั้ง', 'รูปแบบการติดตัง'] },
  { key: 'systemSize', matchers: ['ขนาดระบบที่วางแผน', 'ขนาดระบบทีวางแผน'] },
  { key: 'excessPower', matchers: ['ขายไฟส่วนเกิน', 'ขายไฟสวนเกิน', 'ขายไฟล่วนเกิน', 'ขายไฟลวนเกิน'] },
  { key: 'bankLoan', matchers: ['สินเชื่อธนาคาร', 'สินเชือธนาคาร'] },
  { key: 'callbackTime', matchers: ['ช่วงเวลาสะดวกให้ติดต่อกลับ', 'ช่วงเวลาสะดวกใหติดต่อกลับ', 'ช่วงเวลาสะดวก'] },
  { key: 'confirmDeadline', matchers: ['ยืนยันการติดต่อภายใน'] },
  { key: 'viewableUntil', matchers: ['ดูข้อมูลได้ถึง', 'ดูข้อมูลไดถึง'] }
];

export function parseRegistrantsFromOcrText(rawText, sourceFile = '') {
  if (!rawText || !rawText.trim()) {
    return [createEmptyRecord(sourceFile, rawText)];
  }

  const normalized = normalizeOcrText(rawText);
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
    // Normalize decomposed Thai Sara Am (\u0E4D + \u0E32 -> \u0E33)
    .replace(/\u0E4D\u0E32/g, 'ำ')
    .replace(/[ \t]+/g, ' ')
    .trim();
}

/**
 * Strip Thai tone marks for tolerant label comparison
 */
function stripToneMarks(s) {
  return String(s || '').replace(/[\u0E48-\u0E4C]/g, '');
}

/**
 * Split multi-card text by header occurrences of CB-... (skipping duplicate mentions in footer notice)
 */
function splitIntoBlocks(text) {
  const lines = text.split('\n');
  const startLineIndices = [];
  const seenHeaderIds = new Set();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const idMatch = line.match(/\b(CB-[A-Z0-9]{6,20})\b/i);
    if (!idMatch) continue;

    // Ignore the footer notice line ("เมื่อติดต่อ ให้แจ้งเลขอ้างอิง CB-...")
    if (line.includes('เลขอ้างอิง') || line.includes('ห้ามส่งต่อ') || line.includes('เมื่อติดต่อ')) {
      continue;
    }

    const id = idMatch[1].toUpperCase();
    if (!seenHeaderIds.has(id)) {
      seenHeaderIds.add(id);
      startLineIndices.push(i);
    }
  }

  if (startLineIndices.length <= 1) {
    return [text];
  }

  const blocks = [];
  for (let i = 0; i < startLineIndices.length; i++) {
    const start = startLineIndices[i];
    const end = i + 1 < startLineIndices.length ? startLineIndices[i + 1] : lines.length;
    blocks.push(lines.slice(start, end).join('\n').trim());
  }
  return blocks;
}

function parseSingleBlock(block, sourceFile) {
  const lines = block
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // 1. Request ID
  const idMatch = block.match(/\b(CB-[A-Z0-9]{6,20})\b/i);
  const requestId = idMatch ? idMatch[1].toUpperCase() : '';

  // 2. Phone number OR Email (some registrants provide email instead of phone, e.g. en1497@gmail.com)
  const phoneMatch = block.match(/(?:\+66|0)\s*[2-9]\d?\s*[-.\s]?\s*\d{3}\s*[-.\s]?\s*\d{3,4}/);
  const emailMatch = block.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
  const phone = phoneMatch ? formatThaiPhone(phoneMatch[0]) : (emailMatch ? emailMatch[0].trim() : '');

  // 3. Status badge — search ENTIRE block (Google Drive OCR often puts floating top-right badge near the bottom!)
  let status = '';
  for (const line of lines) {
    const cleaned = line.replace(/\s+/g, '');
    for (const st of KNOWN_STATUSES) {
      if (cleaned === st) {
        status = st;
        break;
      }
    }
    if (status) break;
  }
  if (!status) {
    // Fallback: status merged on header/name line
    const topSection = lines.slice(0, 6).join('\n');
    for (const st of KNOWN_STATUSES) {
      if (topSection.includes(st)) {
        status = st;
        break;
      }
    }
  }

  // 4. Full Name
  const fullName = extractFullName(lines, requestId, status, phone);

  // 5-12. Extract all 8 key-value table fields (supports same-line, next-line, AND grouped multi-label blocks!)
  const fields = extractTableFields(lines);

  // Reject misaligned values in location (e.g. if OCR shifted "3 kW" or "ขายไฟล่วนเกิน" into location slot)
  if (fields.location && !looksLikeLocation(fields.location)) {
    fields.location = '';
  }

  // Pattern-based fallbacks in case any field was still missed or shifted by OCR
  if (!fields.location) {
    const locLine = lines.find((l) => !matchTableLabel(l) && looksLikeLocation(l));
    if (locLine) {
      fields.location = locLine.replace(/^.*?(?=(?:อ\.|อำเภอ|เขต))/, '').trim();
    }
  }
  if (!fields.installType) {
    const roofLine = lines.find(
      (l) => !matchTableLabel(l) && /(?:บนหลังคา|บนหลงคา|พื้นดิน|เมทัล|สังกะสี|กระเบื้อง|กระเบือง)/.test(l)
    );
    if (roofLine) fields.installType = roofLine.trim();
  }
  if (!fields.systemSize) {
    const kwMatch = block.match(/\b(\d+(?:\.\d+)?\s*kW)\b/i);
    if (kwMatch) fields.systemSize = kwMatch[1];
  }
  if (!fields.excessPower) {
    const exLine = lines.find((l) => l === 'ขายไฟ' || l === 'ไม่ขายไฟ');
    if (exLine) fields.excessPower = exLine;
  }
  if (!fields.bankLoan) {
    const loanLine = lines.find((l) => l === 'ขอสินเชื่อ' || l === 'ไม่ขอสินเชื่อ' || l.includes('ขอสินเชื่อ'));
    if (loanLine) fields.bankLoan = loanLine;
  }

  const { district, province } = parseLocationParts(fields.location);
  const systemSizeKw = parseKwNumber(fields.systemSize);

  // Clean up confirmDeadline if helper text ("หากเลยกำหนด...") got attached on the same line
  if (fields.confirmDeadline) {
    fields.confirmDeadline = fields.confirmDeadline.replace(/\s*หากเลยกำหนด.*$/, '').trim();
  }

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
    provider = providerMatch[1].replace(/ดู[คำค่า]ขออื่น.*$/, '').trim();
  }

  return cleanAndNormalizeRecord({
    requestId,
    status,
    fullName,
    phone,
    location: fields.location,
    district,
    province,
    installType: fields.installType,
    systemSize: fields.systemSize,
    systemSizeKw,
    excessPower: fields.excessPower,
    bankLoan: fields.bankLoan,
    callbackTime: fields.callbackTime,
    confirmDeadline: fields.confirmDeadline,
    viewableUntil: fields.viewableUntil,
    interestConfirmedDate,
    provider,
    sourceFile,
    _rawText: block
  });
}

/**
 * Comprehensive Thai OCR auto-correction across all 14 registrant fields.
 * Used both automatically after OCR and via the "ซ่อมคำผิดทั้งหมด" button before saving.
 */
export function cleanAndNormalizeRecord(rec) {
  const fixBase = (v) =>
    String(v === undefined || v === null ? '' : v)
      .replace(/\u200B|\uFEFF/g, '')
      .replace(/\u0E4D\u0E32/g, 'ำ')
      .replace(/[ \t]+/g, ' ')
      .trim();

  const out = { ...rec };

  // 1. Request ID
  out.requestId = fixBase(out.requestId).toUpperCase().replace(/\s+/g, '');

  // 2. Status
  out.status = normalizeStatus(fixBase(out.status));

  // 3. Full name (fix doubled Sara Am "ำา" -> "ำ" from Drive OCR)
  out.fullName = fixBase(out.fullName).replace(/ำา/g, 'ำ');

  // 4. Phone or Email
  const rawContact = fixBase(out.phone);
  if (rawContact.includes('@')) {
    out.phone = rawContact.replace(/\s+/g, '').toLowerCase();
  } else if (rawContact) {
    out.phone = formatThaiPhone(rawContact);
  } else {
    out.phone = '';
  }

  // 5. Location, District, Province (77 official Thai provinces)
  let loc = fixBase(out.location)
    .replace(/อ\.\s+/g, 'อ.')
    .replace(/จ\.\s+/g, 'จ.');
  const parts = parseLocationParts(loc);
  const fixedProv = normalizeThaiProvince(out.province || parts.province);
  if (fixedProv) {
    // Replace misspelled province inside location string too
    const rawProvMatch = loc.match(/(?:จ\.|จังหวัด)\s*([^\s,]+)/);
    if (rawProvMatch && rawProvMatch[1] !== fixedProv) {
      loc = loc.replace(rawProvMatch[1], fixedProv);
    }
  }
  out.location = loc;
  out.district = fixBase(parts.district || out.district);
  out.province = fixedProv || fixBase(out.province);

  // 6. Install Type
  out.installType = normalizeInstallType(fixBase(out.installType));

  // 7. System Size & kW
  out.systemSize = normalizeSystemSize(fixBase(out.systemSize));
  out.systemSizeKw = parseKwNumber(out.systemSize);

  // 8. Excess Power
  out.excessPower = normalizeExcessPower(fixBase(out.excessPower));

  // 9. Bank Loan
  out.bankLoan = normalizeBankLoan(fixBase(out.bankLoan));

  // 10. Callback Time
  out.callbackTime = normalizeCallbackTime(fixBase(out.callbackTime));

  // 11-13. Dates
  out.confirmDeadline = normalizeThaiDateStr(fixBase(out.confirmDeadline).replace(/\s*หากเลยกำหนด.*$/, '').trim());
  out.viewableUntil = normalizeThaiDateStr(fixBase(out.viewableUntil));
  out.interestConfirmedDate = normalizeThaiDateStr(fixBase(out.interestConfirmedDate));

  // 14. Provider
  const provStr = fixBase(out.provider);
  if (/ลูมอส|P00777|lumos/i.test(provStr)) {
    out.provider = 'บริษัท ลูมอส โซลาร์ จำกัด (P00777)';
  } else {
    out.provider = provStr;
  }

  return out;
}

function normalizeStatus(val) {
  if (!val) return '';
  const folded = stripToneMarks(val).replace(/\s+/g, '');
  for (const st of KNOWN_STATUSES) {
    if (stripToneMarks(st) === folded) return st;
  }
  if (folded.includes('ติดตอแลว')) return 'ติดต่อแล้ว';
  if (folded.includes('รอติดตอ')) return 'รอติดต่อ';
  if (folded.includes('ยงไมติดตอ')) return 'ยังไม่ติดต่อ';
  if (folded.includes('ยืนยนแลว')) return 'ยืนยันแล้ว';
  return val;
}

function normalizeInstallType(val) {
  if (!val) return '';
  const f = stripToneMarks(val).replace(/\s+/g, '');
  if (f.includes('ยงไมระบ') || f === 'ไมระบ') return 'ยังไม่ระบุ';

  let v = val
    .replace(/บนหล[ั]?ง[คก]า/g, 'บนหลังคา')
    .replace(/พ[ืี][้]?นด[ิี]น/g, 'พื้นดิน')
    .replace(/เมท[ั]?ล[ชซ][ีิ][ทต]/g, 'เมทัลชีท')
    .replace(/ส[ั]?งกะส[ีิ][่]?/g, 'สังกะสี')
    .replace(/กระเบ[ืี][้่]?อง\s*(?:ซ[ีิ])?\s*แพ[็]?ค/g, 'กระเบื้องซีแพค')
    .replace(/กระเบ[ืี][้่]?อง\s*ลอนค[ูุ][่]?/g, 'กระเบื้องลอนคู่')
    .replace(/กระเบ[ืี][้่]?อง/g, 'กระเบื้อง')
    .replace(/บนหลังคา\s*[·•+\-\.,]\s*/g, 'บนหลังคา · ')
    .replace(/บนหลังคา\s*(?=เมทัลชีท|สังกะสี|กระเบื้อง|ดาดฟ้า|แผ่น|ไม้)/g, 'บนหลังคา · ');
  return v.replace(/\s+/g, ' ').trim();
}

function normalizeSystemSize(val) {
  if (!val) return '';
  const f = stripToneMarks(val);
  if (f.includes('ยงไมระบ') && f.includes('ประเมิน')) {
    return 'ยังไม่ระบุ ให้ผู้ให้บริการช่วยประเมิน';
  }
  if (f.replace(/\s+/g, '') === 'ยงไมระบ') {
    return 'ยังไม่ระบุ';
  }
  const kw = val.match(/^(\d+(?:\.\d+)?)\s*k\s*w$/i);
  if (kw) return `${kw[1]} kW`;
  return val;
}

function normalizeExcessPower(val) {
  if (!val) return '';
  const f = stripToneMarks(val).replace(/\s+/g, '');
  if (f.includes('ยงไมระบ') || f === 'ไมระบ') return 'ยังไม่ระบุ';
  if (f.includes('ไมขาย')) return 'ไม่ขายไฟ';
  if (f.includes('ขายไ') || f === 'ขาย') return 'ขายไฟ';
  return val;
}

function normalizeBankLoan(val) {
  if (!val) return '';
  const f = stripToneMarks(val).replace(/\s+/g, '');
  if (f.includes('ยงไมระบ') || f === 'ไมระบ') return 'ยังไม่ระบุ';
  if (f.includes('ไมขอสินเช')) return 'ไม่ขอสินเชื่อ';
  if (f.includes('อาคารสงเคราะห') || f.includes('ธอส')) {
    return 'ขอสินเชื่อ · ธนาคารอาคารสงเคราะห์ (ธอส.)';
  }
  if (f.includes('กสิกร')) return 'ขอสินเชื่อ · ธนาคารกสิกรไทย';
  if (f.includes('ไทยพาณิชย') || f.includes('SCB')) return 'ขอสินเชื่อ · ธนาคารไทยพาณิชย์';
  if (f.includes('กรุงไทย')) return 'ขอสินเชื่อ · ธนาคารกรุงไทย';
  if (f.includes('กรุงเทพ')) return 'ขอสินเชื่อ · ธนาคารกรุงเทพ';
  if (f.includes('ขอสินเช')) return val.replace(/ขอสินเช[ืี][่]?อ/g, 'ขอสินเชื่อ');
  return val;
}

function normalizeCallbackTime(val) {
  if (!val) return '';
  const f = stripToneMarks(val).replace(/\s+/g, '');
  if (f.includes('ยงไมระบ') || f === 'ไมระบ') return 'ยังไม่ระบุ';
  return val
    .replace(/ช[่]?วงเช[้]?า/g, 'ช่วงเช้า')
    .replace(/ช[่]?วงบ[่]?าย/g, 'ช่วงบ่าย')
    .replace(/ช[่]?วงเย[็]?น/g, 'ช่วงเย็น')
    .replace(/(\d{1,2}\.\d{2})\s*-\s*(\d{1,2}\.\d{2})\s*น\.?/g, '$1-$2 น.');
}

function normalizeThaiDateStr(val) {
  if (!val) return '';
  return val
    .replace(/ธ\.?\s*ค\.?/g, 'ธ.ค.')
    .replace(/ม\.?\s*ค\.?/g, 'ม.ค.')
    .replace(/ก\.?\s*พ\.?/g, 'ก.พ.')
    .replace(/ม[ีิ]\.?\s*ค\.?/g, 'มี.ค.')
    .replace(/เม\.?\s*ย\.?/g, 'เม.ย.')
    .replace(/พ\.?\s*ค\.?/g, 'พ.ค.')
    .replace(/ม[ิี]\.?\s*ย\.?/g, 'มิ.ย.')
    .replace(/ก\.?\s*ค\.?/g, 'ก.ค.')
    .replace(/ส\.?\s*ค\.?/g, 'ส.ค.')
    .replace(/ก\.?\s*ย\.?/g, 'ก.ย.')
    .replace(/ต\.?\s*ค\.?/g, 'ต.ค.')
    .replace(/พ\.?\s*ย\.?/g, 'พ.ย.')
    .replace(/(\d{2}:\d{2})\s*น\.?$/g, '$1 น.')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Smart table field extractor that handles:
 * 1) Same line: "ยืนยันการติดต่อภายใน 24 ธ.ค. 2569 09:36 น."
 * 2) Label then value: "ขนาดระบบที่วางแผน" -> "3 kW"
 * 3) Grouped labels then grouped values (common in Google Drive OCR on 2-col tables):
 *    "พื้นทีติดตั้ง"
 *    "รูปแบบการติดตั้ง"
 *    "อ.เด่นชัย จ.แพร่"
 *    "บนหลังคา · สังกะสี"
 */
function extractTableFields(lines) {
  const result = {
    location: '',
    installType: '',
    systemSize: '',
    excessPower: '',
    bankLoan: '',
    callbackTime: '',
    confirmDeadline: '',
    viewableUntil: ''
  };

  let i = 0;
  while (i < lines.length) {
    const match = matchTableLabel(lines[i]);
    if (!match) {
      i++;
      continue;
    }

    // Case 1: Value is on the SAME line after the label
    if (match.rest && !isFooterOrStatusLine(match.rest)) {
      if (!result[match.key]) {
        result[match.key] = match.rest;
      }
      i++;
      continue;
    }

    // Case 2 & 3: Collect consecutive label-only lines into a pending queue
    const pendingKeys = [match.key];
    let j = i + 1;
    while (j < lines.length) {
      const nextMatch = matchTableLabel(lines[j]);
      if (nextMatch && !nextMatch.rest) {
        pendingKeys.push(nextMatch.key);
        j++;
      } else {
        break;
      }
    }

    // Now pair the next N non-label, non-footer lines with pendingKeys in order!
    let k = 0;
    while (k < pendingKeys.length && j < lines.length) {
      const candidate = lines[j];
      if (matchTableLabel(candidate) || isFooterOrStatusLine(candidate)) {
        break;
      }
      const key = pendingKeys[k];
      if (!result[key]) {
        result[key] = candidate;
      }
      k++;
      j++;
    }

    i = j;
  }

  return result;
}

function matchTableLabel(line) {
  const strippedLine = stripToneMarks(line);

  for (const spec of TABLE_FIELD_SPECS) {
    for (const m of spec.matchers) {
      const strippedMatcher = stripToneMarks(m);
      const idx = strippedLine.indexOf(strippedMatcher);
      if (idx !== -1 && idx <= 4) {
        // Slice original line after the matched label length
        const after = sliceAfterStrippedMatch(line, m).replace(/^[\s:：\-]+/, '').trim();
        return { key: spec.key, rest: after };
      }
    }
  }
  return null;
}

function sliceAfterStrippedMatch(originalLine, matcher) {
  // Walk originalLine counting non-tone-mark chars until we pass strippedMatcher
  const target = stripToneMarks(matcher);
  let matched = 0;
  let pos = 0;
  while (pos < originalLine.length && matched < target.length) {
    const ch = originalLine[pos];
    if (!/[\u0E48-\u0E4C]/.test(ch)) {
      if (ch === target[matched]) {
        matched++;
      } else {
        matched = 0;
      }
    }
    pos++;
  }
  // Skip any trailing tone marks immediately following the last char of the label
  while (pos < originalLine.length && /[\u0E48-\u0E4C]/.test(originalLine[pos])) {
    pos++;
  }
  return originalLine.slice(pos);
}

function isFooterOrStatusLine(line) {
  const s = stripToneMarks(line);
  return (
    s.startsWith('คุณยืนยันว่าสนใจรับงาน') ||
    s.startsWith('ใช้ข้อมูลนี้') ||
    s.startsWith('ห้ามส่งต่อ') ||
    s.startsWith('ผู้ให้บริการ') ||
    s.startsWith('ดูคาขออื่น') ||
    s.startsWith('ดูคำขออื่น') ||
    KNOWN_STATUSES.includes(line.trim())
  );
}

function extractFullName(lines, requestId, status, phone) {
  const phoneDigits = phone && /\d{7,}/.test(phone.replace(/\D/g, '')) ? phone.replace(/\D/g, '') : '';
  const contactLower = phone ? phone.toLowerCase() : '';

  // Start AFTER the "คำขอติดต่อกลับ CB-..." header line so website top-bar chrome
  // (e.g. "วิธีใช้งาน", "สำหรับผู้ให้บริการติดตั้ง", browser tabs) is NEVER picked as fullName!
  const headerIdx = lines.findIndex(
    (l) =>
      (requestId && l.toUpperCase().includes(requestId) && !l.includes('เลขอ้างอิง')) ||
      stripToneMarks(l).includes('คาขอติดต่อกลับ') ||
      stripToneMarks(l).includes('คำขอติดต่อกลับ')
  );
  const startIdx = headerIdx >= 0 ? headerIdx + 1 : 0;

  const stopIdx = lines.findIndex(
    (l, idx) =>
      idx >= startIdx &&
      (matchTableLabel(l) ||
        (phoneDigits && l.replace(/\D/g, '').includes(phoneDigits)) ||
        (contactLower && l.toLowerCase().includes(contactLower)))
  );
  const limit = stopIdx > startIdx ? stopIdx : Math.min(lines.length, startIdx + 6);

  for (let i = startIdx; i < limit; i++) {
    let line = lines[i];
    if (!line) continue;
    const s = stripToneMarks(line);
    if (s.includes('คาขอติดต่อกลับ') || s.includes('คำขอติดต่อกลับ')) continue;
    if (s.includes('ผูใหบริการ') || s.includes('โครงการโซลาร') || s.includes('วิธีใชงาน') || s.includes('วิธีใชงา') || s.includes('ผูไดรับสิทธิ') || s.includes('ออกจากระบบ') || s.includes('หนาหลัก')) continue;
    if (requestId && line.toUpperCase().includes(requestId)) continue;
    if (status && line === status) continue;
    if (/^[\d\-\s+()📞☎©®•·?]+$/.test(line)) continue;
    if (/@/.test(line)) continue;
    if (matchTableLabel(line)) continue;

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

const THAI_PROVINCES_77 = [
  'กรุงเทพมหานคร', 'กระบี่', 'กาญจนบุรี', 'กาฬสินธุ์', 'กำแพงเพชร',
  'ขอนแก่น', 'จันทบุรี', 'ฉะเชิงเทรา', 'ชลบุรี', 'ชัยนาท',
  'ชัยภูมิ', 'ชุมพร', 'เชียงราย', 'เชียงใหม่', 'ตรัง',
  'ตราด', 'ตาก', 'นครนายก', 'นครปฐม', 'นครพนม',
  'นครราชสีมา', 'นครศรีธรรมราช', 'นครสวรรค์', 'นนทบุรี', 'นราธิวาส',
  'น่าน', 'บึงกาฬ', 'บุรีรัมย์', 'ปทุมธานี', 'ประจวบคีรีขันธ์',
  'ปราจีนบุรี', 'ปัตตานี', 'พระนครศรีอยุธยา', 'พะเยา', 'พังงา',
  'พัทลุง', 'พิจิตร', 'พิษณุโลก', 'เพชรบุรี', 'เพชรบูรณ์',
  'แพร่', 'ภูเก็ต', 'มหาสารคาม', 'มุกดาหาร', 'แม่ฮ่องสอน',
  'ยโสธร', 'ยะลา', 'ร้อยเอ็ด', 'ระนอง', 'ระยอง',
  'ราชบุรี', 'ลพบุรี', 'ลำปาง', 'ลำพูน', 'เลย',
  'ศรีสะเกษ', 'สกลนคร', 'สงขลา', 'สตูล', 'สมุทรปราการ',
  'สมุทรสงคราม', 'สมุทรสาคร', 'สระแก้ว', 'สระบุรี', 'สิงห์บุรี',
  'สุโขทัย', 'สุพรรณบุรี', 'สุราษฎร์ธานี', 'สุรินทร์', 'หนองคาย',
  'หนองบัวลำภู', 'อ่างทอง', 'อำนาจเจริญ', 'อุดรธานี', 'อุตรดิตถ์',
  'อุทัยธานี', 'อุบลราชธานี'
];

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

/**
 * Auto-corrects OCR-misread province names against the official 77 Thai provinces
 * e.g. "ก่าแพงเพชร", "กําแพงเพชร", "ก๋าแพงเพชร" -> "กำแพงเพชร"
 */
export function normalizeThaiProvince(rawProvince) {
  let clean = String(rawProvince || '')
    .replace(/\u200B|\uFEFF/g, '')
    .replace(/\u0E4D\u0E32/g, 'ำ')
    .replace(/^จ\.?\s*/, '')
    .replace(/^จังหวัด\s*/, '')
    .replace(/[^\u0E00-\u0E7F]/g, '')
    .trim();

  if (!clean) return '';
  if (clean.includes('กรุงเทพ') || clean === 'กทม') return 'กรุงเทพมหานคร';
  if (clean === 'อยุธยา') return 'พระนครศรีอยุธยา';
  if (THAI_PROVINCES_77.includes(clean)) return clean;

  // Normalize common OCR vowel/tone confusions (่า/๋า/้า -> ำ) before fuzzy scoring
  const foldOcr = (s) =>
    s
      .replace(/\u0E4D\u0E32/g, 'ำ')
      .replace(/[่้๊๋]า/g, 'ำ')
      .replace(/[\u0E48-\u0E4C]/g, '');

  const foldedClean = foldOcr(clean);

  // Exact match after folding
  for (const prov of THAI_PROVINCES_77) {
    if (foldOcr(prov) === foldedClean) return prov;
  }

  // Fuzzy Levenshtein match (allow up to 2 edits for names >= 5 chars, 1 edit for shorter names)
  let bestProv = '';
  let bestDist = Infinity;
  for (const prov of THAI_PROVINCES_77) {
    const d = levenshtein(foldedClean, foldOcr(prov));
    if (d < bestDist) {
      bestDist = d;
      bestProv = prov;
    }
  }

  const maxAllowed = foldedClean.length >= 6 ? 2 : foldedClean.length >= 4 ? 1 : 0;
  return bestDist <= maxAllowed ? bestProv : clean;
}

function looksLikeLocation(text) {
  const t = String(text || '').trim();
  if (!t) return false;
  if (/^\d+(?:\.\d+)?\s*kW$/i.test(t)) return false;
  if (/^(?:ขายไฟ|ไม่ขายไฟ|ขอสินเชื่อ|ไม่ขอสินเชื่อ|ยังไม่ระบุ|บนหลังคา|พื้นดิน)/.test(t)) return false;
  if (/(?:อ\.|อำเภอ|เขต)\s*[^\s]+/.test(t)) return true;
  if (/(?:จ\.|จังหวัด)\s*[^\s]+/.test(t)) return true;
  if (t.includes('กรุงเทพ')) return true;
  // Also check if the last token matches one of the 77 official Thai provinces
  const tokens = t.split(/\s+/).filter(Boolean);
  const lastToken = tokens[tokens.length - 1] || '';
  if (lastToken.length >= 3) {
    const prov = normalizeThaiProvince(lastToken);
    if (THAI_PROVINCES_77.includes(prov)) return true;
  }
  return false;
}

export function parseLocationParts(location) {
  const loc = String(location || '').replace(/\u0E4D\u0E32/g, 'ำ').trim();
  if (!loc) return { district: '', province: '' };

  let district = '';
  let province = '';

  const distMatch = loc.match(/(?:อ\.|อำเภอ|เขต)\s*(.+?)(?=\s*(?:จ[.,\s]|จังหวัด|กรุงเทพ)|$)/);
  if (distMatch) {
    district = distMatch[1].replace(/,\s*$/, '').trim();
  }

  // Match จ. / จ, / จ (space) / จังหวัด
  const provMatch = loc.match(/(?:จ\.|จ,|จ\s+|จังหวัด)\s*([^\s,]+)/);
  if (provMatch) {
    province = normalizeThaiProvince(provMatch[1].trim());
  } else if (loc.includes('กรุงเทพ')) {
    province = 'กรุงเทพมหานคร';
  } else {
    // Fallback: check last word of location against all 77 official Thai provinces
    const tokens = loc.split(/\s+/).filter(Boolean);
    const lastToken = tokens[tokens.length - 1] || '';
    if (lastToken.length >= 3) {
      const candidate = normalizeThaiProvince(lastToken);
      if (THAI_PROVINCES_77.includes(candidate)) {
        province = candidate;
      }
    }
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
