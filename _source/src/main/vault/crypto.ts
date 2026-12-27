/*
 * Mailfish – cryptography of the vault and of the message cache.
 *
 *   master password ──Argon2id(salt, memory, iterations)──▶ key-encryption key (KEK, 256 bit)
 *   KEK ──AES-256-GCM──▶ wraps a random data-encryption key (DEK, 256 bit)
 *   DEK ──AES-256-GCM──▶ encrypts the vault contents (JSON): accounts, passwords, filters …
 *
 *   The vault contents hold one more random key, the store key. From it HKDF-SHA-256 derives
 *     · the content key  (AES-256-GCM)   – every cache file: message lists, message sources, contacts
 *     · the name key     (HMAC-SHA-256)  – file names, so that the folder listing reveals nothing
 *
 * Every encryption uses a fresh random 96-bit nonce and binds what the data is (format, version,
 * KDF parameters, or the logical name of a cache file) as additional authenticated data, so a
 * tampered, downgraded or swapped file fails authentication instead of being silently accepted.
 * Changing the master password generates a new salt and a new DEK and re-encrypts the vault, so an
 * old password cannot open later versions.
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from 'node:crypto';
import zlib from 'node:zlib';
import { argon2id } from 'hash-wasm';
import type { KdfProfile } from '../../shared/types';

export const VAULT_FORMAT = 'mailfish-vault';
export const VAULT_VERSION = 1;
const CIPHER = 'aes-256-gcm';
const KEY_BYTES = 32;
const NONCE_BYTES = 12;
const SALT_BYTES = 16;

export interface KdfParams {
  algorithm: 'argon2id';
  memoryKiB: number;
  iterations: number;
  parallelism: number;
  /** base64 */
  salt: string;
}

export interface Sealed {
  /** base64 */
  nonce: string;
  ciphertext: string;
  tag: string;
}

export interface VaultEnvelope {
  format: typeof VAULT_FORMAT;
  version: number;
  cipher: typeof CIPHER;
  kdf: KdfParams;
  wrappedKey: Sealed;
  payload: Sealed;
  createdAt: string;
  updatedAt: string;
}

export const KDF_PROFILES: Record<KdfProfile, { memoryKiB: number; iterations: number; parallelism: number }> = {
  // OWASP's minimum recommendation for Argon2id is 19 MiB / 2 iterations; all profiles are well above it.
  standard: { memoryKiB: 64 * 1024, iterations: 3, parallelism: 1 },
  strong: { memoryKiB: 256 * 1024, iterations: 4, parallelism: 1 },
  maximum: { memoryKiB: 1024 * 1024, iterations: 4, parallelism: 1 },
};

/** Limits accepted when opening a vault, so that a crafted file cannot exhaust memory. */
const KDF_LIMITS = { minMemoryKiB: 8 * 1024, maxMemoryKiB: 2 * 1024 * 1024, maxIterations: 64, maxParallelism: 16 };

export class VaultCryptoError extends Error {
  constructor(
    message: string,
    public code: 'BAD_PASSWORD' | 'CORRUPT' | 'UNSUPPORTED',
  ) {
    super(message);
    this.name = 'VaultCryptoError';
  }
}

export function newKdfParams(profile: KdfProfile): KdfParams {
  return { algorithm: 'argon2id', ...KDF_PROFILES[profile], salt: randomBytes(SALT_BYTES).toString('base64') };
}

function assertKdfParams(kdf: KdfParams): void {
  if (
    !kdf ||
    kdf.algorithm !== 'argon2id' ||
    !Number.isInteger(kdf.memoryKiB) ||
    !Number.isInteger(kdf.iterations) ||
    !Number.isInteger(kdf.parallelism) ||
    kdf.memoryKiB < KDF_LIMITS.minMemoryKiB ||
    kdf.memoryKiB > KDF_LIMITS.maxMemoryKiB ||
    kdf.iterations < 1 ||
    kdf.iterations > KDF_LIMITS.maxIterations ||
    kdf.parallelism < 1 ||
    kdf.parallelism > KDF_LIMITS.maxParallelism ||
    typeof kdf.salt !== 'string' ||
    Buffer.from(kdf.salt, 'base64').length < 8
  ) {
    throw new VaultCryptoError('The vault uses key-derivation parameters this version of Mailfish does not accept.', 'UNSUPPORTED');
  }
}

