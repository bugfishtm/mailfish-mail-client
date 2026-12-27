---
description: Testing Mailfish – the engine tests without a mail server, the live tests against two real test mailboxes, the user interface tests and the screenshot run.
---

# Testing

Mailfish is tested on three levels: the engine alone, the engine against a real mail server, and the real window driven like a user would.

All commands are run from the folder `_source`.

## The test mailboxes

The live tests, the second half of the interface tests and the screenshot run log in to **two mailboxes on a real IMAP server** that you provide. They send mail from one to the other, create folders, move, flag, delete – everything a user does.

```powershell
Copy-Item test\accounts.example.json test\.accounts.json
notepad test\.accounts.json
```

```json
{
  "host": "mail.example.org",
  "accounts": [
    { "email": "first@example.org", "password": "…" },
    { "email": "second@example.org", "password": "…" }
  ]
}
```

| Field | Meaning |
|-------|---------|
| `host` | The mail server of both mailboxes. |
| `imapPort`, `smtpPort` | Optional, when the server does not use the standard ports. |
| `accounts` | Two mailboxes with `email` and `password`, and `username` if the login name is not the address. |

Use mailboxes that contain nothing you want to keep. The tests clean up after themselves – their messages carry `[mailfish-test …]` in the subject and their folders start with `mailfish-test-` – but a test that is interrupted can leave something behind.

!!! warning "Never commit this file"
    `test/.accounts.json` contains real passwords. It is listed in `.gitignore`; keep it that way, and never copy its content into an issue, a log or a screenshot.

## Engine tests

```powershell
npm test
```

`test/run.ts` exercises the main process directly, without a window and without a mail server. The engine is the same code the application runs (`core.ts` and the request table of `rpc.ts`); only the window is missing.

`test/unit-core.ts` covers the foundation:

- **Vault and master password:** creating, locking, unlocking, wrong passwords, changing the password, protection levels, detecting tampered and downgraded files
- **Encrypted store:** sealing and opening, hashed names, swapped or changed files, nothing readable on disk
- **Replacing the key of the store:** the cache is thrown away; contacts, learning filter, outbox and window state survive
- **Where the data lives:** order of precedence, portable mode, moving the data folder with verification
- **Preferences:** loading, validating and repairing `settings.json`
- **What the window may ask for:** unknown requests, wrong arguments, requests while locked, files only after a dialog, links only to the web and to mail – and that no password or key ever reaches the window
- **Defaults:** every shortcut has a name and no clash, the built-in themes are complete
- **Search expressions:** the search language of the search field and its translation for the server

`test/unit-mail.ts` and `test/unit-features.ts` are the places for the tests of the mail protocols and of everything built on them:

| File | Covers |
|------|--------|
| `unit-mail.ts` | Mail protocols, reading, the sandbox, sending |
| `unit-features-filters.ts` | Rules, spam protection, Sieve export |
| `unit-features-compose.ts` | Drafts, snippets, signatures, recipients |
| `unit-features-contacts.ts` | Contacts, vCard, CardDAV |
| `unit-features-dev.ts` | Developer tools |
| `unit-features-import.ts` | Reading and importing an invented Thunderbird profile |
| `unit-features-lists.ts` | Folder list, moving between accounts, filter assistant, protection page |

They run against the small servers of `test/unit-helpers.ts` – HTTP, TLS, SMTP, IMAP and CardDAV servers that only ever listen on `127.0.0.1`.

The tests write into `_source/.test-data` and remove it afterwards.

| Option | Meaning |
|--------|---------|
| `node dist/test/run.js --only=<text>` | Runs only the tests whose group or name contains the text. |
| `node scripts/build.mjs --tests --suite=unit-core` | Builds one test file alone into `dist/test-unit-core/run.js` – handy while working on one group. |

## Live tests

```powershell
npm run test:live
```

Runs the engine tests and then the tests of `test/live.ts` against the two mailboxes:

- both accounts connect; a wrong password is reported and not retried for ever
- a message travels from the first mailbox to the second, and reveals nothing about the computer it was written on
- replies, attachments (with risky files marked), flags and tags
- folders: creating, renaming, nesting – with the rules that follow – and moving a message to the other account with its flags, tag and date
- searching locally and on the server
- a filter sorts and tags new mail the moment it arrives; marking as junk moves the message, teaches the filter and can be undone
- hostile content is defused before it reaches the reader
- drafts on the server, undo send, collected addresses
- the server report, the raw console, and that the protocol log never shows a password
- locked, the data folder gives nothing away – and unlocking brings the mail back without the server
- replacing the key of the cached mail; deleting to the trash and for good

At the moment these are 23 tests.

## User interface tests

```powershell
npm run test:e2e
```

`test/e2e.mjs` starts the development build with Playwright and a temporary data folder, and goes through the application like a user.

The first part needs no mail server: creating the vault, checking that the window is sealed (no Node.js, exactly four bridge functions, no way to the internet, no new windows), contacts, snippets and signatures, themes, every settings page, locking and unlocking, that nothing readable is on disk, the protection page with its test message, hiding the window in the notification area, and importing an invented Thunderbird profile.

The second part runs when `test/.accounts.json` exists: the account wizard, reading (attachments, the sandboxed frame, blocked tracking pixels, held-back pictures), a hostile message, searching, writing with a snippet and undo send, dragging messages to folders and to the other account, the filter assistant, arranging folders and hiding sections of the list, deleting, and the server report.

The sandbox is checked from the outside: the hostile demo message points every address it tries to reach – script, form, frame, picture, redirect – at a listener of the test that plays "the internet". The run fails if that listener is ever called, or if the network log of the browser engine shows a request that left the program.

`--part=local` runs only the first part, `--part=server` only the second; both can run at the same time. The tests never look at your own Thunderbird profile: the program is started with an empty place instead of your user profile.

Each step saves a screenshot. `--shots=<folder>` chooses where (the default is `test/.e2e`); `--keep` keeps the temporary data folder for a look afterwards.

!!! note "Only the development build"
    The released program refuses debugging switches, so Playwright cannot drive it. Interface tests always run against the development build. The packaged program is checked by starting it and by installing it.

## Screenshots for the documentation

```powershell
npm run screenshots
```

`test/screenshots.mjs` produces the pictures used in the README and in this documentation, with invented data only:

1. It fills the two test mailboxes with the demo messages of `test/demo-mail.mjs` – a small made-up world with a newsletter, a phishing attempt, attachments, a conversation and a mailing list. Everything it puts on the server is marked and removed again afterwards.
2. It creates a temporary vault in which the accounts appear under `example.org` addresses.
3. Before a picture is taken, everything that would identify the real server – host names, addresses, IP numbers, certificate fingerprints – is replaced on screen. A picture in which one of them is still found is not saved.
4. The pictures go to `_screenshots` and are copied to `docs/mkdocs/docs/screenshots`.

`--only=<name>[,<name>…]` takes single pictures again; `--keep` keeps the temporary folder.

Run it after changing the interface, so the documentation keeps showing the real program.

## Before a release

1. `npm run typecheck`
2. `npm test`
3. `npm run test:live`
4. `npm run test:e2e`
5. `npm run dist`
6. Install the new `mailfish-VERSION-setup.exe`, start it, add an account, uninstall it.
7. Unpack the portable archive and start it from there.
