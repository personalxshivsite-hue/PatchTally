import {
  openSync,
  constants,
  closeSync,
  readSync,
  fstatSync,
  lstatSync,
} from "node:fs";

export function read(path: string | URL, artifact = false) {
  const limit = (artifact ? 1 : 64) * 1024 * 1024;
  if (artifact && !lstatSync(path).isFile())
    throw Error("Expected a regular artifact");
  const fd = openSync(
    path,
    constants.O_RDONLY |
      constants.O_NONBLOCK |
      (artifact ? (constants.O_NOFOLLOW ?? 0) : 0),
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > limit)
      throw Error(
        artifact
          ? "Expected a regular artifact up to 1 MiB"
          : "Expected a regular file up to 64 MiB",
      );
    const buf = Buffer.alloc(stat.size + 1);
    let pos = 0;
    while (pos < buf.length) {
      const n = readSync(fd, buf, pos, buf.length - pos, null);
      if (!n) break;
      pos += n;
    }
    const after = fstatSync(fd);
    if (
      pos !== stat.size ||
      after.size !== stat.size ||
      after.mtimeMs !== stat.mtimeMs ||
      after.ctimeMs !== stat.ctimeMs
    )
      throw Error("Input changed during read");
    return new TextDecoder("utf-8", { fatal: true }).decode(
      buf.subarray(0, pos),
    );
  } finally {
    closeSync(fd);
  }
}
