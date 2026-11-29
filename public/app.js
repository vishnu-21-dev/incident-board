'use strict';

// All text from the API goes into the page with textContent only (never as HTML),
// so a title like "<img onerror=...>" is shown as plain text and cannot run.

const NEXT_ACTION = {
  open: { next: 'investigating', label: 'START INVESTIGATING' },
  investigating: { next: 'closed', label: 'CLOSE' },
};

const state = { severity: '', status: '', newestId: null };

const $ = (id) => document.getElementById(id);
const grid = $('grid');
const emptyBox = $('empty');
const banner = $('error-banner');
const modal = $('modal');
const form = $('incident-form');

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function timeAgo(isoString) {
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(isoString).getTime()) / 1000));
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    ...options,
    headers: { 'Content-Type': 'application/json' },
  });
  if (res.status === 204) return null;
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(body.error || `Request failed (${res.status})`);
    err.details = body.details;
    err.status = res.status;
    throw err;
  }
  return body;
}

function showError(message) {
  banner.textContent = message;
  banner.hidden = false;
}

function clearError() {
  banner.hidden = true;
  banner.textContent = '';
}

function renderStats(stats) {
  $('stat-open').textContent = String(stats.byStatus.open);
  $('stat-investigating').textContent = String(stats.byStatus.investigating);
  $('stat-closed').textContent = String(stats.byStatus.closed);
}

function buildCard(incident) {
  const card = el('article', `card sev-${incident.severity}`);
  if (incident.id === state.newestId) card.classList.add('flash');

  const head = el('div', 'card-head');
  head.append(el('span', 'case-no', `#${String(incident.id).padStart(3, '0')}`));
  head.append(el('span', 'pill', incident.status));
  card.append(head);

  card.append(el('h3', 'card-title', incident.title));
  const desc = el('p', 'card-desc', incident.description || 'No description');
  desc.title = incident.description || '';
  card.append(desc);
  card.append(el('p', 'card-time', timeAgo(incident.created_at)));

  const actions = el('div', 'card-actions');
  const action = NEXT_ACTION[incident.status];
  if (action) {
    const btn = el('button', 'btn btn-small', action.label);
    btn.type = 'button';
    btn.addEventListener('click', () => changeStatus(incident.id, action.next, btn));
    actions.append(btn);
  } else {
    actions.append(el('span', 'card-time', 'RESOLVED'));
  }

  const del = el('button', 'btn btn-small', 'DELETE');
  del.type = 'button';
  del.setAttribute('aria-label', `Delete incident ${incident.id}: ${incident.title}`);
  let armed = false;
  del.addEventListener('click', () => {
    if (!armed) {
      armed = true;
      del.textContent = 'SURE?';
      setTimeout(() => {
        armed = false;
        del.textContent = 'DELETE';
      }, 3000);
      return;
    }
    removeIncident(incident.id, del);
  });
  actions.append(del);
  card.append(actions);
  return card;
}

function renderIncidents(incidents) {
  grid.replaceChildren(...incidents.map(buildCard));
  emptyBox.hidden = incidents.length > 0;
}

async function refresh() {
  const params = new URLSearchParams();
  if (state.severity) params.set('severity', state.severity);
  if (state.status) params.set('status', state.status);
  const query = params.toString();
  try {
    const [stats, incidents] = await Promise.all([
      api('/api/stats'),
      api(`/api/incidents${query ? `?${query}` : ''}`),
    ]);
    clearError();
    renderStats(stats);
    renderIncidents(incidents);
  } catch (err) {
    showError(
      err.status
        ? `Something went wrong: ${err.message}`
        : 'Cannot reach the Incident Board API. Check that the server is running, then reload.'
    );
  }
}

async function changeStatus(id, next, button) {
  button.disabled = true;
  try {
    await api(`/api/incidents/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status: next }) });
    state.newestId = null;
    await refresh();
  } catch (err) {
    showError(err.status ? err.message : 'Cannot reach the API. Your change was not saved.');
    button.disabled = false;
  }
}

async function removeIncident(id, button) {
  button.disabled = true;
  try {
    await api(`/api/incidents/${id}`, { method: 'DELETE' });
    state.newestId = null;
    await refresh();
  } catch (err) {
    showError(err.status ? err.message : 'Cannot reach the API. Nothing was deleted.');
    button.disabled = false;
  }
}

/* Filters */
function wireFilters(groupId, key) {
  const group = $(groupId);
  group.addEventListener('click', (event) => {
    const btn = event.target.closest('.pill-btn');
    if (!btn) return;
    state[key] = btn.dataset.value;
    for (const other of group.querySelectorAll('.pill-btn')) {
      other.setAttribute('aria-pressed', String(other === btn));
    }
    state.newestId = null;
    refresh();
  });
}

/* Modal form */
const FIELDS = [
  { name: 'title', input: 'f-title', error: 'e-title' },
  { name: 'description', input: 'f-desc', error: 'e-desc' },
  { name: 'severity', input: 'f-sev', error: 'e-sev' },
];

function setFieldError(field, message) {
  $(field.error).textContent = message || '';
  if (message) $(field.input).setAttribute('aria-invalid', 'true');
  else $(field.input).removeAttribute('aria-invalid');
}

function clearFormErrors() {
  for (const field of FIELDS) setFieldError(field, '');
  $('e-form').textContent = '';
}

function validateForm() {
  const title = $('f-title').value.trim();
  const description = $('f-desc').value.trim();
  const severity = $('f-sev').value;
  const errors = {};
  if (!title) errors.title = 'Title is required.';
  else if (title.length > 120) errors.title = 'Title must be 120 characters or fewer.';
  if (description.length > 1000) errors.description = 'Description must be 1000 characters or fewer.';
  if (!severity) errors.severity = 'Please choose a severity.';
  return { errors, values: { title, description, severity } };
}

function openModal() {
  form.reset();
  clearFormErrors();
  modal.showModal();
  $('f-title').focus();
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearFormErrors();
  const { errors, values } = validateForm();
  if (Object.keys(errors).length > 0) {
    for (const field of FIELDS) setFieldError(field, errors[field.name]);
    const first = FIELDS.find((f) => errors[f.name]);
    $(first.input).focus();
    return;
  }

  const saveBtn = $('save-btn');
  saveBtn.disabled = true;
  try {
    const created = await api('/api/incidents', { method: 'POST', body: JSON.stringify(values) });
    state.newestId = created.id;
    modal.close();
    await refresh();
  } catch (err) {
    if (err.details) {
      for (const field of FIELDS) setFieldError(field, err.details[field.name]);
    } else {
      $('e-form').textContent = err.status ? err.message : 'Cannot reach the API. Please try again.';
    }
  } finally {
    saveBtn.disabled = false;
  }
});

$('new-btn').addEventListener('click', openModal);
$('cancel-btn').addEventListener('click', () => modal.close());

wireFilters('severity-filters', 'severity');
wireFilters('status-filters', 'status');
refresh();
setInterval(refresh, 30000);
