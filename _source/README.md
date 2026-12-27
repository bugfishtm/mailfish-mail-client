# 🧩 Source

This folder contains the source code of Mailfish, a mail and contacts client for Windows built with Electron and TypeScript.

## Requirements

- Windows 10 or 11, 64 bit
- [Node.js](https://nodejs.org) 22.12 or newer, with npm
- Two test mailboxes on an IMAP server, only for the live tests and the documentation screenshots

## Run from source

```powershell
npm install
npm start
```

The development build keeps its data in `%APPDATA%\Mailfish Development`, apart from an installed copy. To use another folder:

```powershell
npx electron . --data-dir="$env:TEMP\mailfish-dev"
```

## Scripts

| Command | Does |
|---------|------|
| `npm start` | Builds and starts the application. |
| `npm run build` | Builds main process, bridge and interface into `dist`. |
| `npm run watch` | Rebuilds whenever a source file changes. |
| `npm run typecheck` | Checks the types with the TypeScript compiler. |
| `npm test` | Runs the engine tests that need no mail server. |
| `npm run test:live` | Runs the engine tests and, in addition, the tests against two real test mailboxes. |
| `npm run test:e2e` | Runs the tests of the user interface. |
| `npm run screenshots` | Takes the pictures for `_screenshots` and the documentation. |
| `npm run icon` | Draws the application icon and the logo files. |
| `npm run dist` | Builds the release and files it in `_releases` and `_licenses`. |

## Tests

`npm test` needs nothing but this folder. The live tests log in to two mailboxes that you provide:

```powershell
Copy-Item test\accounts.example.json test\.accounts.json
notepad test\.accounts.json
npm run test:live
```

Enter the mail server and two mailboxes that contain nothing you want to keep. `test/.accounts.json` is ignored by git – never commit it.

## Layout

| Folder | Contents |
|--------|----------|
| `src/main` | Main process: vault, encrypted store, IMAP and SMTP, message sandbox, filters, contacts, developer tools, settings, request handling. |
| `src/preload` | The bridge between the window and the main process. |
| `src/renderer` | The interface: React components, pages, themes. |
| `src/shared` | Types, defaults and the search language used by both sides. |
| `scripts` | Build, release and icon scripts. |
| `build` | Icon and installer resources. |
| `test` | Engine tests, live tests, interface tests, screenshot script and the demo mail. |

The developer section of the documentation in the `docs` folder explains the build, the architecture and the tests in detail.

`LICENSE` is the GNU General Public License, version 3, as plain text. The installer and the About page of the application show this file.

🐟 Bugfish
