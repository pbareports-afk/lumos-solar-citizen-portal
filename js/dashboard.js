/**
 * Dashboard Module — KPIs, Chart.js Analytics, and Recent Registrants
 */

const chartInstances = {};

const PALETTE = [
  '#001F3F',
  '#FFD700',
  '#2563EB',
  '#10B981',
  '#F59E0B',
  '#6366F1',
  '#0EA5E9',
  '#14B8A6',
  '#64748B',
  '#EC4899'
];

export function renderDashboard(records = []) {
  // Exclude blank placeholder rows (e.g. MANUAL-... with no name and no phone) from Dashboard analytics & recent list
  const validRecords = records.filter(
    (r) => String(r.fullName || '').trim() || String(r.phone || '').trim() || /^CB-/i.test(String(r.requestId || '').trim())
  );
  updateKpis(validRecords);
  renderCharts(validRecords);
  renderRecentTable(validRecords);
}

function updateKpis(records) {
  const total = records.length;
  const provinces = new Set(records.map((r) => r.province || 'ไม่ระบุ').filter((p) => p && p !== 'ไม่ระบุ'));
  const totalKw = records.reduce((sum, r) => sum + (Number(r.systemSizeKw) || 0), 0);
  const avgKw = total > 0 ? totalKw / total : 0;

  const contacted = records.filter((r) => String(r.status || '').includes('ติดต่อแล้ว')).length;
  const contactedPct = total > 0 ? Math.round((contacted / total) * 100) : 0;

  const sellPower = records.filter((r) => {
    const v = String(r.excessPower || '').trim();
    return v === 'ขายไฟ' || (v.includes('ขาย') && !v.includes('ไม่ขาย'));
  }).length;

  const wantLoan = records.filter((r) => {
    const v = String(r.bankLoan || '').trim();
    return v.includes('ขอสินเชื่อ') && !v.includes('ไม่ขอ');
  }).length;

  setText('kpiTotal', total.toLocaleString('th-TH'));
  setText('kpiTotalMeta', `ครอบคลุม ${provinces.size} จังหวัด`);

  setText('kpiTotalKw', `${formatNumber(totalKw)} kW`);
  setText('kpiAvgKw', `เฉลี่ย ${formatNumber(avgKw)} kW / ราย`);

  setText('kpiContacted', contacted.toLocaleString('th-TH'));
  setText('kpiContactedPct', `${contactedPct}% ของทั้งหมด`);

  setText('kpiSellPower', sellPower.toLocaleString('th-TH'));
  setText('kpiLoanMeta', `ขอสินเชื่อธนาคาร ${wantLoan.toLocaleString('th-TH')} ราย`);
}

function renderCharts(records) {
  if (!window.Chart) return;

  // 1. Top 10 Provinces
  const provCounts = countBy(records, (r) => r.province || 'ไม่ระบุจังหวัด');
  const topProv = Object.entries(provCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10);

  upsertChart('chartProvince', {
    type: 'bar',
    data: {
      labels: topProv.length ? topProv.map(([k]) => k) : ['ไม่มีข้อมูล'],
      datasets: [
        {
          label: 'จำนวนผู้ลงทะเบียน',
          data: topProv.length ? topProv.map(([, v]) => v) : [0],
          backgroundColor: '#001F3F',
          borderRadius: 6
        }
      ]
    },
    options: {
      indexAxis: 'y',
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { beginAtZero: true, ticks: { precision: 0 } }
      }
    }
  });

  // 2. System Size (kW) — shorten verbose "ยังไม่ระบุ ให้ผู้ให้บริการช่วยประเมิน" for clean chart axis labels
  const sizeCounts = countBy(records, (r) => {
    const raw = String(r.systemSize || '').trim();
    if (!raw || raw.startsWith('ยังไม่ระบุ')) return 'ยังไม่ระบุ';
    return r.systemSizeKw ? `${r.systemSizeKw} kW` : raw;
  });
  const sortedSizes = Object.entries(sizeCounts).sort((a, b) => {
    const numA = parseFloat(a[0]) || 9999;
    const numB = parseFloat(b[0]) || 9999;
    return numA - numB;
  });

  upsertChart('chartSystemSize', {
    type: 'bar',
    data: {
      labels: sortedSizes.length ? sortedSizes.map(([k]) => k) : ['ไม่มีข้อมูล'],
      datasets: [
        {
          label: 'จำนวน (ราย)',
          data: sortedSizes.length ? sortedSizes.map(([, v]) => v) : [0],
          backgroundColor: '#FFD700',
          borderColor: '#001F3F',
          borderWidth: 1,
          borderRadius: 6
        }
      ]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        y: { beginAtZero: true, ticks: { precision: 0 } }
      }
    }
  });

  // 3. Installation Type
  const installCounts = countBy(records, (r) => r.installType || 'ไม่ระบุ');
  const installEntries = Object.entries(installCounts).sort((a, b) => b[1] - a[1]);

  upsertChart('chartInstallType', {
    type: 'doughnut',
    data: {
      labels: installEntries.length ? installEntries.map(([k]) => k) : ['ไม่มีข้อมูล'],
      datasets: [
        {
          data: installEntries.length ? installEntries.map(([, v]) => v) : [1],
          backgroundColor: installEntries.length ? PALETTE : ['#E2E8F0']
        }
      ]
    },
    options: doughnutOptions()
  });

  // 4. Excess Power
  const excessCounts = countBy(records, (r) => r.excessPower || 'ไม่ระบุ');
  const excessEntries = Object.entries(excessCounts).sort((a, b) => b[1] - a[1]);

  upsertChart('chartExcessPower', {
    type: 'doughnut',
    data: {
      labels: excessEntries.length ? excessEntries.map(([k]) => k) : ['ไม่มีข้อมูล'],
      datasets: [
        {
          data: excessEntries.length ? excessEntries.map(([, v]) => v) : [1],
          backgroundColor: excessEntries.length ? ['#10B981', '#001F3F', '#94A3B8'] : ['#E2E8F0']
        }
      ]
    },
    options: doughnutOptions()
  });

  // 5. Bank Loan
  const loanCounts = countBy(records, (r) => r.bankLoan || 'ไม่ระบุ');
  const loanEntries = Object.entries(loanCounts).sort((a, b) => b[1] - a[1]);

  upsertChart('chartBankLoan', {
    type: 'doughnut',
    data: {
      labels: loanEntries.length ? loanEntries.map(([k]) => k) : ['ไม่มีข้อมูล'],
      datasets: [
        {
          data: loanEntries.length ? loanEntries.map(([, v]) => v) : [1],
          backgroundColor: loanEntries.length ? ['#2563EB', '#F59E0B', '#94A3B8'] : ['#E2E8F0']
        }
      ]
    },
    options: doughnutOptions()
  });
}

