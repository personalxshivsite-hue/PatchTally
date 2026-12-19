export function merge(ranges) {
  const sorted = ranges
    .map(([start, end]) => [start, end])
    .filter(([start, end]) => start < end)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged = [];
  for (const [start, end] of sorted) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) {
      if (end > last[1]) last[1] = end;
    } else {
      merged.push([start, end]);
    }
  }
  return merged;
}

export function retry(header, now) {
  if (typeof header !== 'string') return null;
  const value = header.trim();

  if (/^[0-9]+$/.test(value)) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds >= 60) return 60000;
    return seconds * 1000;
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (date.toUTCString() !== value) return null;

  return Math.min(60000, Math.max(0, timestamp - now));
}

function utf8Length(codePoint) {
  const value = codePoint.codePointAt(0);
  if (value <= 0x7f) return 1;
  if (value <= 0x7ff) return 2;
  if (value <= 0xffff) return 3;
  return 4;
}

export function chunks(text, limit) {
  const result = [];
  let chunk = '';
  let byteLength = 0;

  for (const codePoint of text) {
    const size = utf8Length(codePoint);
    if (size > limit) throw new RangeError('A Unicode code point exceeds the byte limit');
    if (byteLength + size > limit) {
      result.push(chunk);
      chunk = '';
      byteLength = 0;
    }
    chunk += codePoint;
    byteLength += size;
  }

  if (chunk !== '') result.push(chunk);
  return result;
}
