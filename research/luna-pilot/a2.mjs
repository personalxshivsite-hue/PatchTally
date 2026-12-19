export function merge(ranges) {
  const sorted = ranges
    .filter(([start, end]) => end > start)
    .map(([start, end]) => [start, end])
    .sort((left, right) => left[0] - right[0] || left[1] - right[1]);

  const merged = [];
  for (const [start, end] of sorted) {
    const previous = merged[merged.length - 1];
    if (previous === undefined || start > previous[1]) {
      merged.push([start, end]);
    } else if (end > previous[1]) {
      previous[1] = end;
    }
  }
  return merged;
}

export function retry(header, now) {
  if (typeof header !== "string") return null;
  const value = header.trim();

  if (/^[0-9]+$/.test(value)) {
    const seconds = Number(value);
    if (seconds >= 60) return 60000;
    return seconds * 1000;
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (date.toUTCString() !== value) return null;

  const delay = timestamp - now;
  if (delay <= 0) return 0;
  return Math.min(delay, 60000);
}

function utf8Bytes(codePoint) {
  const value = codePoint.codePointAt(0);
  if (value <= 0x7f) return 1;
  if (value <= 0x7ff) return 2;
  if (value <= 0xffff) return 3;
  return 4;
}

export function chunks(text, limit) {
  const result = [];
  let chunk = "";
  let chunkBytes = 0;

  for (const codePoint of text) {
    const bytes = utf8Bytes(codePoint);
    if (bytes > limit) {
      throw new RangeError("A code point exceeds the byte limit");
    }
    if (chunkBytes + bytes > limit) {
      result.push(chunk);
      chunk = "";
      chunkBytes = 0;
    }
    chunk += codePoint;
    chunkBytes += bytes;
  }

  if (chunk !== "") result.push(chunk);
  return result;
}