/** Derives the key-encryption key from the master password. */
export async function deriveKey(password: string, kdf: KdfParams): Promise<Buffer> {
  assertKdfParams(kdf);
  // NFKC makes the same password typed on different keyboards/IMEs produce the same bytes.
  const passwordBytes = Buffer.from(password.normalize('NFKC'), 'utf8');
  try {
    const hash = await argon2id({
      password: passwordBytes,
      salt: Buffer.from(kdf.salt, 'base64'),
      parallelism: kdf.parallelism,
      iterations: kdf.iterations,
      memorySize: kdf.memoryKiB,
      hashLength: KEY_BYTES,
      outputType: 'binary',
    });
    return Buffer.from(hash.buffer, hash.byteOffset, hash.byteLength);
  } finally {
    passwordBytes.fill(0);
  }
}

function kdfAad(kdf: KdfParams): string {
  return `${VAULT_FORMAT}|v${VAULT_VERSION}|key|${kdf.algorithm}|${kdf.memoryKiB}|${kdf.iterations}|${kdf.parallelism}|${kdf.salt}`;
}

const PAYLOAD_AAD = `${VAULT_FORMAT}|v${VAULT_VERSION}|payload`;

export function seal(key: Buffer, plaintext: Buffer, aad: string): Sealed {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, key, nonce);
  cipher.setAAD(Buffer.from(aad, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return { nonce: nonce.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

/** Throws when the key is wrong or the data was modified. */
export function unseal(key: Buffer, sealed: Sealed, aad: string): Buffer {
  const nonce = Buffer.from(sealed.nonce, 'base64');
  const tag = Buffer.from(sealed.tag, 'base64');
  if (nonce.length !== NONCE_BYTES || tag.length !== 16) throw new Error('malformed sealed box');
  const decipher = createDecipheriv(CIPHER, key, nonce);
  decipher.setAAD(Buffer.from(aad, 'utf8'));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(Buffer.from(sealed.ciphertext, 'base64')), decipher.final()]);
}

export function parseEnvelope(text: string): VaultEnvelope {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new VaultCryptoError('The vault file is damaged (not valid JSON).', 'CORRUPT');
  }
  const env = raw as Partial<VaultEnvelope>;
  if (!env || env.format !== VAULT_FORMAT) throw new VaultCryptoError('This file is not a Mailfish vault.', 'CORRUPT');
  if (env.version !== VAULT_VERSION || env.cipher !== CIPHER) {
    throw new VaultCryptoError('The vault was created by a newer version of Mailfish.', 'UNSUPPORTED');
  }
  for (const box of [env.wrappedKey, env.payload]) {
    if (!box || typeof box.nonce !== 'string' || typeof box.ciphertext !== 'string' || typeof box.tag !== 'string') {
      throw new VaultCryptoError('The vault file is damaged (missing fields).', 'CORRUPT');
    }
  }
  assertKdfParams(env.kdf as KdfParams);
  return env as VaultEnvelope;
}

export interface OpenedVault {
  /** Data-encryption key. Kept in memory while the vault is unlocked. */
  dek: Buffer;
  plaintext: Buffer;
}

export async function createEnvelope(password: string, profile: KdfProfile, plaintext: Buffer): Promise<{ envelope: VaultEnvelope; dek: Buffer }> {
  const kdf = newKdfParams(profile);
  const kek = await deriveKey(password, kdf);
  const dek = randomBytes(KEY_BYTES);
  try {
    const now = new Date().toISOString();
    const envelope: VaultEnvelope = {
      format: VAULT_FORMAT,
      version: VAULT_VERSION,
      cipher: CIPHER,
      kdf,
      wrappedKey: seal(kek, dek, kdfAad(kdf)),
      payload: seal(dek, plaintext, PAYLOAD_AAD),
      createdAt: now,
      updatedAt: now,
    };
    return { envelope, dek };
  } finally {
    kek.fill(0);
  }
}

/** Unwraps the data key with the master password. Throws BAD_PASSWORD when it does not fit. */
export async function unwrapKey(envelope: VaultEnvelope, password: string): Promise<Buffer> {
  const kek = await deriveKey(password, envelope.kdf);
  try {
    return unseal(kek, envelope.wrappedKey, kdfAad(envelope.kdf));
  } catch {
    throw new VaultCryptoError('Wrong master password.', 'BAD_PASSWORD');
  } finally {
    kek.fill(0);
  }
}

