/**
 * Lumos Solar — ระบบบันทึกผู้ลงทะเบียนโครงการโซลาร์ภาคประชาชน
 * Google Apps Script Backend (100% FREE — Google Sheets DB + Google Drive OCR)
 *
 * วิธีตั้งค่า:
 * 1. สร้าง Google Sheet ใหม่ -> เมนู Extensions (ส่วนขยาย) -> Apps Script
 * 2. วางโค้ดนี้ทั้งหมดลงในไฟล์ Code.gs แล้วกดบันทึก
 * 3. ทางซ้ายมือ กด "+" ข้าง Services (บริการ) -> เลือก "Drive API" -> กด Add (เพิ่ม)
 * 4. กด Deploy -> New deployment -> เลือก Web app
 *    - Execute as: Me (ตัวฉันเอง)
 *    - Who has access: Anyone (ทุกคน)
 * 5. คัดลอก Web App URL ไปวางในหน้า "ตั้งค่า" ของเว็บ GitHub Pages
 */

var SHEET_NAME = 'Registrants';

var HEADERS = [
  'รหัสคำขอติดต่อกลับ',       // 0: requestId
  'สถานะคำขอ',               // 1: status
  'ชื่อ-นามสกุล',             // 2: fullName
  'เบอร์โทรศัพท์',            // 3: phone
  'พื้นที่ติดตั้ง',             // 4: location
  'อำเภอ/เขต',               // 5: district
  'จังหวัด',                  // 6: province
  'รูปแบบการติดตั้ง',          // 7: installType
  'ขนาดระบบที่วางแผน',        // 8: systemSize
  'ขนาด (kW)',               // 9: systemSizeKw
  'ขายไฟส่วนเกิน',            // 10: excessPower
  'สินเชื่อธนาคาร',           // 11: bankLoan
  'ช่วงเวลาสะดวกให้ติดต่อกลับ', // 12: callbackTime
  'ยืนยันการติดต่อภายใน',      // 13: confirmDeadline
  'ดูข้อมูลได้ถึง',            // 14: viewableUntil
  'วันที่ยืนยันสนใจรับงาน',     // 15: interestConfirmedDate
  'ผู้ให้บริการ',              // 16: provider
  'ไฟล์ต้นทาง',               // 17: sourceFile
  'วันที่บันทึกเข้าระบบ',      // 18: importedAt
  'อัปเดตล่าสุด'               // 19: updatedAt
];

var FIELD_KEYS = [
  'requestId',
  'status',
  'fullName',
  'phone',
  'location',
  'district',
  'province',
  'installType',
  'systemSize',
  'systemSizeKw',
  'excessPower',
  'bankLoan',
  'callbackTime',
  'confirmDeadline',
  'viewableUntil',
  'interestConfirmedDate',
  'provider',
  'sourceFile',
  'importedAt',
  'updatedAt'
];

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) ? e.parameter.action : 'list';

    if (action === 'ping') {
      return jsonResponse({
        ok: true,
        service: 'Lumos Solar Citizen Portal API',
        driveOcrAvailable: isDriveApiEnabled_(),
        timestamp: new Date().toISOString()
      });
    }

    if (action === 'list') {
      var rows = getAllRecords_();
      return jsonResponse({ ok: true, data: rows, total: rows.length });
    }

    return jsonResponse({ ok: false, error: 'Unknown GET action: ' + action });
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || String(err) });
  }
}

function doPost(e) {
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse({ ok: false, error: 'Empty request body' });
    }

    var payload = JSON.parse(e.postData.contents);
    var action = payload.action || '';

    switch (action) {
      case 'ocr':
        return handleOcr_(payload);
      case 'saveBatch':
        return handleSaveBatch_(payload);
      case 'update':
        return handleUpdate_(payload);
      case 'delete':
        return handleDelete_(payload);
      case 'list':
        var rows = getAllRecords_();
        return jsonResponse({ ok: true, data: rows, total: rows.length });
      default:
        return jsonResponse({ ok: false, error: 'Unknown POST action: ' + action });
    }
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message || String(err) });
  }
}

/**
 * 100% FREE OCR using Google Drive's built-in Thai OCR engine
 * Converts base64 image -> temporary Google Doc -> extracts text -> deletes temp Doc
 */
