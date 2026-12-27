/*
 * Mailfish – where the settings, the vault and the encrypted store live.
 *
 * Resolution order:
 *   1. --data-dir=<path> on the command line, or the MAILFISH_DATA_DIR environment variable  ("forced")
 *   2. a "mailfish-data" folder (or a "portable.txt" marker) next to the executable           ("portable")
 *   3. the folder the user picked in Settings, remembered in %APPDATA%\Mailfish\location.json   ("custom")
 *   4. %APPDATA%\Mailfish\data                                                                  ("default")
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { existsSync, readFileSync, accessSync, constants as fsConstants, mkdirSync } from 'node:fs';
import { promises as fs } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import type { DirectoryProbe, StorageLocation } from '../shared/types';
import { AppError, atomicWrite, pathExists } from './util';

export const VAULT_FILE = 'vault.mailfish';
export const SETTINGS_FILE = 'settings.json';
/** Encrypted messages, contacts and everything else that is not in the vault file itself. */
export const STORE_FOLDER = 'store';
const POINTER_FILE = 'location.json';
const PORTABLE_DIR = 'mailfish-data';
const PORTABLE_MARKER = 'portable.txt';

export interface PathEnvironment {
  /** %APPDATA%\Mailfish */
  appDataDir: string;
  /** Folder that contains the executable. */
  exeDir: string;
  argv: string[];
  env: NodeJS.ProcessEnv;
  packaged: boolean;
}

export interface ResolvedLocation {
  dataDir: string;
  defaultDir: string;
  source: StorageLocation['source'];
  pointerFile: string;
}

function readArg(argv: string[], name: string): string | undefined {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === `--${name}` && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1];
    if (arg.startsWith(`--${name}=`)) return arg.slice(name.length + 3);
  }
  return undefined;
}

export function resolveLocation(env: PathEnvironment): ResolvedLocation {
  const defaultDir = path.join(env.appDataDir, 'data');
  const pointerFile = path.join(env.appDataDir, POINTER_FILE);

  const forced = readArg(env.argv, 'data-dir') ?? env.env.MAILFISH_DATA_DIR;
  if (forced && forced.trim()) {
    return { dataDir: path.resolve(forced.trim()), defaultDir, source: 'forced', pointerFile };
  }

  if (env.packaged) {
    const portableDir = path.join(env.exeDir, PORTABLE_DIR);
    if (existsSync(portableDir) || existsSync(path.join(env.exeDir, PORTABLE_MARKER))) {
      return { dataDir: portableDir, defaultDir, source: 'portable', pointerFile };
    }
  }

  try {
    const pointer = JSON.parse(readFileSync(pointerFile, 'utf8')) as { dataDir?: unknown };
    if (typeof pointer.dataDir === 'string' && pointer.dataDir.trim() && path.isAbsolute(pointer.dataDir)) {
      const custom = path.normalize(pointer.dataDir);
      if (custom.toLowerCase() !== defaultDir.toLowerCase()) {
        return { dataDir: custom, defaultDir, source: 'custom', pointerFile };
      }
    }
  } catch {
    /* no pointer file: default location */
  }
  return { dataDir: defaultDir, defaultDir, source: 'default', pointerFile };
}

/** True when the folder exists (or can be created) and is writable. */
export function ensureDataDir(dir: string): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    accessSync(dir, fsConstants.R_OK | fsConstants.W_OK);
    return true;
  } catch {
    return false;
  }
}

export function describeLocation(loc: ResolvedLocation): StorageLocation {
  const vaultFile = path.join(loc.dataDir, VAULT_FILE);
  return {
    dataDir: loc.dataDir,
    defaultDir: loc.defaultDir,
    source: loc.source,
    vaultFile,
    settingsFile: path.join(loc.dataDir, SETTINGS_FILE),
    vaultExists: existsSync(vaultFile),
    available: ensureDataDir(loc.dataDir),
  };
}

export async function probeDirectory(dir: string): Promise<DirectoryProbe> {
  const resolved = path.resolve(dir);
  const result: DirectoryProbe = { dir: resolved, exists: false, writable: false, vaultExists: false, settingsExists: false };
  if (!path.isAbsolute(dir)) {
    result.error = 'Please choose an absolute path.';
    return result;
  }
  try {
    const stat = await fs.stat(resolved);
    if (!stat.isDirectory()) {
      result.error = 'This path is a file, not a folder.';
      return result;
    }
    result.exists = true;
  } catch {
    result.exists = false;
  }
  if (result.exists) {
    const probe = path.join(resolved, `.mailfish-write-test-${process.pid}`);
    try {
      await fs.writeFile(probe, '');
      await fs.rm(probe, { force: true });
      result.writable = true;
    } catch {
      result.error = 'Mailfish cannot write to this folder.';
    }
    result.vaultExists = await pathExists(path.join(resolved, VAULT_FILE));
    result.settingsExists = await pathExists(path.join(resolved, SETTINGS_FILE));
  } else {
    // A folder that does not exist yet is fine as long as it can be created.
    let parent = path.dirname(resolved);
    while (!(await pathExists(parent)) && path.dirname(parent) !== parent) parent = path.dirname(parent);
    try {
      await fs.access(parent, fsConstants.W_OK);
      result.writable = true;
    } catch {
      result.error = 'The folder does not exist and cannot be created.';
    }
  }
  return result;
}

