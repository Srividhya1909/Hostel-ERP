/* ============================================================
   admin-section.js
   Single controller for every Admin Portal module page.
   Each page sets window.ADMIN_SECTION before loading this file:

     students | wardens | security | rooms
     approvals | reports | audit

   Every module renders a searchable list and a "View Details"
   modal; wardens additionally get the registration approval
   workflow, and reports shows approved Outpass / Leave counts.

   Data source: the existing Express + CSV backend under
   /api/admin-management. No Warden, Student or Gatekeeper
   endpoint is touched.
   ============================================================ */

const ADMIN_API = (window.location.port === '3000') ? '' : 'http://localhost:3000';
const ADMIN_HEADERS = () => ({
  'Content-Type': 'application/json',
  'x-admin-id': localStorage.getItem('hostelERP_adminSession') || ''
});

const SECTION = window.ADMIN_SECTION || 'students';
const REPORT_TIME_ZONE = 'Asia/Kolkata';

/* ------------------------------------------------------------
   Module definitions
   ------------------------------------------------------------ */
const DEFINITIONS = {
  students: {
    title: 'Student Details',
    icon: 'fa-users',
    key: 'admission_no',
    type: 'users',
    searchHint: 'Search by name, admission no, roll no, department or room...',
    cols: [
      { k: 'admission_no', t: 'Admission No' },
      { k: 'roll_no', t: 'Roll No' },
      { k: 'full_name', t: 'Name' },
      { k: 'department', t: 'Department' },
      { k: 'year', t: 'Year' },
      { k: 'room_no', t: 'Room' },
      { k: 'phone_no', t: 'Phone' },
      { k: 'status', t: 'Status', pill: true }
    ],
    statuses: ['Approved', 'Pending', 'Rejected', 'Inactive']
  },
  wardens: {
    title: 'Warden Details',
    icon: 'fa-user-tie',
    key: 'employee_id',
    type: 'users',
    searchHint: 'Search by name, employee ID, department or email...',
    cols: [
      { k: 'employee_id', t: 'Employee ID' },
      { k: 'full_name', t: 'Name' },
      { k: 'department', t: 'Department / Block' },
      { k: 'shift', t: 'Shift' },
      { k: 'email', t: 'Email' },
      { k: 'phone_no', t: 'Phone' },
      { k: 'status', t: 'Status', pill: true }
    ],
    statuses: ['Active', 'Pending', 'Rejected', 'Inactive']
  },
  security: {
    title: 'Gatekeeper Details',
    icon: 'fa-shield-halved',
    key: 'gatekeeper_id',
    type: 'users',
    searchHint: 'Search by name, gatekeeper ID, gate or shift...',
    cols: [
      { k: 'gatekeeper_id', t: 'Gatekeeper ID' },
      { k: 'full_name', t: 'Name' },
      { k: 'role', t: 'Role' },
      { k: 'shift', t: 'Shift' },
      { k: 'gate', t: 'Gate' },
      { k: 'phone_no', t: 'Phone' },
      { k: 'status', t: 'Status', pill: true }
    ],
    statuses: ['Active', 'Inactive']
  },
  rooms: {
    title: 'Hostel Infrastructure Management',
    icon: 'fa-bed',
    key: 'room_id',
    type: 'entity',
    searchHint: 'Search by room number, block or status...',
    cols: [
      { k: 'room_id', t: 'Room' },
      { k: 'block', t: 'Block' },
      { k: 'floor', t: 'Floor' },
      { k: 'capacity', t: 'Occupancy / Capacity' },
      { k: 'occupied', t: 'Occupied' },
      { k: 'occupants', t: 'Occupants' },
      { k: 'status', t: 'Status', pill: true }
    ],
    formFields: ['room_id', 'block', 'floor', 'capacity'],
    statuses: ['Available', 'Partially Filled', 'Full', 'Maintenance']
  },
  audit: {
    title: 'Audit Logs',
    icon: 'fa-clipboard-list',
    key: 'id',
    type: 'readonly',
    searchHint: 'Search by admin, action or entity...',
    cols: [
      { k: 'created_at', t: 'When', date: true },
      { k: 'admin_id', t: 'Admin' },
      { k: 'action', t: 'Action' },
      { k: 'entity', t: 'Module' },
      { k: 'entity_id', t: 'Record' },
      { k: 'details', t: 'Details' }
    ]
  }
};

const USER_EXPORT_FIELDS = {
  students: [
    'admission_no', 'roll_no', 'full_name', 'gender', 'email', 'phone_no',
    'department', 'year', 'parents_phone', 'address', 'id_proof',
    'passport_photo', 'room_no', 'status', 'approved_by', 'approved_date',
    'created_at', 'rejection_reason'
  ],
  wardens: [
    'employee_id', 'full_name', 'department', 'shift', 'email', 'phone_no',
    'address', 'id_proof', 'created_at', 'status', 'approved_by',
    'approved_date', 'rejection_reason'
  ],
  security: [
    'gatekeeper_id', 'full_name', 'role', 'shift', 'phone_no', 'gate',
    'status', 'created_at'
  ]
};

let data = {};          /* /api/admin-management payload */
let overviewData = {};  /* /api/admin-management/overview payload */

/* ------------------------------------------------------------
   Small helpers
   ------------------------------------------------------------ */
