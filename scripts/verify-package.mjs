#!/usr/bin/env node
import {writeFileSync} from "node:fs";

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, isAbsolute, join, resolve, sep } from "node:path";
import { gunzipSync } from "node:zlib";

const MAX_UNPACKED_BYTES = 128 * 1024 * 1024;

function fail(message) {
  throw new Error(message);
}

function readTarString(buffer) {
  const end = buffer.indexOf(0);
  return buffer.subarray(0, end < 0 ? buffer.length : end).toString("utf8");
}

function readTarSize(header) {
  const field = header.subarray(124, 136);
  if (field[0] & 0x80) fail("Base-256 tar sizes are not supported");
  const value = readTarString(field).trim();
  if (!value) return 0;
  if (!/^[0-7]+$/.test(value)) fail("Invalid tar entry size");
  return Number.parseInt(value, 8);
}

function parsePax(payload) {
  const fields = {};
  let offset = 0;
  while (offset < payload.length) {
    const space = payload.indexOf(0x20, offset);
    if (space < 0) fail("Invalid PAX tar header");
    const recordLength = Number.parseInt(payload.subarray(offset, space).toString(), 10);
    if (!Number.isInteger(recordLength) || recordLength <= space - offset + 2) {
      fail("Invalid PAX record length");
    }
    const recordEnd = offset + recordLength;
    if (recordEnd > payload.length || payload[recordEnd - 1] !== 0x0a) {
      fail("Truncated PAX record");
    }
    const record = payload.subarray(space + 1, recordEnd - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals > 0) fields[record.slice(0, equals)] = record.slice(equals + 1);
    offset = recordEnd;
  }
  return fields;
}

function listTarball(tarballPath) {
  const compressed = readFileSync(tarballPath);
  let archive;
  try {
    archive = gunzipSync(compressed, { maxOutputLength: MAX_UNPACKED_BYTES });
  } catch (error) {
    fail(`Could not read gzip package archive: ${error.message}`);
  }

  const files = new Map();
  let offset = 0;
  let localPax = {};
  let globalPax = {};
  let longName = null;
  while (offset + 512 <= archive.length) {
    const header = archive.subarray(offset, offset + 512);
    if (header.every((byte) => byte === 0)) break;
    const size = readTarSize(header);
    const bodyStart = offset + 512;
    const bodyEnd = bodyStart + size;
    if (bodyEnd > archive.length) fail("Truncated tar entry");

    const type = String.fromCharCode(header[156] || 0x30);
    const prefix = readTarString(header.subarray(345, 500));
    const baseName = readTarString(header.subarray(0, 100));
    const headerName = prefix ? `${prefix}/${baseName}` : baseName;
    const body = archive.subarray(bodyStart, bodyEnd);

    if (type === "x" || type === "g") {
      const parsed = parsePax(body);
      if (type === "g") globalPax = { ...globalPax, ...parsed };
      else localPax = parsed;
    } else if (type === "L") {
      longName = body.toString("utf8").replace(/\0+$/, "");
    } else {
      const name = localPax.path ?? longName ?? globalPax.path ?? headerName;
      localPax = {};
      longName = null;
      const normalized = name.replace(/\/$/, "");
      if (!normalized) fail("Empty tar entry name");
      if (type === "1" || type === "2") fail(`Package must not contain links: ${name}`);
      if (type !== "0" && type !== "\0" && type !== "5") {
        fail(`Unsupported tar entry type ${JSON.stringify(type)}: ${name}`);
      }
      if (type !== "5") {
        const previous = files.get(normalized);
        if (previous) fail(`Duplicate package entry: ${normalized}`);
        files.set(normalized, Buffer.from(body));
      }
    }

    offset = bodyStart + Math.ceil(size / 512) * 512;
  }
  return files;
}