async function measure(dir: string): Promise<{ files: number; bytes: number }> {
  let files = 0;
  let bytes = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    files++;
    bytes += (await fs.stat(path.join(entry.parentPath, entry.name))).size;
  }
  return { files, bytes };
}

async function sha256File(file: string): Promise<string> {
  return createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

/**
 * Points Mailfish at a new data folder.
 *   move  – copy the current vault, settings and encrypted store there (the target must not hold a vault yet)
 *   use   – adopt the vault that is already there
 *   fresh – start with an empty vault there (the target must not hold a vault yet)
 * The caller restarts the application afterwards.
 */
/**
 * Everything that can refuse a change of location, asked before anything is closed or copied: the caller locks the
 * vault for the move, and a refusal after that would leave the user in front of a locked program for nothing.
 * Answers null when the folder is the one already in use.
 */
export async function checkLocationChange(current: ResolvedLocation, targetDir: string, mode: 'move' | 'use' | 'fresh'): Promise<{ target: string; probe: DirectoryProbe } | null> {
  if (current.source === 'forced' || current.source === 'portable') {
    throw new AppError('The data location is fixed by the command line or by portable mode and cannot be changed here.', 'LOCATION_FIXED');
  }
  if (!path.isAbsolute(targetDir)) throw new AppError('Please choose an absolute path.', 'BAD_PATH');
  const target = path.resolve(targetDir);
  if (target.toLowerCase() === current.dataDir.toLowerCase()) return null;

  await fs.mkdir(target, { recursive: true });
  const probe = await probeDirectory(target);
  if (!probe.writable) throw new AppError(probe.error ?? 'Mailfish cannot write to this folder.', 'NOT_WRITABLE');
  if (mode === 'use' && !probe.vaultExists) throw new AppError('There is no Mailfish vault in this folder.', 'NO_VAULT');
  if ((mode === 'move' || mode === 'fresh') && probe.vaultExists) {
    throw new AppError('This folder already contains a vault. Choose "use the existing vault" instead.', 'VAULT_EXISTS');
  }
  return { target, probe };
}

export async function changeLocation(
  current: ResolvedLocation,
  targetDir: string,
  mode: 'move' | 'use' | 'fresh',
  removeOld: boolean,
): Promise<void> {
  const checked = await checkLocationChange(current, targetDir, mode);
  if (!checked) return;
  const { target, probe } = checked;

  const copied: string[] = [];
  if (mode === 'move') {
    for (const name of [VAULT_FILE, `${VAULT_FILE}.bak`, SETTINGS_FILE]) {
      const from = path.join(current.dataDir, name);
      if (!(await pathExists(from))) continue;
      const to = path.join(target, name);
      await fs.copyFile(from, to);
      if ((await sha256File(from)) !== (await sha256File(to))) {
        throw new AppError(`Copying ${name} failed verification; nothing was changed.`, 'COPY_FAILED');
      }
      copied.push(from);
    }
    // The store holds the contacts and the cached mail; its files only make sense with this vault.
    const storeFrom = path.join(current.dataDir, STORE_FOLDER);
    if (await pathExists(storeFrom)) {
      const storeTo = path.join(target, STORE_FOLDER);
      await fs.rm(storeTo, { recursive: true, force: true });
      await fs.cp(storeFrom, storeTo, { recursive: true });
      const [a, b] = await Promise.all([measure(storeFrom), measure(storeTo)]);
      if (a.files !== b.files || a.bytes !== b.bytes) {
        await fs.rm(storeTo, { recursive: true, force: true });
        throw new AppError('Copying the encrypted store failed verification; nothing was changed.', 'COPY_FAILED');
      }
      copied.push(storeFrom);
    }
  } else if (!probe.settingsExists) {
    // Keep the look and feel when adopting a folder that has no settings yet.
    const from = path.join(current.dataDir, SETTINGS_FILE);
    if (await pathExists(from)) await fs.copyFile(from, path.join(target, SETTINGS_FILE));
  }

  if (target.toLowerCase() === current.defaultDir.toLowerCase()) {
    await fs.rm(current.pointerFile, { force: true });
  } else {
    await atomicWrite(current.pointerFile, JSON.stringify({ dataDir: target }, null, 2));
  }

  if (mode === 'move' && removeOld) {
    for (const file of copied) await fs.rm(file, { recursive: true, force: true, maxRetries: 4, retryDelay: 60 });
  }
}
