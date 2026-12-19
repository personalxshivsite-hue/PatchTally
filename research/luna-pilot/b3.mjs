export function merge(ranges) {
  const sorted = ranges
    .filter(([start, end]) => end > start)
    .map(([start, end]) => [start, end])
    .sort((left, right) => {
      if (left[0] !== right[0]) return left[0] < right[0] ? -1 : 1;
      if (left[1] !== right[1]) return left[1] < right[1] ? -1 : 1;
      return 0;
    });

  const result = [];
  for (const [start, end] of sorted) {
    const previous = result[result.length - 1];
    if (previous === undefined || start > previous[1]) {
      result.push([start, end]);
    } else if (end > previous[1]) {
      previous[1] = end;
    }
  }
  return result;
}

export function retry(header, now) {
  if (typeof header !== "string") return null;
  const value = header.trim();

  if (/^[0-9]+$/.test(value)) {
    const seconds = Number(value);
    if (!Number.isFinite(seconds) || seconds >= 60) return 60000;
    return seconds * 1000;
  }

  if (!/^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value)) {
    return null;
  }

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return null;
  const date = new Date(timestamp);
  if (date.toUTCString() !== value) return null;
  return Math.min(60000, Math.max(0, timestamp - now));
}

export function chunks(text, limit) {
  if (!Number.isInteger(limit) || limit <= 0) {
    throw new RangeError("limit must be a positive integer");
  }
  if (text.length === 0) return [];

  const result = [];
  let current = "";
  let currentBytes = 0;

  for (const point of text) {
    const codePoint = point.codePointAt(0);
    const bytes = codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > limit) throw new RangeError("a code point exceeds the byte limit");
    if (currentBytes + bytes > limit) {
      result.push(current);
      current = "";
      currentBytes = 0;
    }
    current += point;
    currentBytes += bytes;
  }

  if (current.length > 0) result.push(current);
  return result;
}
