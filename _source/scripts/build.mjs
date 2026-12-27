// Mailfish build script (esbuild).
//   node scripts/build.mjs [--production] [--watch] [--tests [--suite=<name>]] [--licenses=<folder>]
//
// --tests --suite=unit-mail builds only test/unit-mail.ts (instead of everything test/unit.ts
// lists) into dist/test-unit-mail/run.js – handy while working on one group of tests.
//
// --licenses=<folder> also writes one <package>.lic file per bundled third-party package into
// that folder (the release script points it at ../_licenses).
import { build, context } from 'esbuild';
import { cp, mkdir, rm, readFile, readdir, writeFile, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const production = args.has('--production');
const watch = args.has('--watch');
const tests = args.has('--tests');
const suite = [...args].find((a) => a.startsWith('--suite='))?.slice('--suite='.length);
const licensesDir = [...args].find((a) => a.startsWith('--licenses='))?.slice('--licenses='.length);
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));

const define = {
  'process.env.NODE_ENV': JSON.stringify(production ? 'production' : 'development'),
  __APP_VERSION__: JSON.stringify(pkg.version),
};

/** Shared options for code that runs in Node (main process, preload, tests). */
const nodeBase = {
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  sourcemap: production ? false : 'linked',
  minify: false,
  // Everything is plain JavaScript; there are no native add-ons to ship.
  external: ['electron', '*.node'],
  define,
  logLevel: 'warning',
  metafile: true,
  absWorkingDir: root,
};

const targets = tests
  ? [
      {
        ...nodeBase,
        entryPoints: { run: 'test/run.ts' },
        outdir: suite ? `dist/test-${suite}` : 'dist/test',
        plugins: suite ? [{ name: 'one-suite', setup: (b) => b.onResolve({ filter: /^\.\/unit$/ }, () => ({ path: path.join(root, 'test', `${suite}.ts`) })) }] : [],
      },
    ]
  : [
      { ...nodeBase, entryPoints: { main: 'src/main/main.ts' }, outdir: 'dist/main' },
      { ...nodeBase, entryPoints: { preload: 'src/preload/preload.ts' }, outdir: 'dist/preload' },
      {
        bundle: true,
        platform: 'browser',
        format: 'iife',
        target: 'chrome130',
        entryPoints: { app: 'src/renderer/main.tsx' },
        outdir: 'dist/renderer',
        assetNames: 'assets/[name]-[hash]',
        loader: { '.woff2': 'file', '.woff': 'file', '.png': 'file', '.svg': 'dataurl' },
        jsx: 'automatic',
        sourcemap: production ? false : 'linked',
        minify: production,
        define,
        logLevel: 'warning',
        metafile: true,
        absWorkingDir: root,
      },
    ];

/** Collects the licence texts of every npm package that ended up in a bundle. */
async function writeThirdPartyNotices(metafiles) {
  const packages = new Map();
  for (const meta of metafiles) {
    for (const input of Object.keys(meta.inputs)) {
      const m = /^(.*node_modules\/((?:@[^/]+\/)?[^/]+))\//.exec(input.replace(/\\/g, '/'));
      if (m) packages.set(m[2], path.join(root, m[1]));
    }
  }
  const sections = [];
  const files = new Map();
  for (const [name, dir] of [...packages].sort((a, b) => a[0].localeCompare(b[0]))) {
    let info = {};
    try {
      info = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    } catch {
      continue;
    }
    let text = '';
    for (const candidate of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'LICENCE', 'license', 'license.md', 'COPYING']) {
      try {
        text = await readFile(path.join(dir, candidate), 'utf8');
        break;
      } catch {
        /* try next */
      }
    }
    const licence = typeof info.license === 'string' ? info.license : (info.licenses?.[0]?.type ?? 'see text');
    const homepage = info.homepage || (typeof info.repository === 'string' ? info.repository : info.repository?.url) || '';
    const section = `${name} ${info.version ?? ''}\nLicence: ${licence}${homepage ? `\n${homepage}` : ''}\n\n${text.trim() || '(no licence file shipped in the package)'}\n`;
    sections.push(section);
    files.set(`${name.replace(/^@/, '').replace(/\//g, '-')}.lic`, section);
  }
  const header =
    `Third-party software notices for Mailfish ${pkg.version}\n` +
    `Mailfish itself is licensed under the GNU General Public License, version 3.\n` +
    `It is built on Electron (MIT, https://www.electronjs.org) and bundles the packages below.\n`;
  const out = [header, ...sections].join('\n' + '='.repeat(78) + '\n\n');
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'dist', 'THIRD-PARTY-NOTICES.txt'), out, 'utf8');
  if (licensesDir) await writeLicenceFiles(path.resolve(root, licensesDir), files);
  return packages.size;
}

/** One file per third-party component, as the repository's _licenses folder expects them. */
async function writeLicenceFiles(dir, files) {
  await mkdir(dir, { recursive: true });
  for (const name of await readdir(dir)) {
    if (/\.(lic|html)$/i.test(name)) await rm(path.join(dir, name), { force: true });
  }
  for (const [name, text] of files) await writeFile(path.join(dir, name), text, 'utf8');
  // The runtime itself: Electron, and Chromium with everything Chromium contains.
  const electron = path.join(root, 'node_modules', 'electron');
  try {
    const info = JSON.parse(await readFile(path.join(electron, 'package.json'), 'utf8'));
    const text = await readFile(path.join(electron, 'dist', 'LICENSE'), 'utf8');
    await writeFile(path.join(dir, 'electron.lic'), `electron ${info.version}\nLicence: MIT\nhttps://www.electronjs.org\n\n${text.trim()}\n`, 'utf8');
    await cp(path.join(electron, 'dist', 'LICENSES.chromium.html'), path.join(dir, 'chromium.html'));
  } catch (err) {
    console.warn(`could not copy the Electron licence files: ${err.message}`);
  }
}

async function copyStatic() {
  await mkdir(path.join(root, 'dist', 'renderer'), { recursive: true });
  await cp(path.join(root, 'src', 'renderer', 'index.html'), path.join(root, 'dist', 'renderer', 'index.html'));
  // Shown in Settings › About.
  await cp(path.join(root, 'LICENSE'), path.join(root, 'dist', 'LICENSE'));
  try {
    await access(path.join(root, 'build', 'icon.png'));
    await cp(path.join(root, 'build', 'icon.png'), path.join(root, 'dist', 'renderer', 'icon.png'));
    await cp(path.join(root, 'build', 'icon.png'), path.join(root, 'dist', 'main', 'icon.png'));
  } catch {
    /* icon not generated yet */
  }
}

if (watch) {
  for (const options of targets) {
    const ctx = await context(options);
    await ctx.watch();
  }
  await copyStatic();
  console.log('watching for changes…');
} else {
  if (!tests) {
    await rm(path.join(root, 'dist', 'main'), { recursive: true, force: true });
    await rm(path.join(root, 'dist', 'preload'), { recursive: true, force: true });
    await rm(path.join(root, 'dist', 'renderer'), { recursive: true, force: true });
  }
  const started = Date.now();
  const results = await Promise.all(targets.map((options) => build(options)));
  if (!tests) {
    await copyStatic();
    const count = await writeThirdPartyNotices(results.map((r) => r.metafile));
    console.log(`built Mailfish ${pkg.version} (${production ? 'production' : 'development'}) in ${Date.now() - started} ms, ${count} bundled packages`);
  } else {
    console.log(`built tests in ${Date.now() - started} ms`);
  }
}
