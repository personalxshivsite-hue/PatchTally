export function merge(ranges) {
  const sorted = [];
  for (const range of ranges) {
    const [start, end] = range;
    if (end > start) sorted.push([start, end]);
  }
  sorted.sort((a, b) => a[0] - b[0] || a[1] - b[1]);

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
    const seconds = BigInt(value);
    return seconds >= 60n ? 60_000 : Number(seconds) * 1_000;
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp) || new Date(timestamp).toUTCString() !== value) {
    return null;
  }
  return Math.min(60_000, Math.max(0, timestamp - now));
}

export function chunks(text, limit) {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("limit must be a positive integer");
  }

  const result = [];
  let current = "";
  let currentBytes = 0;

  for (const codePoint of text) {
    const value = codePoint.codePointAt(0);
    const bytes = value <= 0x7f ? 1 : value <= 0x7ff ? 2 : value <= 0xffff ? 3 : 4;
    if (bytes > limit) {
      throw new RangeError("a code point exceeds the byte limit");
    }
    if (currentBytes + bytes > limit) {
      result.push(current);
      current = "";
      currentBytes = 0;
    }
    current += codePoint;
    currentBytes += bytes;
  }

  if (current.length > 0) result.push(current);
  return result;
}
