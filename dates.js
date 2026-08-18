'use strict';

// Resolve a loose date token from the CLI into a canonical YYYY-MM-DD string.
// Accepts: ISO (2026-08-18), DD-MM-YYYY (18-08-2026), weekday names
// (tue / tuesday), and today / tomorrow. Weekdays resolve to the next
// occurrence on or after `today`.

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function iso(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(
    d.getDate(),
  ).padStart(2, '0')}`;
}

function resolveDate(token, today = new Date()) {
  const t = String(token || '').trim().toLowerCase();

  if (/^\d{4}-\d{2}-\d{2}$/.test(t)) return t;

  const dmy = /^(\d{2})-(\d{2})-(\d{4})$/.exec(t);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;

  if (t === 'today') return iso(today);
  if (t === 'tomorrow') {
    const d = new Date(today);
    d.setDate(d.getDate() + 1);
    return iso(d);
  }

  const wdIndex = WEEKDAYS.findIndex((w) => w === t || w.startsWith(t));
  if (wdIndex >= 0 && t.length >= 3) {
    const d = new Date(today);
    const delta = (wdIndex - d.getDay() + 7) % 7; // 0 => today if same weekday
    d.setDate(d.getDate() + delta);
    return iso(d);
  }

  throw new Error(`Unrecognised date: "${token}". Use YYYY-MM-DD, DD-MM-YYYY, a weekday, today, or tomorrow.`);
}

function weekdayName(isoDate) {
  const [y, m, d] = isoDate.split('-').map(Number);
  return WEEKDAYS[new Date(y, m - 1, d).getDay()];
}

module.exports = { resolveDate, weekdayName, iso };
