---
description: Building Mailfish from source – requirements, development start, release build with installer and portable archive, and building this documentation.
---

# Build from source

The source code is in the folder `_source` of the repository. All commands on this page are run from there.

## Requirements

| Tool | Needed for |
|------|------------|
| Windows 10 or 11, 64 bit | Everything |
| [Node.js](https://nodejs.org) 22.12 or newer, with npm | Building and running |
| Two test mailboxes on an IMAP server | Only for the live tests, the second part of the interface tests and the documentation screenshots |
| [Python](https://www.python.org) 3.10 or newer | Only for building this documentation |

No compiler is needed: Mailfish has no native modules of its own.

## Get started

```powershell
cd _source
npm install
npm start
```

`npm start` builds the application into `dist` and starts it. The development build is a program of its own for Windows: it keeps its data in `%APPDATA%\Mailfish Development`, apart from an installed copy, and both can run at the same time. Any other folder works as well:

```powershell
npx electron . --data-dir="$env:TEMP\mailfish-dev"
```

In the development build, ++f12++ opens the developer tools of the window.

## Scripts

| Command | Does |
|---------|------|
| `npm start` | Builds and starts the application. |
| `npm run build` | Builds main process, bridge and interface into `dist`. |
| `npm run watch` | Rebuilds whenever a source file changes. Restart the application to see the changes. |
| `npm run typecheck` | Checks the types with the TypeScript compiler. The build itself does not. |
| `npm test` | Runs the engine tests that need no mail server. See [Testing](testing.md). |
| `npm run test:live` | Runs the engine tests and, in addition, the tests against two real test mailboxes. |
| `npm run test:e2e` | Runs the tests of the user interface. |
| `npm run screenshots` | Takes the pictures of this documentation. |
| `npm run icon` | Draws the application icon and the logo files from `build/icon.svg`. |
| `npm run dist` | Builds the release: installer, portable archive, checksums and source archive. |

## Release build

```powershell
npm run dist
```

This runs the production build, packages the application with electron-builder and files the results in the repository:

| Result | Where |
|--------|-------|
| Installer | `_releases/_executable/mailfish-VERSION-setup.exe` |
| Portable archive | `_releases/_executable/mailfish-VERSION-portable.7z` |
| Checksums | `_releases/_executable/mailfish-VERSION-sha256.txt` |
| Source archive | `_releases/_source/VERSION.zip` |
| Licences of the included software | `_licenses/*.lic` |

The unpacked program is left in `_source/release/win-unpacked` for a quick try. `npm run dist -- --skip-installer` stops after that folder, which is much faster. `npm run dist -- --source-only` only writes the source archive again and leaves the program files alone, for a change that does not reach the program.

The source archive is the folder `_source` without `node_modules`, without the build output and without anything whose name starts with a dot. That keeps `test/.accounts.json` out of it; as a second check the build stops when a file it is about to pack names one of the configured test mailboxes or their server.

The version number comes from `version` in `package.json`.

!!! note "File size"
    GitHub refuses files larger than 100 MiB. The build therefore compresses as strongly as it can and leaves out a graphics library the application never loads (`scripts/after-pack.cjs`). The build prints the sizes at the end and marks any file above the limit.

### What the release build adds

- Minified code without source maps.
- The Electron fuses that lock the program down: no start as a plain Node.js runtime, no `NODE_OPTIONS`, no debugging switches, code only from the integrity-checked archive.
- `THIRD-PARTY-NOTICES.txt` with the licence texts of everything that is bundled, shown under **Settings › About Mailfish**.
- The marker file `portable.txt` in the portable archive, which makes that copy keep its data next to the program.

The installer is not code-signed. To sign it, configure a certificate for electron-builder (`CSC_LINK`, `CSC_KEY_PASSWORD`) before running the build.

## Project layout

```text
_source/
  src/
    main/        main process: vault, encrypted store, mail, filters, contacts,
                 developer tools, settings, request handling
    preload/     the bridge between window and main process
    renderer/    the interface: React components, pages, themes
    shared/      types, defaults and the search language used by both sides
  scripts/       build, release and icon scripts
  build/         icon and installer resources
  test/          engine tests, live tests, interface tests, screenshot script, demo mail
  package.json   dependencies, scripts and the packaging configuration
```

[Architecture](architecture.md) explains how the parts work together.

## Build this documentation

The documentation is written in Markdown in `docs/mkdocs/docs` and built with [MkDocs](https://www.mkdocs.org) and the Material theme.

```powershell
pip install mkdocs mkdocs-material mkdocstrings mkdocs-video mkdocs-glightbox
cd docs\mkdocs
.\mkdocs_serve.bat
```

`mkdocs_serve.bat` shows the pages at `http://127.0.0.1:8000` and reloads them while you write. `mkdocs_build.bat` builds the site into `docs/mkdocs/site`; copy its contents into `docs` to publish it with GitHub Pages.

The screenshots are produced by `npm run screenshots`, which fills the two test mailboxes with invented demo mail, takes every picture again and removes the demo mail afterwards. They are written to `_screenshots` and copied to `docs/mkdocs/docs/screenshots`. See [Testing](testing.md#screenshots-for-the-documentation).
