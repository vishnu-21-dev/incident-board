'use strict';

const SEVERITIES = ['low', 'medium', 'high'];
const STATUSES = ['open', 'investigating', 'closed'];
const NEXT_STATUS = { open: 'investigating', investigating: 'closed' };

function validateNewIncident(body) {
  const errors = {};
  const data = body && typeof body === 'object' ? body : {};

  const title = typeof data.title === 'string' ? data.title.trim() : '';
  if (!title) errors.title = 'Title is required';
  else if (title.length > 120) errors.title = 'Title must be 120 characters or fewer';

  let description = '';
  if (data.description !== undefined && data.description !== null) {
    if (typeof data.description !== 'string') {
      errors.description = 'Description must be text';
    } else {
      description = data.description.trim();
      if (description.length > 1000) errors.description = 'Description must be 1000 characters or fewer';
    }
  }

  if (!SEVERITIES.includes(data.severity)) {
    errors.severity = `Severity must be one of: ${SEVERITIES.join(', ')}`;
  }

  return { errors, value: { title, description, severity: data.severity } };
}

function parseId(raw) {
  return /^\d{1,10}$/.test(raw) ? Number(raw) : null;
}

module.exports = { SEVERITIES, STATUSES, NEXT_STATUS, validateNewIncident, parseId };