function renderRecentTable(records) {
  const tbody = document.getElementById('dashboardRecentBody');
  const cardsEl = document.getElementById('dashboardRecentCards');
  if (!tbody) return;

  if (!records.length) {
    tbody.innerHTML = '<tr><td colspan="7" class="empty-cell">ยังไม่มีข้อมูลผู้ลงทะเบียน — ไปที่เมนู "นำเข้าไฟล์ PDF / Word" เพื่อเริ่มต้น</td></tr>';
    if (cardsEl) {
      cardsEl.innerHTML = '<div class="empty-cell">ยังไม่มีข้อมูลผู้ลงทะเบียน</div>';
    }
    return;
  }

  // Sort strictly by latest importedAt / updatedAt descending so newest records always appear on top
  const recent = [...records]
    .sort((a, b) => {
      const ta = String(a.updatedAt || a.importedAt || '');
      const tb = String(b.updatedAt || b.importedAt || '');
      return tb.localeCompare(ta);
    })
    .slice(0, 8);

  tbody.innerHTML = recent
    .map(
      (r) => `
      <tr>
        <td><span class="ref-code">${escapeHtml(r.requestId)}</span></td>
        <td><strong>${escapeHtml(r.fullName)}</strong></td>
        <td><a class="phone-link" href="${r.phone && r.phone.includes('@') ? 'mailto:' : 'tel:'}${escapeHtml(r.phone)}">${escapeHtml(r.phone)}</a></td>
        <td>${escapeHtml(r.location)}</td>
        <td><strong>${escapeHtml(r.systemSize)}</strong></td>
        <td>${renderStatusBadge(r.status)}</td>
        <td>${escapeHtml(r.confirmDeadline)}</td>
      </tr>
    `
    )
    .join('');

  if (cardsEl) {
    cardsEl.innerHTML = recent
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
              <span class="reg-card-val">${escapeHtml(r.location || '-')}</span>
            </div>
            <div class="reg-card-field">
              <span class="reg-card-label">ขนาดระบบ</span>
              <span class="reg-card-val"><strong>${escapeHtml(r.systemSize || '-')}</strong></span>
            </div>
            <div class="reg-card-field full">
              <span class="reg-card-label">ยืนยันการติดต่อภายใน</span>
              <span class="reg-card-val">${escapeHtml(r.confirmDeadline || '-')}</span>
            </div>
          </div>
        </div>
      `
      )
      .join('');
    if (window.lucide) window.lucide.createIcons({ nodes: [cardsEl] });
  }
}

function upsertChart(canvasId, config) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  if (chartInstances[canvasId]) {
    chartInstances[canvasId].destroy();
  }
  chartInstances[canvasId] = new window.Chart(canvas.getContext('2d'), config);
}

function doughnutOptions() {
  return {
    responsive: true,
    maintainAspectRatio: false,
    cutout: '58%',
    plugins: {
      legend: {
        position: 'bottom',
        labels: { boxWidth: 12, padding: 12, font: { family: 'IBM Plex Sans Thai', size: 12 } }
      }
    }
  };
}

function countBy(arr, fn) {
  const map = {};
  for (const item of arr) {
    const key = String(fn(item) || 'ไม่ระบุ').trim();
    map[key] = (map[key] || 0) + 1;
  }
  return map;
}

function formatNumber(n) {
  return Number(n || 0).toLocaleString('th-TH', { maximumFractionDigits: 1 });
}

function setText(id, val) {
  const el = document.getElementById(id);
  if (el) el.textContent = val;
}

export function renderStatusBadge(status) {
  const s = String(status || '').trim();
  if (!s) return '<span class="badge badge-gray">ไม่ระบุ</span>';
  if (s.includes('ติดต่อแล้ว') || s.includes('ยืนยัน')) {
    return `<span class="badge badge-green">${escapeHtml(s)}</span>`;
  }
  if (s.includes('รอ') || s.includes('ยังไม่')) {
    return `<span class="badge badge-amber">${escapeHtml(s)}</span>`;
  }
  if (s.includes('ยกเลิก') || s.includes('หมดอายุ')) {
    return `<span class="badge badge-red">${escapeHtml(s)}</span>`;
  }
  return `<span class="badge badge-blue">${escapeHtml(s)}</span>`;
}

export function escapeHtml(str) {
  return String(str === undefined || str === null ? '' : str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