function esc(v) {
  return String(v === undefined || v === null ? '' : v)
    .replace(/[&<>'"]/g, m => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[m]));
}

function pillClass(status) {
  const s = String(status || '').trim().toLowerCase();
  if (s === 'approved' || s === 'active' || s === 'available') return 'pill pill-approved';
  if (s === 'pending' || s === 'partially filled' || s === 'maintenance') return 'pill pill-pending';
  if (s === 'rejected' || s === 'inactive' || s === 'full') return 'pill pill-rejected';
  return 'pill pill-neutral';
}

function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (isNaN(d)) return esc(value);
  return d.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
}

function notify(type, title, message) {
  if (typeof showToast === 'function') showToast(type, title, message || '');
  else alert(`${title}\n\n${message || ''}`);
}

function el(id) { return document.getElementById(id); }

async function api(url, options = {}) {
  const res = await fetch(`${ADMIN_API}${url}`, { headers: ADMIN_HEADERS(), ...options });
  let body = {};
  try { body = await res.json(); } catch (e) { body = {}; }
  if (!res.ok || body.success === false) {
    throw new Error(body.message || `Request failed (${res.status}).`);
  }
  return body;
}

/* ------------------------------------------------------------
   Data loading
   ------------------------------------------------------------ */
async function loadManagement() {
  data = await api('/api/admin-management');
}

async function loadOverview() {
  const body = await api('/api/admin-management/overview');
  overviewData = body.overview || {};
}

function userExportColumns(rows) {
  const keys = new Set(USER_EXPORT_FIELDS[SECTION] || []);
  rows.forEach(row => Object.keys(row || {}).forEach(key => keys.add(key)));
  return [...keys].filter(key => !/password|hash/i.test(key));
}

function exportValue(row, key) {
  const value = row[key];
  if (SECTION === 'students' && key === 'room_no' && !String(value || '').trim()) {
    return 'Not Allocated';
  }
  if (value === undefined || value === null) return '';
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

function exportHeader(key) {
  return key.replace(/_/g, ' ').replace(/\b\w/g, char => char.toUpperCase());
}

function downloadFile(filename, contents, type) {
  const url = URL.createObjectURL(new Blob([contents], { type }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function exportUsersCsv() {
  const rows = data[SECTION] || [];
  const columns = userExportColumns(rows);
  const csv = [
    columns.map(exportHeader).map(value => `"${value.replace(/"/g, '""')}"`).join(','),
    ...rows.map(row => columns.map(key => `"${exportValue(row, key).replace(/"/g, '""')}"`).join(','))
  ].join('\r\n');

  downloadFile(
    `hostelerp-${SECTION}-${new Date().toISOString().slice(0, 10)}.csv`,
    `\uFEFF${csv}`,
    'text/csv;charset=utf-8;'
  );
}

function openPrintDocument(title, columns, rows, summaryText = '') {
  const printWindow = window.open('', '_blank');
  if (!printWindow) {
    notify('warning', 'PDF export blocked', 'Allow pop-ups for this site to print or save this report as a PDF.');
    return;
  }

  const tableRows = rows.length
    ? rows.map(row => `<tr>${row.map(value => `<td>${esc(value)}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${columns.length}">No records available.</td></tr>`;
  const summary = summaryText ? `<p class="summary">${esc(summaryText)}</p>` : '';
  const html = `<!doctype html>
    <html lang="en"><head><meta charset="utf-8"><title>${esc(title)}</title>
      <style>
        @page { size: landscape; margin: 12mm; }
        body { color: #172033; font: 12px Arial, sans-serif; }
        h1 { font-size: 20px; margin: 0 0 16px; }
        .summary { margin: 0 0 14px; color: #475569; }
        table { border-collapse: collapse; table-layout: auto; width: 100%; }
        th, td { border: 1px solid #cbd5e1; padding: 6px; text-align: left; vertical-align: top; overflow-wrap: anywhere; }
        th { background: #eaf0f8; font-size: 10px; }
        td { font-size: 9px; }
        thead { display: table-header-group; }
        tr { break-inside: avoid; }
      </style>
    </head><body><h1>${esc(title)}</h1>${summary}
      <table><thead><tr>${columns.map(column => `<th>${esc(column)}</th>`).join('')}</tr></thead>
      <tbody>${tableRows}</tbody></table>
    </body></html>`;

  try {
    printWindow.document.open();
    printWindow.document.write(html);
    printWindow.document.close();
    setTimeout(() => {
      printWindow.focus();
      printWindow.print();
    }, 250);
  } catch (error) {
    printWindow.close();
    notify('error', 'Could not prepare PDF export', error.message);
  }
}

function exportUsersPdf() {
  const records = data[SECTION] || [];
  const columns = userExportColumns(records);
  const rows = records.map(record => columns.map(key => exportValue(record, key)));
  const title = DEFINITIONS[SECTION].title;
  openPrintDocument(title, columns.map(exportHeader), rows);
}

/* ------------------------------------------------------------
   Generic list module (students / wardens / gatekeepers / rooms / audit)
   ------------------------------------------------------------ */
function currentRows() {
  const def = DEFINITIONS[SECTION];
  let rows = data[SECTION] || [];

  const q = (el('search') && el('search').value || '').trim().toLowerCase();
  if (q) rows = rows.filter(r => JSON.stringify(r).toLowerCase().includes(q));

  const statusEl = el('statusFilter');
  if (statusEl && statusEl.value !== 'all') {
    rows = rows.filter(r => {
      const s = String(r.status || (SECTION === 'wardens' || SECTION === 'security' ? 'Active' : '')).toLowerCase();
      return s === statusEl.value.toLowerCase();
    });
  }

  const extraEl = el('extraFilter');
  if (extraEl && extraEl.value !== 'all') {
    const field = extraEl.dataset.field;
    rows = rows.filter(r => String(r[field] || '').toLowerCase() === extraEl.value.toLowerCase());
  }

  void def;
  return rows;
}

function renderTable() {
  const def = DEFINITIONS[SECTION];
  const rows = currentRows();

  el('thead').innerHTML = '<tr>' + def.cols.map(c => `<th>${esc(c.t)}</th>`).join('') + '<th>Actions</th></tr>';
  el('resultCount').textContent = `${rows.length} record${rows.length === 1 ? '' : 's'}`;

  if (!rows.length) {
    el('tbody').innerHTML = `<tr><td colspan="${def.cols.length + 1}"><div class="empty-state">
      <i class="fa-regular fa-folder-open"></i>No records match the current filters.</div></td></tr>`;
    return;
  }

  el('tbody').innerHTML = rows.map(row => {
    const id = row[def.key] || row.id || '';
    const cells = def.cols.map(c => {
      let value = row[c.k];
      if (c.date) return `<td>${fmtDate(value)}</td>`;
      if (SECTION === 'rooms' && c.k === 'capacity') {
        return `<td>${esc(row.occupied || 0)} / ${esc(value || 0)} students</td>`;
      }
      if (c.pill) {
        const status = value || (def.type === 'users' ? 'Active' : '');
        return `<td><span class="${pillClass(status)}">${esc(status || '—')}</span></td>`;
      }
      if (value === '' || value === undefined || value === null) value = '—';
      return `<td>${esc(value)}</td>`;
    }).join('');

    let actions = '<span class="muted">Read only</span>';
    if (def.type === 'users') {
      const state = String(row.status || 'Active').toLowerCase();
      const inactive = state === 'inactive';
      actions = `<button class="btn-small" onclick="viewDetails('${esc(id)}')">
                   <i class="fa-regular fa-eye"></i> View Details</button>`;
      if (SECTION === 'wardens' && state === 'pending') {
        actions += `<a class="btn-small" href="admin-warden-approvals.html">
                      <i class="fa-solid fa-user-check"></i> Approve</a>`;
      } else {
        actions += `<button class="status-btn ${inactive ? 'inactive' : 'active'}"
                      onclick="toggleStatus('${esc(id)}')">${inactive ? 'Activate' : 'Deactivate'}</button>`;
      }
    } else if (def.type === 'entity') {
      actions = `<button class="btn-small" onclick="viewDetails('${esc(id)}')">
                   <i class="fa-regular fa-eye"></i> View Details</button>
                 <button class="btn-small" onclick="editRecord('${esc(id)}')">Edit</button>`;
      if (SECTION === 'rooms') {
        actions += `<button class="btn-small" onclick="assignStudent('${esc(id)}')">Assign Student</button>`;
      }
      actions += `<button class="btn-small" onclick="deleteRecord('${esc(id)}')">Delete</button>`;
    } else if (SECTION === 'audit') {
      actions = `<button class="btn-small" onclick="viewDetails('${esc(id)}')">
                   <i class="fa-regular fa-eye"></i> View</button>`;
    }

    return `<tr>${cells}<td><div class="actions">${actions}</div></td></tr>`;
  }).join('');
}

/* Details modal — shows every stored field for the clicked record. */
function viewDetails(id) {
  const def = DEFINITIONS[SECTION];
  const row = (data[SECTION] || []).find(x => String(x[def.key] || x.id) === String(id));
  if (!row) return;

  const fields = Object.entries(row)
    .filter(([k]) => k.toLowerCase() !== 'password' && !k.toLowerCase().includes('hash'));

  el('modalTitle').textContent = `${def.title.replace(/ Details$/, '')} — ${row.full_name || row.room_id || id}`;
  const details = `<div class="detail-grid">${fields.map(([k, v]) => {
    const label = k.replace(/_/g, ' ');
    const isStatus = k === 'status';
    const value = (v === '' || v === undefined || v === null) ? '—' : v;
    return `<div class="detail-item"><strong>${esc(label)}</strong>${
      isStatus ? `<span class="${pillClass(value)}">${esc(value)}</span>` : esc(value)
    }</div>`;
  }).join('')}</div>`;

  /* Students and wardens get their related request history inline. */
  const extra = relatedActivity(row);
  el('modalBody').innerHTML = SECTION === 'rooms'
    ? `${extra}${details}`
    : `${details}${extra}`;
  if (extra) {
    el('modalBody').querySelectorAll('.remove-room-allocation-btn').forEach(button => {
      button.addEventListener('click', () => confirmRoomAllocationRemoval(
        button.dataset.roomId,
        button.dataset.studentId
      ));
    });
  }

  el('modal').classList.add('show');
}

function relatedActivity(row) {
  if (SECTION === 'students') {
    const roll = String(row.roll_no || row.admission_no || '').toLowerCase();
    const rows = (overviewData && overviewData.__requests ? overviewData.__requests : [])
      .filter(r => String(r.roll_no || '').toLowerCase() === roll);
    if (!rows.length) return '';
    return `<div class="section-heading">Outpass &amp; Leave history</div>
      <div class="table-wrap"><table class="manage-table"><thead><tr>
        <th>Type</th><th>Token</th><th>Period</th><th>Status</th><th>Decided by</th></tr></thead><tbody>
        ${rows.slice(0, 20).map(r => `<tr><td>${esc(r.kind)}</td><td>${esc(r.token_no || '—')}</td>
          <td>${esc(r.period || '—')}</td><td><span class="${pillClass(r.status)}">${esc(r.status)}</span></td>
          <td>${esc(r.decided_by || '—')}</td></tr>`).join('')}
      </tbody></table></div>`;
  }
  if (SECTION === 'rooms') {
    const occupants = String(row.occupants || '').split(/[|;,]/).map(s => s.trim()).filter(Boolean);
    if (!occupants.length) return '';
    const students = data.students || [];
    return `<div class="section-heading">Occupants</div>
      <div class="table-wrap room-occupants-wrap"><table class="manage-table room-occupants-table"><thead><tr>
        <th>Admission No</th><th>Roll No</th><th>Name</th><th>Room</th><th>Block</th><th>Approved Date</th><th>Action</th></tr></thead><tbody>
        ${occupants.map(identifier => {
          const s = students.find(x =>
            String(x.admission_no || '').trim().toLowerCase() === identifier.toLowerCase() ||
            String(x.roll_no || '').trim().toLowerCase() === identifier.toLowerCase()
          ) || {};
          const active = String(s.status || '').toLowerCase() === 'approved' &&
            String(s.room_no || '').trim().toLowerCase() === String(row.room_id || '').trim().toLowerCase();
          const studentId = s.admission_no || s.roll_no || identifier;
          const action = active
            ? `<button type="button" class="btn-small remove-room-allocation-btn"
                 data-room-id="${esc(row.room_id)}" data-student-id="${esc(studentId)}">Remove Student</button>`
            : '<span class="muted">Not actively allocated</span>';
          return `<tr><td>${esc(s.admission_no || identifier)}</td><td>${esc(s.roll_no || '—')}</td>
                  <td>${esc(s.full_name || '—')}</td><td>${esc(row.room_id || '—')}</td>
                  <td>${esc(row.block || '—')}</td><td>${esc(s.approved_date || '—')}</td><td>${action}</td></tr>`;
        }).join('')}
      </tbody></table></div>`;
  }
  return '';
}

function confirmRoomAllocationRemoval(roomId, studentId) {
  openConfirmModal({
    title: 'Remove student from room?',
    message: 'Are you sure you want to remove this student from the allocated room?',
    confirmLabel: 'Confirm Removal',
    confirmClass: 'btn-danger',
    onConfirm: () => removeRoomAllocation(roomId, studentId)
  });
}

async function removeRoomAllocation(roomId, studentId) {
  let result;
  try {
    result = await api(`/api/admin-management/rooms/${encodeURIComponent(roomId)}/allocations/${encodeURIComponent(studentId)}`, {
      method: 'DELETE'
    });
  } catch (error) {
    notify('error', 'Room allocation could not be cancelled', error.message);
    return;
  }

  notify(
    'success',
    'Room allocation cancelled',
    result.notificationSent ? 'The student was removed and notified.' : 'The student was removed from the room.'
  );
  try {
    await loadManagement();
    renderTable();
    viewDetails(roomId);
  } catch (error) {
    notify('warning', 'Allocation cancelled', 'The room list could not refresh. Reload the page to see the latest occupancy.');
  }
}

function closeModal() { el('modal').classList.remove('show'); }

/* ------------------------------------------------------------
   User status / entity CRUD
   ------------------------------------------------------------ */
async function toggleStatus(id) {
  if (!confirm('Change this account status?')) return;
  try {
    await api(`/api/admin-management/users/${SECTION}/${encodeURIComponent(id)}/status`, { method: 'PATCH' });
    await loadManagement();
    renderTable();
    notify('success', 'Status updated', `Account ${id} was updated.`);
  } catch (e) { notify('error', 'Could not update status', e.message); }
}

function openForm(item = {}) {
  const def = DEFINITIONS[SECTION];
  const fields = def.formFields || Object.keys(item);
  el('formTitle').textContent = `${item[def.key] ? 'Edit' : 'Add'} ${def.title.replace(/ Details$/, '')}`;
  el('formFields').innerHTML = fields.map(f => {
    if (SECTION === 'rooms' && f === 'block') {
      const blocks = (data.blocks || []).filter(block => String(block.status || 'Active').toLowerCase() !== 'inactive');
      return `<div><label>Block</label><select name="block" required>${blocks.map(block => {
        const identifier = block.identifier || block.block_id;
        return `<option value="${esc(identifier)}" ${String(item.block || '').toUpperCase() === String(identifier).toUpperCase() ? 'selected' : ''}>${esc(identifier)} — ${esc(block.name || '')}</option>`;
      }).join('')}</select></div>`;
    }
    const inputType = f === 'capacity' ? 'number' : 'text';
    return `<div><label>${esc(f.replace(/_/g, ' '))}</label>
      <input name="${esc(f)}" type="${inputType}" ${inputType === 'number' ? 'min="1" step="1"' : ''} value="${esc(item[f] || '')}" ${item[def.key] && f === def.key ? 'readonly' : ''} required></div>`;
  }).join('');
  el('formModal').classList.add('show');
}

function closeForm() { el('formModal').classList.remove('show'); }

function editRecord(id) {
  const def = DEFINITIONS[SECTION];
  openForm((data[SECTION] || []).find(x => String(x[def.key]) === String(id)) || {});
}

async function saveRecord(event) {
  event.preventDefault();
  const payload = Object.fromEntries(new FormData(event.target).entries());
  try {
    if (SECTION === 'rooms') {
      const existing = (data.rooms || []).find(row => String(row.room_id).toUpperCase() === String(payload.room_id).toUpperCase());
      const url = existing
        ? `/api/admin-management/infrastructure/rooms/${encodeURIComponent(payload.room_id)}`
        : '/api/admin-management/infrastructure/rooms';
      await api(url, { method: existing ? 'PUT' : 'POST', body: JSON.stringify(payload) });
    } else {
      await api(`/api/admin-management/entity/${SECTION}`, { method: 'POST', body: JSON.stringify(payload) });
    }
    closeForm();
    await loadManagement();
    renderTable();
    notify('success', 'Saved', 'The record was saved successfully.');
  } catch (e) { notify('error', 'Could not save', e.message); }
}

async function deleteRecord(id) {
  if (SECTION !== 'rooms') {
    if (!confirm('Delete this record permanently?')) return;
  }

  const performDelete = async () => {
    try {
      const url = SECTION === 'rooms'
        ? `/api/admin-management/infrastructure/rooms/${encodeURIComponent(id)}`
        : `/api/admin-management/entity/${SECTION}/${encodeURIComponent(id)}`;
      const result = await api(url, { method: 'DELETE' });
      await loadManagement();
      renderTable();
      renderBlocks();
      notify('success', 'Deleted', result.message || `Record ${id} was removed.`);
    } catch (e) { notify('error', 'Could not delete', e.message); }
  };

  if (SECTION === 'rooms') {
    const room = (data.rooms || []).find(row => String(row.room_id).toUpperCase() === String(id).toUpperCase());
    const occupied = Number(room?.occupied || 0);
    openConfirmModal({
      title: occupied > 0 ? 'Delete occupied room?' : 'Delete room?',
      message: occupied > 0
        ? `This room currently has ${occupied} allocated student${occupied === 1 ? '' : 's'}. Deleting this room will move all ${occupied} student${occupied === 1 ? '' : 's'} to Room Not Allocated. Their student information will remain unchanged.`
        : `Delete Room ${id}? This action cannot be undone.`,
      confirmLabel: occupied > 0 ? 'Continue to Final Confirmation' : 'Delete Room',
      confirmClass: 'btn-danger',
      onConfirm: () => {
        if (occupied > 0 && !window.confirm(`Final confirmation: permanently delete Room ${id} and move ${occupied} student${occupied === 1 ? '' : 's'} to Room Not Allocated?`)) return;
        performDelete();
      }
    });
    return;
  }

  try {
    await performDelete();
  } catch (e) { notify('error', 'Could not delete', e.message); }
}

async function assignStudent(roomId) {
  const admission = prompt('Enter the student admission number to assign to this room:');
  if (!admission) return;
  try {
    await api(`/api/admin-management/rooms/${encodeURIComponent(roomId)}/assign`, {
      method: 'PATCH', body: JSON.stringify({ admission_no: admission.trim() })
    });
    await loadManagement();
    renderTable();
    notify('success', 'Student assigned', `${admission} is now allotted to ${roomId}.`);
  } catch (e) { notify('error', 'Could not assign student', e.message); }
}

function blockIdentifier(block) {
  return block?.identifier || block?.block_id || '';
}

function renderBlocks() {
  const tableBody = el('blockTableBody');
  if (!tableBody) return;
  const blocks = data.blocks || [];
  tableBody.innerHTML = blocks.length
    ? blocks.map(block => {
      const identifier = blockIdentifier(block);
      const roomCount = (data.rooms || []).filter(room =>
        String(room.block || '').toUpperCase() === String(identifier).toUpperCase()
      ).length;
      const studentCount = (data.students || []).filter(student => {
        const roomId = String(student.room_no || '').toUpperCase();
        return roomId !== '' && roomId !== 'NOT ALLOCATED' &&
          (data.rooms || []).some(room => String(room.room_id).toUpperCase() === roomId &&
            String(room.block).toUpperCase() === String(identifier).toUpperCase());
      }).length;
      return `<tr>
        <td>${esc(identifier)}</td><td>${esc(block.name || '—')}</td><td>${esc(block.description || '—')}</td>
        <td>${roomCount} rooms · ${studentCount} students</td><td>${esc(block.status || 'Active')}</td>
        <td><div class="actions">
          <button class="btn-small" type="button" onclick="editBlock('${esc(block.block_id)}')">Edit</button>
          <button class="btn-small" type="button" onclick="deleteBlock('${esc(block.block_id)}')">Delete</button>
        </div></td>
      </tr>`;
    }).join('')
    : '<tr><td colspan="6"><div class="empty-state">No building blocks have been configured.</div></td></tr>';
}

function openBlockForm(block = null) {
  const form = el('blockForm');
  form.dataset.blockId = block?.block_id || '';
  form.elements.identifier.value = blockIdentifier(block);
  form.elements.name.value = block?.name || '';
  form.elements.description.value = block?.description || '';
  form.elements.status.value = block?.status || 'Active';
  el('blockModalTitle').textContent = block ? 'Edit Building Block' : 'Add Building Block';
  el('blockModal').classList.add('show');
}

function closeBlockForm() {
  el('blockModal').classList.remove('show');
}

function editBlock(blockId) {
  const block = (data.blocks || []).find(row => String(row.block_id) === String(blockId));
  if (block) openBlockForm(block);
}

async function saveBlock(event) {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  const blockId = form.dataset.blockId;
  try {
    await api(blockId
      ? `/api/admin-management/infrastructure/blocks/${encodeURIComponent(blockId)}`
      : '/api/admin-management/infrastructure/blocks',
    {
      method: blockId ? 'PUT' : 'POST',
      body: JSON.stringify(payload)
    });
    closeBlockForm();
    await loadManagement();
    renderBlocks();
    renderTable();
    notify('success', 'Block saved', `Block ${payload.identifier} was saved successfully.`);
  } catch (error) {
    notify('error', 'Could not save block', error.message);
  }
}

async function deleteBlock(blockId) {
  const block = (data.blocks || []).find(row => String(row.block_id) === String(blockId));
  const identifier = blockIdentifier(block);
  const rooms = (data.rooms || []).filter(room => String(room.block || '').toUpperCase() === String(identifier).toUpperCase());
  const students = rooms.reduce((count, room) =>
    count + Number(room.occupied || 0), 0);

  openConfirmModal({
    title: 'Delete building block?',
    message: rooms.length
      ? `This block contains ${rooms.length} room${rooms.length === 1 ? '' : 's'} and ${students} allocated student${students === 1 ? '' : 's'}. Deleting it will remove all rooms and move affected students to Room Not Allocated.`
      : `Delete Block ${identifier}?`,
    confirmLabel: rooms.length ? 'Continue to Final Confirmation' : 'Delete Block',
    confirmClass: 'btn-danger',
    onConfirm: () => {
      if (rooms.length && !window.confirm(`Final confirmation: delete Block ${identifier}, all ${rooms.length} room${rooms.length === 1 ? '' : 's'}, and move ${students} student${students === 1 ? '' : 's'} to Room Not Allocated?`)) return;
      api(`/api/admin-management/infrastructure/blocks/${encodeURIComponent(blockId)}`, { method: 'DELETE' })
        .then(async result => {
          await loadManagement();
          renderBlocks();
          renderTable();
          notify('success', 'Block deleted', result.message || `Block ${identifier} was removed.`);
        })
        .catch(error => notify('error', 'Could not delete block', error.message));
    }
  });
}

/* ------------------------------------------------------------
   Warden registration approvals
   ------------------------------------------------------------ */
let approvals = { pending: [], decided: [] };

async function loadApprovals() {
  const body = await api('/api/admin-management/warden-approvals');
  approvals = { pending: body.pending || [], decided: body.decided || [] };
}

function renderApprovals() {
  const pending = approvals.pending;
  el('approvalCount').textContent = `${pending.length} awaiting approval`;

  el('approvalGrid').innerHTML = pending.length ? pending.map(w => `
    <div class="approval-card">
      <h4>${esc(w.full_name || 'Unnamed warden')}</h4>
      <div class="meta">Employee ID ${esc(w.employee_id || '—')} • applied ${esc(w.created_at || '—')}</div>
      <dl>
        <dt>Department</dt><dd>${esc(w.department || '—')}</dd>
        <dt>Shift</dt><dd>${esc(w.shift || '—')}</dd>
        <dt>Email</dt><dd>${esc(w.email || '—')}</dd>
        <dt>Phone</dt><dd>${esc(w.phone_no || '—')}</dd>
        <dt>Address</dt><dd>${esc(w.address || '—')}</dd>
        <dt>ID proof</dt><dd>${esc(w.id_proof || 'Not uploaded')}</dd>
      </dl>
      <div class="approval-actions">
        <button class="btn-approve" onclick="decideWarden('${esc(w.employee_id)}','approve')">
          <i class="fa-solid fa-check"></i> Approve</button>
        <button class="btn-reject" onclick="decideWarden('${esc(w.employee_id)}','reject')">
          <i class="fa-solid fa-xmark"></i> Reject</button>
      </div>
    </div>`).join('')
    : `<div class="empty-state"><i class="fa-regular fa-circle-check"></i>
         No warden registrations are waiting for approval right now.</div>`;

  const decided = approvals.decided;
  el('decidedBody').innerHTML = decided.length ? decided.map(w => `
    <tr>
      <td>${esc(w.employee_id)}</td>
      <td>${esc(w.full_name || '—')}</td>
      <td>${esc(w.department || '—')}</td>
      <td><span class="${pillClass(w.status)}">${esc(w.status || 'Active')}</span></td>
      <td>${esc(w.approved_by || '—')}</td>
      <td>${w.approved_date ? fmtDate(w.approved_date) : '—'}</td>
      <td>${esc(w.rejection_reason || '—')}</td>
    </tr>`).join('')
    : '<tr><td colspan="7"><div class="empty-state">No approval decisions recorded yet.</div></td></tr>';
}

async function decideWarden(employeeId, decision) {
  let remarks = '';
  if (decision === 'reject') {
    remarks = (prompt('Reason for rejecting this warden registration:') || '').trim();
    if (!remarks) return notify('warning', 'Reason required', 'A rejection needs a reason.');
  } else {
    if (!confirm(`Approve warden ${employeeId}? The account will be activated for login.`)) return;
    remarks = (prompt('Optional remarks for the approval:') || '').trim();
  }

  try {
    const body = await api(`/api/admin-management/warden-approvals/${encodeURIComponent(employeeId)}`, {
      method: 'PATCH', body: JSON.stringify({ decision, remarks })
    });
    await loadApprovals();
    renderApprovals();
    notify(decision === 'approve' ? 'success' : 'info',
      decision === 'approve' ? 'Warden approved' : 'Warden rejected', body.message);
  } catch (e) { notify('error', 'Could not process registration', e.message); }
}

/* ------------------------------------------------------------
   Reports — approved Outpass / Leave requests by approval date
   ------------------------------------------------------------ */
const REPORT_DEFINITIONS = {
  outpass: {
    title: 'Approved Outpass Report',
    countId: 'outpassCount',
    showingId: 'outpassShowing',
    bodyId: 'outpassBody',
    columns: [
      { key: 'name', label: 'Student Name' },
      { key: 'roll_no', label: 'Roll Number' },
      { key: 'department', label: 'Department' },
      { key: 'out_date', label: 'Outpass Date' },
      { key: 'out_time', label: 'Out Time' },
      { key: 'return_time', label: 'Expected Return' },
      { key: 'purpose', label: 'Purpose' },
      { key: 'status', label: 'Status' },
      { key: 'approved_at', label: 'Approved Date' }
    ]
  },
  leave: {
    title: 'Approved Leave Report',
    countId: 'leaveCount',
    showingId: 'leaveShowing',
    bodyId: 'leaveBody',
    columns: [
      { key: 'name', label: 'Student Name' },
      { key: 'roll_no', label: 'Roll Number' },
      { key: 'department', label: 'Department' },
      { key: 'from_date', label: 'Leave Start Date' },
      { key: 'to_date', label: 'Leave End Date' },
      { key: 'reason', label: 'Leave Reason/Purpose' },
      { key: 'status', label: 'Status' },
      { key: 'approved_at', label: 'Approved Date' }
    ]
  }
};

const reportStates = {
  outpass: { rows: [], count: 0, appliedFrom: '', appliedTo: '', loading: false, ready: false },
  leave: { rows: [], count: 0, appliedFrom: '', appliedTo: '', loading: false, ready: false }
};
const reportLoadSequence = { outpass: 0, leave: 0 };

function reportDateValue(date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: REPORT_TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const part = type => parts.find(item => item.type === type).value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

function updateReportDateLimits(reportType, changedField) {
  const from = el(`${reportType}From`);
  const to = el(`${reportType}To`);
  const today = reportDateValue(new Date());

  if (from.value > today) from.value = today;
  if (to.value > today) to.value = today;
  if (changedField === 'from' && from.value && to.value && to.value < from.value) {
    to.value = from.value;
  } else if (changedField === 'to' && from.value && to.value && from.value > to.value) {
    from.value = to.value;
  }

  from.max = to.value && to.value < today ? to.value : today;
  to.min = from.value || '';
  to.max = today;
}

function reportDateRange(reportType) {
  const from = el(`${reportType}From`).value;
  const to = el(`${reportType}To`).value;
  const today = reportDateValue(new Date());
  if (!from || !to) throw new Error('Select both report dates.');
  if (from > today || to > today) throw new Error('Future dates are not allowed.');
  if (from > to) throw new Error('From Date must not be later than To Date.');
  return { from, to };
}

function setReportActionAvailability(reportType, loading, hasReport) {
  const state = reportStates[reportType];
  const rangeMatches = hasReport &&
    state.appliedFrom === el(`${reportType}From`).value &&
    state.appliedTo === el(`${reportType}To`).value;
  el(`${reportType}Apply`).disabled = loading;
  el(`${reportType}Csv`).disabled = loading || !rangeMatches;
  el(`${reportType}Pdf`).disabled = loading || !rangeMatches;
}

function formatReportDate(value) {
  const raw = String(value || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return raw.slice(0, 10);
  const match = raw.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/);
  if (match) return `${match[3]}-${match[2].padStart(2, '0')}-${match[1].padStart(2, '0')}`;
  return raw || '—';
}

function reportCellValue(record, key) {
  if (key === 'approved_at') {
    const date = record.approved_at ? new Date(record.approved_at) : null;
    return date && !isNaN(date) ? reportDateValue(date) : '—';
  }
  if (key === 'out_date' || key === 'from_date' || key === 'to_date') {
    return formatReportDate(record[key]);
  }
  const value = record[key];
  return value === undefined || value === null || String(value).trim() === '' ? '—' : value;
}

function renderDetailedReport(reportType) {
  const definition = REPORT_DEFINITIONS[reportType];
  const state = reportStates[reportType];
  const body = el(definition.bodyId);
  const rows = state.rows;

  el(definition.countId).textContent = state.loading
    ? 'Loading approved records...'
    : `${state.count} approved record${state.count === 1 ? '' : 's'}`;
  el(definition.showingId).textContent = `Showing ${rows.length} record${rows.length === 1 ? '' : 's'}.`;

  if (state.loading) {
    body.innerHTML = `<tr><td colspan="${definition.columns.length}">Loading approved records...</td></tr>`;
    return;
  }
  if (!rows.length) {
    body.innerHTML = `<tr><td colspan="${definition.columns.length}"><div class="empty-state">No approved records match the selected date range.</div></td></tr>`;
    return;
  }

  body.innerHTML = rows.map(record => `<tr>${definition.columns.map(column =>
    `<td>${esc(reportCellValue(record, column.key))}</td>`).join('')}</tr>`).join('');
}

async function loadDetailedReport(reportType) {
  const requestId = ++reportLoadSequence[reportType];
  const state = reportStates[reportType];

  let range;
  try {
    range = reportDateRange(reportType);
  } catch (error) {
    notify('warning', `Invalid ${reportType} report date range`, error.message);
    return;
  }

  state.loading = true;
  state.ready = false;
  state.rows = [];
  state.count = 0;
  renderDetailedReport(reportType);
  setReportActionAvailability(reportType, true, false);

  const params = new URLSearchParams({
    type: reportType,
    status: 'approved',
    from: range.from,
    to: range.to,
    dateBasis: 'approval'
  });

  try {
    const body = await api(`/api/admin-management/reports/requests?${params}`);
    if (requestId !== reportLoadSequence[reportType]) return;
    if (!body.report || !body.report[reportType] || !Array.isArray(body.report.rows)) {
      throw new Error('The approved request report response is incomplete.');
    }

    const count = body.report[reportType].approved;
    const rows = body.report.rows;
    if (!Number.isInteger(count) || count < 0 || count !== rows.length) {
      throw new Error('The approved request report count does not match its records.');
    }
    if (rows.some(row =>
      String(row.status || '').trim().toLowerCase() !== 'approved' ||
      !row.approved_at ||
      !Number.isFinite(new Date(row.approved_at).getTime())
    )) {
      throw new Error('The report contains a record without a valid approval timestamp.');
    }

    state.rows = rows;
    state.count = count;
    state.appliedFrom = range.from;
    state.appliedTo = range.to;
    state.ready = true;
  } catch (error) {
    if (requestId !== reportLoadSequence[reportType]) return;
    state.rows = [];
    state.count = 0;
    state.ready = false;
    notify('error', `Could not load ${reportType} report`, error.message);
  } finally {
    if (requestId === reportLoadSequence[reportType]) {
      state.loading = false;
      renderDetailedReport(reportType);
      setReportActionAvailability(reportType, false, state.ready);
    }
  }
}

function currentReportData(reportType) {
  const state = reportStates[reportType];
  if (!state.ready || state.loading ||
      state.appliedFrom !== el(`${reportType}From`).value ||
      state.appliedTo !== el(`${reportType}To`).value) {
    notify('warning', 'Report is not current', 'Apply the selected date range and wait for the results to load.');
    return null;
  }
  return state;
}

function reportExportRows(reportType, state) {
  return state.rows.map(record =>
    REPORT_DEFINITIONS[reportType].columns.map(column => reportCellValue(record, column.key))
  );
}

function exportDetailedReportCsv(reportType) {
  const state = currentReportData(reportType);
  if (!state) return;
  const definition = REPORT_DEFINITIONS[reportType];
  const headers = definition.columns.map(column => column.label);
  const rows = reportExportRows(reportType, state);
  const csv = [
    headers.map(value => `"${value.replace(/"/g, '""')}"`).join(','),
    ...rows.map(row => row.map(value => `"${String(value).replace(/"/g, '""')}"`).join(','))
  ].join('\r\n');
  downloadFile(
    `hostelerp-${reportType}-report-${state.appliedFrom}-to-${state.appliedTo}.csv`,
    `\uFEFF${csv}`,
    'text/csv;charset=utf-8;'
  );
}

function exportDetailedReportPdf(reportType) {
  const state = currentReportData(reportType);
  if (!state) return;
  const definition = REPORT_DEFINITIONS[reportType];
  openPrintDocument(
    definition.title,
    definition.columns.map(column => column.label),
    reportExportRows(reportType, state),
    `From Date: ${state.appliedFrom} | To Date: ${state.appliedTo} | Total approved records: ${state.count}`
  );
}

/* ------------------------------------------------------------
   Filters + stat strip
   ------------------------------------------------------------ */
function renderStatStrip() {
  const o = overviewData;
  if (!o || !o.students) return;
  const sets = {
    students: [['info', o.students.total, 'Total'], ['ok', o.students.approved, 'Approved'],
      ['warn', o.students.pending, 'Pending'], ['bad', o.students.rejected, 'Rejected']],
    wardens: [['info', o.wardens.total, 'Total'], ['ok', o.wardens.active, 'Active'],
      ['warn', o.wardens.pending, 'Awaiting Approval'], ['bad', o.wardens.rejected, 'Rejected']],
    security: [['info', o.gatekeepers.total, 'Total'], ['ok', o.gatekeepers.active, 'Active']],
    rooms: [['info', o.rooms.total, 'Total Rooms'], ['ok', o.rooms.available, 'Available'],
      ['warn', o.rooms.occupied, 'Occupied']],
    approvals: [['warn', o.wardens.pending, 'Pending'], ['ok', o.wardens.active, 'Approved / Active'],
      ['bad', o.wardens.rejected, 'Rejected']],
  };
  const cards = sets[SECTION];
  if (!cards) return;
  const strip = el('statStrip');
  strip.style.display = 'grid';
  strip.innerHTML = cards.map(([cls, value, label]) =>
    `<div class="admin-stat ${cls}"><b>${value === undefined ? 0 : value}</b><span>${esc(label)}</span></div>`).join('');
}

function buildFilters() {
  const def = DEFINITIONS[SECTION];
  el('search').placeholder = def.searchHint || 'Search...';

  if (def.statuses) {
    el('statusFilter').innerHTML = '<option value="all">All statuses</option>' +
      def.statuses.map(s => `<option value="${esc(s)}">${esc(s)}</option>`).join('');
    el('statusFilter').style.display = 'inline-block';
  }

  const extraField = SECTION === 'students' ? 'department'
    : SECTION === 'wardens' ? 'department'
    : SECTION === 'security' ? 'gate'
    : SECTION === 'rooms' ? 'block' : null;

  if (extraField) {
    const values = [...new Set((data[SECTION] || []).map(r => String(r[extraField] || '').trim()).filter(Boolean))].sort();
    const sel = el('extraFilter');
    sel.dataset.field = extraField;
    sel.innerHTML = `<option value="all">All ${extraField.replace(/_/g, ' ')}s</option>` +
      values.map(v => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
    sel.style.display = 'inline-block';
  }
}

/* ------------------------------------------------------------
   Boot
   ------------------------------------------------------------ */
(async () => {
  const admin = initAdminShell(SECTION, { showSearch: false });
  if (!admin) return;

  const def = DEFINITIONS[SECTION];
  if (el('pageTitle') && def) el('pageTitle').textContent = def.title;
  if (el('pageIcon') && def) el('pageIcon').className = `fa-solid ${def.icon} greet-icon`;

  try {
    if (SECTION === 'approvals') {
      await Promise.all([loadApprovals(), loadOverview().catch(() => {})]);
      el('approvalPanel').style.display = 'block';
      renderStatStrip();
      renderApprovals();
      return;
    }

    if (SECTION === 'reports') {
      el('reportPanel').style.display = 'block';
      el('leaveReportPanel').style.display = 'block';
      ['outpass', 'leave'].forEach(reportType => {
        const today = reportDateValue(new Date());
const start = new Date();
start.setDate(start.getDate() - 2);   // change 2 to however many days back you want
const from = el(`${reportType}From`);
const to = el(`${reportType}To`);
from.value = reportDateValue(start);
to.value = today;
        updateReportDateLimits(reportType);
        from.addEventListener('change', () => {
          updateReportDateLimits(reportType, 'from');
          setReportActionAvailability(reportType, reportStates[reportType].loading, reportStates[reportType].ready);
          loadDetailedReport(reportType);
        });
        to.addEventListener('change', () => {
          updateReportDateLimits(reportType, 'to');
          setReportActionAvailability(reportType, reportStates[reportType].loading, reportStates[reportType].ready);
          loadDetailedReport(reportType);
        });
        from.addEventListener('focus', () => {
          updateReportDateLimits(reportType);
          setReportActionAvailability(reportType, reportStates[reportType].loading, reportStates[reportType].ready);
        });
        to.addEventListener('focus', () => {
          updateReportDateLimits(reportType);
          setReportActionAvailability(reportType, reportStates[reportType].loading, reportStates[reportType].ready);
        });
        el(`${reportType}Apply`).onclick = () => loadDetailedReport(reportType);
        el(`${reportType}Pdf`).onclick = () => exportDetailedReportPdf(reportType);
        el(`${reportType}Csv`).onclick = () => exportDetailedReportCsv(reportType);
        renderDetailedReport(reportType);
        setReportActionAvailability(reportType, false, false);
      });
      await Promise.all(['outpass', 'leave'].map(loadDetailedReport));
      return;
    }

    await loadManagement();

    /* List modules */
    await loadOverview().catch(() => {});
    if (SECTION === 'students') {
      try {
        const body = await api('/api/admin-management/reports/requests?type=all&status=all');
        overviewData.__requests = (body.report && body.report.rows) || [];
      } catch (e) { overviewData.__requests = []; }
    }

    el('tablePanel').style.display = 'block';
    buildFilters();
    renderStatStrip();
    renderBlocks();

    el('search').oninput = renderTable;
    if (el('statusFilter')) el('statusFilter').onchange = renderTable;
    if (el('extraFilter')) el('extraFilter').onchange = renderTable;

    const addBtn = el('addButton');
    if (addBtn) {
      addBtn.style.display = def.type === 'entity' ? 'inline-flex' : 'none';
      addBtn.onclick = () => openForm();
    }
    if (el('addBlockButton')) {
      el('addBlockButton').onclick = () => openBlockForm();
    }
    if (def.type === 'users') {
      const actions = document.createElement('div');
      actions.className = 'actions';
      actions.style.flexWrap = 'wrap';
      actions.innerHTML = `
        <button type="button" class="btn-primary" id="exportUsersPdf">
          <i class="fa-solid fa-file-pdf"></i> Download as PDF
        </button>
        <button type="button" class="btn-primary" id="exportUsersCsv">
          <i class="fa-solid fa-file-csv"></i> Download as CSV
        </button>`;
      el('tablePanel').querySelector('.panel-title').appendChild(actions);
      el('exportUsersPdf').onclick = exportUsersPdf;
      el('exportUsersCsv').onclick = exportUsersCsv;
    }

    renderTable();
  } catch (e) {
    notify('error', 'Unable to load data', e.message);
    console.error(e);
  }
})();
