// The browser (not the nginx container) makes these requests, so we talk
// to the backend via the host-mapped port exposed in docker-compose.yml.
const API_BASE = window.API_BASE_URL || 'http://localhost:4000';

const urlsBody = document.getElementById('urls-body');
const addForm = document.getElementById('add-form');
const urlInput = document.getElementById('url-input');
const nameInput = document.getElementById('name-input');
const formError = document.getElementById('form-error');

function formatTime(isoString) {
  if (!isoString) return '—';
  // SQLite datetime('now') returns UTC without a timezone suffix; treat it as UTC.
  const d = new Date(isoString.replace(' ', 'T') + 'Z');
  return d.toLocaleString();
}

function renderRow(entry) {
  const tr = document.createElement('tr');

  const status = entry.status; // 'up' | 'down' | 'pending'
  const dotEmoji = status === 'up' ? '🟢' : status === 'down' ? '🔴' : '🟡';

  const code = entry.latest_check?.status_code ?? '—';
  const time = entry.latest_check ? `${entry.latest_check.response_time_ms} ms` : '—';
  const checkedAt = entry.latest_check ? formatTime(entry.latest_check.checked_at) : 'Never';

  tr.innerHTML = `
    <td><span class="badge ${status}">${dotEmoji} ${status.toUpperCase()}</span></td>
    <td>${entry.name ? escapeHtml(entry.name) : '<span style="color:#6b7280">—</span>'}</td>
    <td class="url-cell" title="${escapeHtml(entry.url)}">${escapeHtml(entry.url)}</td>
    <td>${code}</td>
    <td>${time}</td>
    <td>${checkedAt}</td>
    <td><button class="delete-btn" data-id="${entry.id}" title="Remove">✕</button></td>
  `;
  return tr;
}

function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

async function loadUrls() {
  try {
    const res = await fetch(`${API_BASE}/api/urls`);
    if (!res.ok) throw new Error('Failed to load URLs');
    const data = await res.json();

    urlsBody.innerHTML = '';
    if (data.length === 0) {
      urlsBody.innerHTML = '<tr><td colspan="7" class="empty">No URLs yet. Add one above.</td></tr>';
      return;
    }

    data.forEach((entry) => urlsBody.appendChild(renderRow(entry)));
  } catch (err) {
    urlsBody.innerHTML = `<tr><td colspan="7" class="empty">Could not reach the API at ${API_BASE}. Is the backend running?</td></tr>`;
  }
}

addForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  formError.textContent = '';

  const url = urlInput.value.trim();
  const name = nameInput.value.trim();

  try {
    const res = await fetch(`${API_BASE}/api/urls`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url, name }),
    });

    const body = await res.json();

    if (!res.ok) {
      formError.textContent = body.error || 'Failed to add URL.';
      return;
    }

    urlInput.value = '';
    nameInput.value = '';
    await loadUrls();
  } catch (err) {
    formError.textContent = 'Could not reach the API.';
  }
});

urlsBody.addEventListener('click', async (e) => {
  if (!e.target.classList.contains('delete-btn')) return;
  const id = e.target.dataset.id;
  await fetch(`${API_BASE}/api/urls/${id}`, { method: 'DELETE' });
  await loadUrls();
});

// Initial load + poll every 5s so the dashboard reflects new checks quickly.
loadUrls();
setInterval(loadUrls, 5000);