function handleOcr_(payload) {
  if (!isDriveApiEnabled_()) {
    return jsonResponse({
      ok: false,
      error: 'ยังไม่ได้เปิดใช้งาน Drive API ใน Apps Script (ไปที่ Services > + > Drive API > Add)'
    });
  }

  var base64Data = payload.imageBase64 || '';
  var mimeType = payload.mimeType || 'image/jpeg';

  if (!base64Data) {
    return jsonResponse({ ok: false, error: 'ไม่พบข้อมูลรูปภาพสำหรับทำ OCR' });
  }

  // Strip data URL prefix if present
  var commaIdx = base64Data.indexOf(',');
  if (commaIdx !== -1) {
    base64Data = base64Data.substring(commaIdx + 1);
  }

  var decoded = Utilities.base64Decode(base64Data);
  var ext = mimeType.indexOf('png') !== -1 ? 'png' : 'jpg';
  var blob = Utilities.newBlob(decoded, mimeType, 'ocr_input_' + Date.now() + '.' + ext);

  var docId = null;
  try {
    var tempName = 'lumos_tmp_ocr_' + Date.now();

    if (typeof Drive.Files.create === 'function') {
      // Drive API v3 (default in modern Apps Script)
      var created = Drive.Files.create(
        { name: tempName, mimeType: MimeType.GOOGLE_DOCS },
        blob,
        { ocrLanguage: 'th' }
      );
      docId = created.id;
    } else if (typeof Drive.Files.insert === 'function') {
      // Drive API v2 fallback
      var inserted = Drive.Files.insert(
        { title: tempName, mimeType: MimeType.GOOGLE_DOCS },
        blob,
        { ocr: true, ocrLanguage: 'th' }
      );
      docId = inserted.id;
    } else {
      throw new Error('Drive API ไม่รองรับการสร้างไฟล์ OCR');
    }

    var doc = DocumentApp.openById(docId);
    var text = doc.getBody().getText() || '';

    return jsonResponse({
      ok: true,
      text: text
    });
  } finally {
    if (docId) {
      try {
        Drive.Files.remove(docId);
      } catch (cleanupErr) {
        try {
          DriveApp.getFileById(docId).setTrashed(true);
        } catch (ignore) {}
      }
    }
  }
}

/**
 * Batch save with duplicate detection by requestId (CB-...)
 * payload.records: Array of record objects
 * payload.duplicateMode: 'skip' | 'overwrite' (default: 'overwrite')
 */
function handleSaveBatch_(payload) {
  var records = payload.records || [];
  var duplicateMode = payload.duplicateMode || 'overwrite';

  if (!Array.isArray(records) || records.length === 0) {
    return jsonResponse({ ok: false, error: 'ไม่มีข้อมูลสำหรับบันทึก' });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(20000);

  try {
    var sheet = getOrCreateSheet_();
    var lastRow = sheet.getLastRow();
    var existingMap = {};

    if (lastRow > 1) {
      var existingIds = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (var i = 0; i < existingIds.length; i++) {
        var idVal = String(existingIds[i][0] || '').trim().toUpperCase();
        if (idVal) {
          existingMap[idVal] = i + 2; // 1-based sheet row index
        }
      }
    }

    var nowStr = formatThaiTimestamp_(new Date());
    var insertedCount = 0;
    var updatedCount = 0;
    var skippedCount = 0;
    var newRows = [];

    for (var r = 0; r < records.length; r++) {
      var rec = records[r] || {};
      var reqId = String(rec.requestId || '').trim().toUpperCase();

      // Auto-generate fallback key only if completely missing
      if (!reqId) {
        reqId = 'MANUAL-' + Date.now() + '-' + r;
      }
      rec.requestId = reqId;
      rec.updatedAt = nowStr;

      var existingRowIdx = existingMap[reqId];

      if (existingRowIdx) {
        if (duplicateMode === 'overwrite' || rec._overwrite === true) {
          // Preserve original importedAt
          var origImportedAt = sheet.getRange(existingRowIdx, 19).getValue();
          rec.importedAt = origImportedAt ? String(origImportedAt) : nowStr;
          var updateRowValues = recordToRow_(rec);
          sheet.getRange(existingRowIdx, 1, 1, HEADERS.length).setValues([updateRowValues]);
          updatedCount++;
        } else {
          skippedCount++;
        }
      } else {
        rec.importedAt = rec.importedAt || nowStr;
        newRows.push(recordToRow_(rec));
        // Track in map so duplicates inside the same batch are also caught
        existingMap[reqId] = lastRow + newRows.length;
        insertedCount++;
      }
    }

    if (newRows.length > 0) {
      var startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, newRows.length, HEADERS.length).setValues(newRows);
      // Force phone column (col 4) as plain text so leading 0 is never stripped
      sheet.getRange(startRow, 4, newRows.length, 1).setNumberFormat('@');
    }

    return jsonResponse({
      ok: true,
      inserted: insertedCount,
      updated: updatedCount,
      skipped: skippedCount,
      totalRecords: sheet.getLastRow() - 1
    });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Update a single record by requestId
 */
function handleUpdate_(payload) {
  var rec = payload.record;
  if (!rec || !rec.requestId) {
    return jsonResponse({ ok: false, error: 'ต้องระบุรหัสคำขอติดต่อกลับ (requestId)' });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    var sheet = getOrCreateSheet_();
    var targetId = String(rec.requestId).trim().toUpperCase();
    var lastRow = sheet.getLastRow();

    if (lastRow <= 1) {
      return jsonResponse({ ok: false, error: 'ไม่พบข้อมูลรหัส ' + targetId });
    }

    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim().toUpperCase() === targetId) {
        var rowIdx = i + 2;
        var origImportedAt = sheet.getRange(rowIdx, 19).getValue();
        rec.requestId = targetId;
        rec.importedAt = origImportedAt ? String(origImportedAt) : formatThaiTimestamp_(new Date());
        rec.updatedAt = formatThaiTimestamp_(new Date());

        sheet.getRange(rowIdx, 1, 1, HEADERS.length).setValues([recordToRow_(rec)]);
        sheet.getRange(rowIdx, 4, 1, 1).setNumberFormat('@');
        return jsonResponse({ ok: true, updated: true, record: rec });
      }
    }

    return jsonResponse({ ok: false, error: 'ไม่พบข้อมูลรหัส ' + targetId });
  } finally {
    lock.releaseLock();
  }
}

