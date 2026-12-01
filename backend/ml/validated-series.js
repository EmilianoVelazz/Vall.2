'use strict';

// Equal duplicates are harmless; conflicting observations require source reconciliation.
function validatedPriceSeries(points, now = Date.now()) {
    const today = new Date(now).toISOString().slice(0, 10);
    const values = new Map();
    const conflicts = new Set();
    for (const row of Array.isArray(points) ? points : []) {
        if (typeof row?.date !== 'string' || row.value == null || typeof row.value === 'boolean' || typeof row.value === 'object' || String(row.value).trim() === '') {
            continue;
        }
        const rawDate = row.date.trim();
        if (!/^\d{4}-\d{2}-\d{2}(?:$|T\d{2}:\d{2})/.test(rawDate)) continue;
        const date = rawDate.slice(0, 10);
        const value = Number(row.value);
        const ms = Date.parse(date);
        if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== date || date > today || !Number.isFinite(value) || value <= 0) {
            continue;
        }
        if (values.has(date) && values.get(date) !== value) conflicts.add(date);
        values.set(date, value);
    }
    return [...values]
        .filter(([date]) => !conflicts.has(date))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, value]) => ({ date, value }));
}

module.exports = { validatedPriceSeries };
