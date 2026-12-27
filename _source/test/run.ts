/*
 * Mailfish – tests of the engine (vault, encrypted store, mail, filters, contacts, developer tools).
 *
 *   npm test             everything that needs no mail server
 *   npm run test:live    additionally logs in to the two mailboxes named in test/.accounts.json
 *                        (copy test/accounts.example.json; the file is never committed)
 *
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { root, tests, workRoot } from './harness';
import './unit';
import { cleanupAll } from './unit-helpers';
import { cleanupLive, registerLive } from './live';

async function main(): Promise<void> {
  const live = process.argv.includes('--live');
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).toLowerCase();
  // Left-overs of runs that were interrupted; a run that is still going (another terminal) keeps its folder.
  const base = path.join(root, '.test-data');
  for (const name of await fs.readdir(base).catch(() => [] as string[])) {
    const stat = await fs.stat(path.join(base, name)).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > 30 * 60_000) await fs.rm(path.join(base, name), { recursive: true, force: true }).catch(() => undefined);
  }
  await fs.mkdir(workRoot, { recursive: true });
  if (live) await registerLive();
  const runtime = process.versions.electron ? `Electron ${process.versions.electron} (Node ${process.versions.node})` : `Node ${process.versions.node}`;
  console.log(`Mailfish engine tests – ${runtime}, OpenSSL ${process.versions.openssl}${live ? ', with live mail server' : ''}\n`);

  let failed = 0;
  let ran = 0;
  let group = '';
  const started = Date.now();
  for (const t of tests) {
    if (only && !`${t.group} ${t.name}`.toLowerCase().includes(only)) continue;
    if (t.group !== group) {
      group = t.group;
      console.log(`\n${group}`);
    }
    ran++;
    const t0 = Date.now();
    try {
      await t.fn();
      console.log(`  ok    ${t.name} (${Date.now() - t0} ms)`);
    } catch (err) {
      failed++;
      console.log(`  FAIL  ${t.name}\n        ${(err as Error).stack?.split('\n').slice(0, 5).join('\n        ')}`);
    }
  }
  // Engines, mock servers and temporary folders the offline tests opened.
  for (const problem of await cleanupAll().catch((err) => [(err as Error).message])) console.log(`cleanup: ${problem}`);
  if (live) await cleanupLive().catch((err) => console.log(`\ncleanup: ${(err as Error).message}`));
  await fs.rm(workRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  await fs.rmdir(base).catch(() => undefined); // only when no other run uses it
  console.log(`\n${ran - failed} of ${ran} passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