function verifyPackageHygiene(tarballPath) {
  const files = listTarball(tarballPath);
  const names = [...files.keys()];
  const expected = [
    "package/package.json",
    "package/README.md",
    "package/LICENSE",
    "package/SECURITY.md",
    "package/dist/src/cli.js",
    "package/dist/src/analyze.js",
    "package/native/Cargo.toml",
    "package/native/Cargo.lock",
    "package/native/src/main.rs",
    "package/native/src/inspect.rs",
    "package/examples/demo.json",
    "package/examples/rollout.ndjson",
    "package/docs/format.md",
  ];
  for (const name of expected) {
    if (!files.has(name)) fail(`Package is missing required file: ${name}`);
  }

  const forbidden = names.filter((name) =>
    /^package\/native\/target\//.test(name) ||
    /^package\/(?:node_modules|test|src|scripts|\.git|\.github)(?:\/|$)/.test(name) ||
    /^package\/(?:package-lock\.json|tsconfig\.json|CONTRIBUTING\.md)$/.test(name),
  );
  if (forbidden.length) fail(`Package contains development-only files: ${forbidden.join(", ")}`);

  for (const name of names) {
    if (!name.startsWith("package/") || name.includes("\\")) {
      fail(`Invalid package path: ${name}`);
    }
    const relative = name.slice("package/".length);
    if (!relative || isAbsolute(relative) || relative.split("/").includes("..")) {
      fail(`Unsafe package path: ${name}`);
    }
  }

  let manifest;
  try {
    manifest = JSON.parse(files.get("package/package.json").toString("utf8"));
  } catch {
    fail("Packaged package.json is not valid JSON");
  }
  assert.equal(manifest.name, "patchtally", "unexpected package name");
  assert.equal(manifest.bin?.patchtally, "dist/src/cli.js", "package CLI entry point changed");
  const cli = files.get("package/dist/src/cli.js").toString("utf8");
  if (!cli.startsWith("#!/usr/bin/env node")) fail("Packaged CLI is missing its Node.js shebang");
  return { fileCount: names.length, version: manifest.version };
}

function findNpmCli() {
  const configured = process.env.npm_execpath;
  if (configured && existsSync(configured)) return resolve(configured);
  for (const entry of (process.env.PATH ?? "").split(delimiter)) {
    if (!entry) continue;
    const candidates = [
      join(entry, "node_modules", "npm", "bin", "npm-cli.js"),
      join(entry, "npm", "bin", "npm-cli.js"),
    ];
    if (process.platform !== "win32") {
      const executable = join(entry, "npm");
      if (existsSync(executable)) {
        try {
          const real = realpathSync(executable);
          if (real.endsWith(`${sep}npm-cli.js`)) candidates.unshift(real);
        } catch {
          // Continue with the conventional npm installation locations.
        }
      }
    }
    for (const candidate of candidates) {
      if (existsSync(candidate)) return resolve(candidate);
    }
  }
  return null;
}

function runNpm(args, cwd) {
  const npmCli = findNpmCli();
  if (!npmCli) fail("Could not locate npm's JavaScript CLI; run this script from a Node.js/npm installation");
  const result = spawnSync(process.execPath, [npmCli, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) fail(`npm could not be started: ${result.error.message}`);
  if (result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    fail(`npm exited with status ${result.status}`);
  }
}

function runCli(cliPath, args, cwd, parseJson = false) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    cwd,
    encoding: "utf8",
    windowsHide: true,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) fail(`Installed CLI could not be started: ${result.error.message}`);
  if (result.status !== 0) {
    process.stderr.write(result.stdout ?? "");
    process.stderr.write(result.stderr ?? "");
    fail(`Installed CLI ${args[0]} exited with status ${result.status}`);
  }
  if (!parseJson) return result.stdout.trim();
  try {
    return JSON.parse(result.stdout);
  } catch {
    fail(`Installed CLI ${args[0]} did not emit valid JSON`);
  }
}

