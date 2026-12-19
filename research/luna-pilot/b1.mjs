export function merge(ranges) {
  const sorted = ranges
    .filter(([start, end]) => start < end)
    .map(([start, end]) => [start, end])
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);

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
  if (typeof header !== "string") return null;
  const value = header.trim();

  if (/^[0-9]+$/.test(value)) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds >= 60) return 60_000;
    return seconds * 1_000;
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== value) return null;
  if (!Number.isFinite(now)) return null;
  const delay = timestamp - now;
  if (delay <= 0) return 0;
  return Math.min(delay, 60_000);
}

function codePointBytes(codePoint) {
  if (codePoint <= 0x7f) return 1;
  if (codePoint <= 0x7ff) return 2;
  if (codePoint <= 0xffff) return 3;
  return 4;
}

export function chunks(text, limit) {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("limit must be a positive integer");
  }

  const result = [];
  let chunk = "";
  let byteLength = 0;

  for (const codePoint of text) {
    const size = codePointBytes(codePoint.codePointAt(0));
    if (size > limit) throw new RangeError("a code point exceeds the byte limit");
    if (byteLength + size > limit) {
      result.push(chunk);
      chunk = "";
      byteLength = 0;
    }
    chunk += codePoint;
    byteLength += size;
  }

  if (chunk !== "") result.push(chunk);
  return result;
}
