/**
 * Google Apps Script API Client
 * Uses Content-Type: text/plain;charset=utf-8 to avoid CORS preflight (OPTIONS) issues on GitHub Pages
 */
import { getGasUrl, loadLocalDemoRecords, saveLocalDemoRecords } from './config.js';

export function isConnectedMode() {
  return Boolean(getGasUrl());
}

async function gasGet(params = {}) {
  const baseUrl = getGasUrl();
  if (!baseUrl) throw new Error('ยังไม่ได้ตั้งค่า Google Apps Script Web App URL');

  const qs = new URLSearchParams(params).toString();
  const url = qs ? `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}${qs}` : baseUrl;

  const res = await fetch(url, {
    method: 'GET',
    redirect: 'follow'
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} จาก Google Apps Script`);
  }

  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.error || 'เกิดข้อผิดพลาดจาก Google Apps Script');
  }
  return data;
}

async function gasPost(payload) {
  const baseUrl = getGasUrl();
  if (!baseUrl) throw new Error('ยังไม่ได้ตั้งค่า Google Apps Script Web App URL');

  const res = await fetch(baseUrl, {
    method: 'POST',
    redirect: 'follow',
    headers: {
      'Content-Type': 'text/plain;charset=utf-8'
    },
    body: JSON.stringify(payload)
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} จาก Google Apps Script`);
  }

  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.error || 'เกิดข้อผิดพลาดจาก Google Apps Script');
  }
  return data;
}

export async function pingBackend() {
  return gasGet({ action: 'ping' });
}

export async function fetchAllRecords() {
  if (!isConnectedMode()) {
    return loadLocalDemoRecords();
  }
  const res = await gasGet({ action: 'list' });
  return res.data || [];
}

export async function runGoogleDriveOcr(imageBase64, mimeType = 'image/jpeg') {
  const res = await gasPost({
    action: 'ocr',
    imageBase64,
    mimeType
  });
  return res.text || '';
}

export async function saveRecordsBatch(records, duplicateMode = 'overwrite') {
  if (!isConnectedMode()) {
    // Local Demo Mode persistence
    const existing = loadLocalDemoRecords();
    const map = new Map(existing.map((r) => [String(r.requestId).toUpperCase(), r]));
    const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
    let inserted = 0;
    let updated = 0;
    let skipped = 0;

    for (const rec of records) {
      const id = String(rec.requestId || '').trim().toUpperCase() || `DEMO-${Date.now()}`;
      const normalized = { ...rec, requestId: id, updatedAt: now };
      if (map.has(id)) {
        if (duplicateMode === 'overwrite') {
          normalized.importedAt = map.get(id).importedAt || now;
          map.set(id, normalized);
          updated++;
        } else {
          skipped++;
        }
      } else {
        normalized.importedAt = now;
        map.set(id, normalized);
        inserted++;
      }
    }

    const merged = Array.from(map.values());
    saveLocalDemoRecords(merged);
    return { ok: true, inserted, updated, skipped, totalRecords: merged.length };
  }

  return gasPost({
    action: 'saveBatch',
    records,
    duplicateMode
  });
}

export async function updateSingleRecord(record) {
  if (!isConnectedMode()) {
    const existing = loadLocalDemoRecords();
    const idx = existing.findIndex(
      (r) => String(r.requestId).toUpperCase() === String(record.requestId).toUpperCase()
    );
    if (idx === -1) throw new Error('ไม่พบข้อมูลที่ต้องการแก้ไข');
    existing[idx] = {
      ...existing[idx],
      ...record,
      updatedAt: new Date().toISOString().slice(0, 19).replace('T', ' ')
    };
    saveLocalDemoRecords(existing);
    return { ok: true, record: existing[idx] };
  }

  return gasPost({
    action: 'update',
    record
  });
}

export async function deleteSingleRecord(requestId) {
  if (!isConnectedMode()) {
    const existing = loadLocalDemoRecords();
    const filtered = existing.filter(
      (r) => String(r.requestId).toUpperCase() !== String(requestId).toUpperCase()
    );
    saveLocalDemoRecords(filtered);
    return { ok: true, deleted: requestId };
  }

  return gasPost({
    action: 'delete',
    requestId
  });
}