export async function openEnvelope(envelope: VaultEnvelope, password: string): Promise<OpenedVault> {
  const dek = await unwrapKey(envelope, password);
  try {
    return { dek, plaintext: unseal(dek, envelope.payload, PAYLOAD_AAD) };
  } catch {
    dek.fill(0);
    throw new VaultCryptoError('The vault contents failed the integrity check; the file is damaged or was modified.', 'CORRUPT');
  }
}

/** Re-encrypts the contents under the existing data key. */
export function resealPayload(envelope: VaultEnvelope, dek: Buffer, plaintext: Buffer): VaultEnvelope {
  return { ...envelope, payload: seal(dek, plaintext, PAYLOAD_AAD), updatedAt: new Date().toISOString() };
}

/* ------------------------------------------------------------------ */
/* Cache files                                                          */
/* ------------------------------------------------------------------ */

const BOX_MAGIC = Buffer.from('MFB1', 'ascii');
const BOX_HEADER = BOX_MAGIC.length + 1 + NONCE_BYTES + 16;

export function newStoreKey(): string {
  return randomBytes(KEY_BYTES).toString('base64');
}

export interface StoreKeys {
  content: Buffer;
  names: Buffer;
}

/** Derives the two independent keys of the cache from the store key kept in the vault. */
export function deriveStoreKeys(storeKey: string): StoreKeys {
  const master = Buffer.from(storeKey, 'base64');
  if (master.length !== KEY_BYTES) throw new VaultCryptoError('The vault holds a damaged cache key.', 'CORRUPT');
  try {
    const sub = (purpose: string) => Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), Buffer.from(`mailfish-store|v1|${purpose}`, 'utf8'), KEY_BYTES));
    return { content: sub('content'), names: sub('names') };
  } finally {
    master.fill(0);
  }
}

/** File name of a cache entry: a keyed hash, so names and counts of folders stay private. */
export function storeFileName(keys: StoreKeys, logicalName: string): string {
  return createHmac('sha256', keys.names).update(logicalName, 'utf8').digest('hex').slice(0, 40);
}

/**
 * Encrypts one cache file:  "MFB1" | flags | nonce(12) | tag(16) | ciphertext.
 * The logical name is authenticated, so a file cannot be swapped for another one.
 * Bit 0 of the flags tells that the plaintext was deflated before encryption.
 */
export function sealBytes(keys: StoreKeys, logicalName: string, plaintext: Buffer, compress = true): Buffer {
  let body = plaintext;
  let flags = 0;
  if (compress && plaintext.length > 256) {
    const packed = zlib.deflateRawSync(plaintext, { level: 5 });
    if (packed.length < plaintext.length * 0.92) {
      body = packed;
      flags |= 1;
    }
  }
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(CIPHER, keys.content, nonce);
  cipher.setAAD(Buffer.from(`mailfish-store|v1|${flags}|${logicalName}`, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(body), cipher.final()]);
  return Buffer.concat([BOX_MAGIC, Buffer.from([flags]), nonce, cipher.getAuthTag(), ciphertext]);
}

/** Throws when the key is wrong, the file was modified or it is not the file that was asked for. */
export function unsealBytes(keys: StoreKeys, logicalName: string, box: Buffer): Buffer {
  if (box.length < BOX_HEADER || !box.subarray(0, BOX_MAGIC.length).equals(BOX_MAGIC)) throw new VaultCryptoError('A cache file is damaged.', 'CORRUPT');
  const flags = box[BOX_MAGIC.length];
  const nonce = box.subarray(BOX_MAGIC.length + 1, BOX_MAGIC.length + 1 + NONCE_BYTES);
  const tag = box.subarray(BOX_MAGIC.length + 1 + NONCE_BYTES, BOX_HEADER);
  const decipher = createDecipheriv(CIPHER, keys.content, nonce);
  decipher.setAAD(Buffer.from(`mailfish-store|v1|${flags}|${logicalName}`, 'utf8'));
  decipher.setAuthTag(tag);
  let body: Buffer;
  try {
    body = Buffer.concat([decipher.update(box.subarray(BOX_HEADER)), decipher.final()]);
  } catch {
    throw new VaultCryptoError('A cache file failed the integrity check.', 'CORRUPT');
  }
  // A crafted file must not be able to exhaust memory when it is unpacked.
  return flags & 1 ? zlib.inflateRawSync(body, { maxOutputLength: 1024 * 1024 * 1024 }) : body;
}