function main() {
  if (process.argv.length !== 3) {
    fail("Usage: node scripts/verify-package.mjs <npm-pack-tarball>");
  }
  const tarballPath = resolve(process.argv[2]);
  if (!existsSync(tarballPath)) fail(`Package tarball does not exist: ${tarballPath}`);

  const packageInfo = verifyPackageHygiene(tarballPath);
  const tempRoot = mkdtempSync(join(tmpdir(), "patchtally-package-check-"));
  const installDir = join(tempRoot, "installed");
  try {
    runNpm(
      [
        "install",
        "--prefix",
        installDir,
        "--ignore-scripts",
        "--no-save",
        "--no-audit",
        "--no-fund",
        tarballPath,
      ],
      tempRoot,
    );

    const packageDir = join(installDir, "node_modules", "patchtally");
    const cliPath = join(packageDir, "dist", "src", "cli.js");
    if (!existsSync(cliPath)) fail("Installed package is missing its CLI");
    const binPath = join(installDir, "node_modules", ".bin", process.platform === "win32" ? "patchtally.cmd" : "patchtally");
    if (!existsSync(binPath)) fail("npm did not install the patchtally executable");

    const demo = runCli(cliPath, ["demo", "--format", "json"], tempRoot, true);
    assert.equal(typeof demo.study, "object", "demo output should contain study details");
    assert.equal(typeof demo.baseline, "object", "demo output should contain baseline metrics");

    const analysisDemo = runCli(cliPath, ["analyze", "--demo", "--format", "json"], tempRoot, true);
    assert.equal(analysisDemo.synthetic, true);
    assert.equal(analysisDemo.pairs[0].regressions, 1);
    const doctor = runCli(cliPath, ["doctor"], tempRoot);
    assert.match(doctor, /demo validated/, "doctor should validate packaged demo data");

    if(process.platform!=="win32"){
      const mock=join(tempRoot,"grok")
      writeFileSync(mock,"#!"+process.execPath+"\nconsole.log(JSON.stringify({text:'334',stopReason:'end_turn',usage:{total_tokens:10}}))\n",{mode:0o700})
      const profile=join(tempRoot,"custom.json")
      writeFileSync(profile,JSON.stringify({command:process.execPath,args:["-e","process.stdin.resume();console.log('334')"]}))
      const out=join(tempRoot,"trial")
      const run=spawnSync(process.execPath,[cliPath,"benchmark","--agents","grok,custom","--max-calls","10","--live","--out",out,"--custom",profile],{cwd:tempRoot,env:{PATH:tempRoot},encoding:"utf8"})
      assert.equal(run.status,0,run.stderr)
      assert.equal(JSON.parse(run.stdout).calls,10)
      assert.ok(existsSync(join(out,"index.html")))
      assert.ok(existsSync(join(out,"analysis.html")))
      const analysis = runCli(cliPath, ["analyze", out, "--format", "json"], tempRoot, true);
      assert.equal(analysis.calls, 10);
      assert.equal(analysis.agents[0].tokens, 50);
      assert.equal(analysis.agents[1].tokens, null);
      assert.deepEqual(analysis, JSON.parse(readFileSync(join(out, "analysis.json"), "utf8")));
      assert.equal(runCli(cliPath,["compare",join(out,"custom-2.json"),"--format","json"],tempRoot,true).baseline.tokens,50)
    }

    const demoPath = join(packageDir, "examples", "demo.json");
    const compared = runCli(cliPath, ["compare", demoPath, "--format", "json"], tempRoot, true);
    assert.equal(typeof compared.candidate, "object", "compare output should contain candidate metrics");

    const rolloutPath = join(packageDir, "examples", "rollout.ndjson");
    const inspected = runCli(cliPath, ["inspect", rolloutPath], tempRoot, true);
    assert.ok(inspected && typeof inspected === "object", "inspect output should be a JSON object");

    console.log(
      `Package verification passed: patchtally ${packageInfo.version}, ${packageInfo.fileCount} files; installed CLI smoke checks succeeded.`,
    );
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

try {
  main();
} catch (error) {
  console.error(`Package verification failed: ${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
}
