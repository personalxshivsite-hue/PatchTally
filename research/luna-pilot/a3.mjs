export function merge(ranges) {
  const sorted = ranges
    .filter(([start, end]) => start < end)
    .map(([start, end]) => [start, end])
    .sort((a, b) => a[0] - b[0] || a[1] - b[1]);

  const merged = [];
  for (const [start, end] of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && start <= previous[1]) {
      if (end > previous[1]) previous[1] = end;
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
    return Math.min(seconds * 1000, 60000);
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (date.toUTCString() !== value) return null;

  return Math.min(Math.max(timestamp - now, 0), 60000);
}

export function chunks(text, limit) {
  const result = [];
  let chunk = "";
  let byteLength = 0;

  for (const codePoint of text) {
    const value = codePoint.codePointAt(0);
    const size = value <= 0x7f ? 1 : value <= 0x7ff ? 2 : value <= 0xffff ? 3 : 4;
    if (size > limit) throw new RangeError("A code point exceeds the byte limit");

    if (byteLength + size > limit) {
      result.push(chunk);
      chunk = "";
      byteLength = 0;
    }
    chunk += codePoint;
    byteLength += size;
  }

  if (chunk) result.push(chunk);
  return result;
}
