// Builds the Windows release of mailfish and files it into the repository layout:
//
//   ../_releases/_executable/mailfish-<version>-setup.exe      installer (NSIS)
//   ../_releases/_executable/mailfish-<version>-portable.7z    unpack anywhere, keeps its data next to the program
//   ../_releases/_executable/mailfish-<version>-sha256.txt     checksums of the two files above
//   ../_releases/_source/<version>.zip                        this folder without dependencies and build output
//   ../_licenses/*.lic                                        licence of every bundled third-party package
//
// release/ (git-ignored) is only the working folder of electron-builder.
// Both program files are packed with the strongest LZMA settings: GitHub refuses files above 100 MiB.
//
//   node scripts/dist.mjs [--skip-installer | --source-only]
//
// --source-only writes the source archive again and leaves the program files alone: for a change
// that does not reach the program (a test, a script, a comment).
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { access, copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const repo = path.resolve(root, '..');
const release = path.join(root, 'release');
const executables = path.join(repo, '_releases', '_executable');
const sources = path.join(repo, '_releases', '_source');
const skipInstaller = process.argv.includes('--skip-installer');
const sourceOnly = process.argv.includes('--source-only');

function run(command, args, cwd = root) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, stdio: 'inherit', shell: false });
    child.on('error', reject);
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(`${path.basename(command)} ${args[0] ?? ''} exited with code ${code}`))));
  });
}

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function walk(dir, base = dir, out = []) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(full, base, out);
    else if (entry.isFile()) out.push({ full, relative: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

function dosDateTime(date) {
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  const day = ((date.getFullYear() - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  return { time, day };
}

/** A small, dependency-free ZIP writer (deflate, UTF-8 names, files below 4 GiB). */
async function writeZip(target, entries) {
  const out = createWriteStream(target);
  const write = (buffer) => new Promise((resolve, reject) => out.write(buffer, (err) => (err ? reject(err) : resolve())));
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const data = entry.data ?? (await readFile(entry.full));
    const packed = zlib.deflateRawSync(data, { level: 9 });
    const stored = packed.length >= data.length;
    const body = stored ? data : packed;
    const name = Buffer.from(entry.name, 'utf8');
    const { time, day } = dosDateTime(entry.mtime ?? new Date());
    const crc = zlib.crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6);
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(day, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    await write(Buffer.concat([local, name]));
    await write(body);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(20, 6);
    header.writeUInt16LE(0x0800, 8);
    header.writeUInt16LE(stored ? 0 : 8, 10);
    header.writeUInt16LE(time, 12);
    header.writeUInt16LE(day, 14);
    header.writeUInt32LE(crc, 16);
    header.writeUInt32LE(body.length, 20);
    header.writeUInt32LE(data.length, 24);
    header.writeUInt16LE(name.length, 28);
    header.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([header, name]));
    offset += 30 + name.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  await write(directory);
  await write(end);
  await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
}

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256');
    createReadStream(file)
      .on('data', (chunk) => hash.update(chunk))
      .on('end', () => resolve(hash.digest('hex')))
      .on('error', reject);
  });
}

const node = process.execPath;
const bin = (name) => path.join(root, 'node_modules', name);
const megabytes = async (file) => ((await stat(file)).size / 1048576).toFixed(1);

/**
 * A second lock on the same door: when test mailboxes are configured, no packed file may name
 * them or their server. The archive is not written otherwise.
 */
async function refuseTestMailboxes(entries) {
  let config;
  try {
    config = JSON.parse(await readFile(path.join(root, 'test', '.accounts.json'), 'utf8'));
  } catch {
    return;
  }
  const names = [config.host, ...(config.accounts ?? []).flatMap((a) => [a.email, a.username])].filter((v) => typeof v === 'string' && v.length >= 6).map((v) => v.toLowerCase());
  if (!names.length) return;
  for (const entry of entries) {
    const text = (await readFile(entry.full)).toString('latin1').toLowerCase();
    if (names.some((name) => text.includes(name))) throw new Error(`${entry.name} names a test mailbox or its server – the source archive was not written.`);
  }
}

/**
 * The source archive: this folder without what "npm install" and the build create, and without
 * anything hidden. Hidden files and folders are private by convention here – test/.accounts.json
 * holds the passwords of the test mailboxes – so nothing whose name starts with a dot is packed.
 */