/**
 * Delete a single record by requestId
 */
function handleDelete_(payload) {
  var targetId = String(payload.requestId || '').trim().toUpperCase();
  if (!targetId) {
    return jsonResponse({ ok: false, error: 'ต้องระบุ requestId ที่ต้องการลบ' });
  }

  var lock = LockService.getScriptLock();
  lock.waitLock(15000);

  try {
    var sheet = getOrCreateSheet_();
    var lastRow = sheet.getLastRow();
    if (lastRow <= 1) {
      return jsonResponse({ ok: false, error: 'ไม่พบข้อมูล' });
    }

    var ids = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
    for (var i = 0; i < ids.length; i++) {
      if (String(ids[i][0] || '').trim().toUpperCase() === targetId) {
        sheet.deleteRow(i + 2);
        return jsonResponse({ ok: true, deleted: targetId });
      }
    }

    return jsonResponse({ ok: false, error: 'ไม่พบข้อมูลรหัส ' + targetId });
  } finally {
    lock.releaseLock();
  }
}

function getAllRecords_() {
  var sheet = getOrCreateSheet_();
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) {
    return [];
  }

  var values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getDisplayValues();
  var records = [];

  for (var i = 0; i < values.length; i++) {
    var row = values[i];
    if (!row[0] && !row[2]) continue; // skip completely empty rows
    var obj = {};
    for (var c = 0; c < FIELD_KEYS.length; c++) {
      var key = FIELD_KEYS[c];
      if (key === 'systemSizeKw') {
        var num = parseFloat(String(row[c] || '').replace(/[^0-9.]/g, ''));
        obj[key] = isNaN(num) ? 0 : num;
      } else {
        obj[key] = String(row[c] || '').trim();
      }
    }
    records.push(obj);
  }

  return records;
}

function getOrCreateSheet_() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var sheet = ss.getSheetByName(SHEET_NAME);

  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }

  if (sheet.getLastRow() === 0) {
    sheet.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]);
    var headerRange = sheet.getRange(1, 1, 1, HEADERS.length);
    headerRange.setBackground('#001F3F');
    headerRange.setFontColor('#FFFFFF');
    headerRange.setFontWeight('bold');
    sheet.setFrozenRows(1);
    sheet.getRange('D:D').setNumberFormat('@'); // Phone number as text
  }

  return sheet;
}

function recordToRow_(rec) {
  return FIELD_KEYS.map(function (key) {
    var val = rec[key];
    if (key === 'systemSizeKw') {
      var num = parseFloat(String(val || '').replace(/[^0-9.]/g, ''));
      return isNaN(num) ? 0 : num;
    }
    if (key === 'phone') {
      // Prefix apostrophe if needed? Setting numberFormat('@') handles it cleanly
      return String(val || '').trim();
    }
    return String(val === undefined || val === null ? '' : val).trim();
  });
}

function isDriveApiEnabled_() {
  return typeof Drive !== 'undefined' && Drive.Files && (typeof Drive.Files.create === 'function' || typeof Drive.Files.insert === 'function');
}

function formatThaiTimestamp_(date) {
  return Utilities.formatDate(date, 'Asia/Bangkok', 'yyyy-MM-dd HH:mm:ss');
}

function jsonResponse(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}