async function writeSourceArchive() {
  const SKIP = [/^node_modules\//, /^dist\//, /^release\//, /(^|\/)\.[^/]+(\/|$)/, /\.log$/];
  const entries = [];
  for (const file of await walk(root)) {
    if (SKIP.some((rule) => rule.test(file.relative))) continue;
    entries.push({ name: file.relative, full: file.full, mtime: (await stat(file.full)).mtime });
  }
  await refuseTestMailboxes(entries);
  entries.sort((a, b) => a.name.localeCompare(b.name));
  await mkdir(sources, { recursive: true });
  const target = path.join(sources, `${pkg.version}.zip`);
  await writeZip(target, entries);
  return { target, count: entries.length };
}

if (sourceOnly) {
  const source = await writeSourceArchive();
  console.log(`\nSource ${pkg.version}:\n  _releases/_source/${pkg.version}.zip  (${await megabytes(source.target)} MiB, ${source.count} files)`);
  process.exit(0);
}

console.log(`\n› building mailfish ${pkg.version} (production)`);
const buildArgs = [path.join(root, 'scripts', 'build.mjs'), '--production', `--licenses=${path.join(repo, '_licenses')}`];
await run(node, buildArgs);

if (!(await exists(path.join(root, 'build', 'icon.ico')))) {
  console.log('\n› rendering the icon');
  await run(path.join(bin('electron'), 'dist', 'electron.exe'), [path.join(root, 'scripts', 'make-icon.mjs')]);
  await run(node, buildArgs);
}

console.log('\n› packaging');
await run(node, [path.join(bin('electron-builder'), 'cli.js'), '--win', skipInstaller ? 'dir' : 'nsis', '--x64', '--publish', 'never']);

console.log('\n› portable archive');
const unpacked = path.join(release, 'win-unpacked');
const folder = `mailfish-${pkg.version}-portable`;
const portableNote =
  'mailfish portable\r\n\r\n' +
  'While this file is next to mailfish.exe, mailfish keeps its encrypted vault and its\r\n' +
  'settings in the folder "mailfish-data" beside the program and writes nothing to the\r\n' +
  'Windows user profile. Delete this file to use the normal per-user location instead.\r\n';

/** electron-builder downloads 7-Zip for the installer; the portable archive reuses it. */
async function find7za() {
  const cache = process.env.ELECTRON_BUILDER_CACHE || path.join(process.env.LOCALAPPDATA ?? '', 'electron-builder', 'Cache');
  if (!(await exists(cache))) return null;
  const hits = (await walk(cache)).filter((f) => /(^|\/)7za\.exe$/i.test(f.relative));
  return (hits.find((f) => /x64/i.test(f.relative)) ?? hits[0])?.full ?? null;
}

for (const stale of await readdir(release)) {
  if (/^mailfish-.*-portable\.(zip|7z)$/.test(stale) || stale === 'SHA256SUMS.txt') await rm(path.join(release, stale), { force: true });
}
let portable;
const sevenZip = await find7za();
if (sevenZip) {
  // 7-Zip stores the folder under the name it has on disk, so it is renamed while packing.
  portable = path.join(release, `${folder}.7z`);
  const staged = path.join(release, folder);
  await rm(staged, { recursive: true, force: true });
  await writeFile(path.join(unpacked, 'portable.txt'), portableNote);
  await rename(unpacked, staged);
  try {
    await run(sevenZip, ['a', '-t7z', '-mx=9', '-m0=lzma2', '-md=128m', '-mfb=273', '-ms=on', '-bso0', '-bsp0', portable, folder], release);
  } finally {
    await rename(staged, unpacked);
    await rm(path.join(unpacked, 'portable.txt'), { force: true });
  }
} else {
  console.log('  7-Zip was not found in the electron-builder cache – writing a .zip instead (larger than GitHub accepts).');
  portable = path.join(release, `${folder}.zip`);
  const entries = [];
  for (const file of await walk(unpacked)) entries.push({ name: `${folder}/${file.relative}`, full: file.full, mtime: (await stat(file.full)).mtime });
  entries.push({ name: `${folder}/portable.txt`, data: Buffer.from(portableNote) });
  await writeZip(portable, entries);
}

console.log('\n› filing the release');
await mkdir(executables, { recursive: true });
await mkdir(sources, { recursive: true });
for (const old of await readdir(executables)) {
  if (old.startsWith(`mailfish-${pkg.version}-`)) await rm(path.join(executables, old), { force: true });
}
const artifacts = [portable];
const installer = path.join(release, `mailfish-${pkg.version}-setup.exe`);
if (!skipInstaller) artifacts.unshift(installer);
const sums = [];
for (const file of artifacts) {
  await copyFile(file, path.join(executables, path.basename(file)));
  sums.push(`${await sha256(file)}  ${path.basename(file)}`);
}
const sumsName = `mailfish-${pkg.version}-sha256.txt`;
await writeFile(path.join(executables, sumsName), sums.join('\n') + '\n');

const source = await writeSourceArchive();

const LIMIT = 100 * 1024 * 1024;
console.log(`\nRelease ${pkg.version}:`);
for (const file of artifacts) {
  const target = path.join(executables, path.basename(file));
  const size = (await stat(target)).size;
  console.log(`  _releases/_executable/${path.basename(file)}  (${await megabytes(target)} MiB)${size > LIMIT ? '  ← above the 100 MiB limit of GitHub!' : ''}`);
}
console.log(`  _releases/_executable/${sumsName}`);
console.log(`  _releases/_source/${pkg.version}.zip  (${await megabytes(source.target)} MiB, ${source.count} files)`);
