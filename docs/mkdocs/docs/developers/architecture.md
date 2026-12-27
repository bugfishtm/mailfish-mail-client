---
description: The architecture of Mailfish for developers – processes, the request channel, the vault and the encrypted store, mail, the message sandbox, filters, contacts and the interface.
---

# Architecture

Mailfish is an Electron application written in TypeScript. It has three parts with clearly separated rights, plus one frame per shown message that has no rights at all.

<figure class="diagram" markdown="span">
  ![The window, the bridge, the main process and the message frame](../images/architecture.svg)
</figure>

| Part | Folder | Runs as | May |
|------|--------|---------|-----|
| **Main process** | `src/main` | Node.js | Read and write the vault and the store, open network connections, access files |
| **Bridge** | `src/preload` | Isolated script in the window | Pass requests and events, nothing else |
| **Interface** | `src/renderer` | Sandboxed web page | Draw and react to input |
| **Message frame** | – | Sandboxed frame with its own origin | Show one cleaned message |

## Technology

| Purpose | Library |
|---------|---------|
| Application shell | Electron |
| IMAP | imapflow, over sockets opened by Mailfish's own TLS guard |
| SMTP | A client written for Mailfish (`mail/smtp.ts`), so that every step obeys the TLS guard and shows in the protocol log |
| Reading and building messages | postal-mime (parsing), the mail composer of nodemailer (MIME building) |
| HTML clean-up | parse5 with an allow list of Mailfish's own |
| CardDAV and vCard | Written for Mailfish (`contacts/carddav.ts`, `contacts/vcard.ts`) |
| Password hashing | hash-wasm (Argon2id as WebAssembly) |
| Encryption | The `crypto` module of Node.js (AES-256-GCM, HKDF, HMAC) |
| Interface | React, zustand for state, lucide icons, the fonts Inter and JetBrains Mono |
| Build | esbuild, electron-builder (NSIS installer) |

Everything is bundled by esbuild; the packaged application contains no `node_modules` folder.

## The request channel

The interface cannot do anything by itself. Each action is a request to the main process:

```ts
// in the interface
const data = await rpc('vault.data');
await rpc('vault.changePassword', current, next, profile, rotateCache);
```

- `src/preload/preload.ts` exposes exactly four functions to the page: `rpc`, `send`, `on` and `pathForFile`.
- `src/main/rpc.ts` holds the table of all requests as plain functions. A request whose name is not in the table is refused, and every argument is checked for type and length before it is used. While the vault is locked, only the few requests listed in `ALLOWED_WHILE_LOCKED` are answered.
- `src/main/ipc.ts` connects that table to Electron and refuses every request that does not come from the top frame of the application's own page – in particular from a message frame.
- `src/shared/types.ts` describes requests, answers and events for both sides, so the compiler catches mismatches.
- Events travel the other way: new mail, the state of an account, progress, questions such as a certificate that does not validate.

Because the requests are plain functions, the tests call the same table without a window.

## Main process

| File | Responsibility |
|------|----------------|
| `main.ts` | Start-up, the window, the custom schemes `mailfish://` (interface) and `mailfish-view://` (messages), content security policy, request filter, locking triggers |
| `core.ts` | The engine without a window: vault, store, mail, contacts, filters and developer tools wired together. The desktop shell and the tests both drive it. |
| `rpc.ts`, `ipc.ts` | The request table and its connection to Electron |
| `paths.ts` | Decides where the data folder is; moving it |
| `settings.ts` | `settings.json`: loading, validating, saving |
| `vault/crypto.ts` | Argon2id, key wrapping, AES-256-GCM, the file format |
| `vault/vault.ts` | Accounts, identities, signatures, snippets, rules, lists, tags, pins and address-book connections on top of the encrypted file |
| `store/store.ts` | The encrypted store: every file sealed on its own, names turned into hashes |
| `mail/tls.ts` | The TLS guard: every connection to a mail or contacts server is opened and checked here |
| `mail/session.ts` | One IMAP account at work: connections, folders, keeping the local copy in step with the server |
| `mail/folder-index.ts` | The local copy of a folder, written to the store in segments |
| `mail/manager.ts` | All accounts together: message lists, opening, moving, deleting, searching, running the filters on new mail |
| `mail/mime.ts` | Reading and writing messages: headers, addresses, MIME parts, previews |
| `mail/sanitize.ts` | The HTML sanitiser |
| `mail/viewer.ts` | The sandbox messages are shown in, and the picture proxy |
| `mail/compose.ts` | Drafts, attachments, building the message, the outbox with "undo send" |
| `mail/smtp.ts` | Submitting outgoing mail |
| `mail/autoconfig.ts` | Finding the server settings for an address |
| `filters/engine.ts` | Evaluates the rules for a message and explains every decision |
| `filters/bayes.ts` | The learning filter |
| `filters/sieve.ts` | Export of the rules as a Sieve script |
| `contacts/service.ts` | Address books, groups, duplicates, suggestions for recipients |
| `contacts/carddav.ts`, `contacts/vcard.ts` | Synchronisation with Nextcloud and other CardDAV servers; reading and writing vCards |
| `dev/report.ts`, `dev/trace.ts`, `dev/console.ts` | Server report, protocol log and raw console of the advanced mode |

### The vault file

`vault.mailfish` is a small JSON envelope around one encrypted block:

```text
format, version, cipher
kdf:        algorithm, memory, passes, parallelism, salt
wrappedKey: the data key, wrapped with the key derived from the master password
payload:    everything else, encrypted with the data key
```

Both encrypted parts use AES-256-GCM with a random nonce. The format, the version and the key derivation parameters are authenticated together with the wrapped key, so changing them in the file makes unlocking fail instead of silently weakening the protection.

Saving goes through a queue, so two changes never write at the same time. The file is written to a temporary name and then renamed over the original; the previous version is kept as `vault.mailfish.bak` once per unlocked session.

### The encrypted store

The vault is small and written as a whole. Mail is neither, so it lives in the store:

```text
store/<area hash>/<2 hex characters>/<rest of the name hash>
```

- The vault holds a random **store key**. HKDF-SHA-256 derives a content key and a name key from it.
- Every file is compressed and sealed on its own with AES-256-GCM; its logical name is authenticated with it, so a file cannot be swapped for another one.
- File names are HMAC-SHA-256 values of the logical name. The folder shows how many items exist and how large they are, nothing else.
- Areas keep things apart: message cache, contacts, the learning filter, the outbox, the state of the window. A backup copies everything except the message cache.

### Secrets and the interface

The vault hands the interface *public* versions of its records: an account without its password, but with a flag that one is stored. Logging in happens entirely in the main process – the interface says "connect account X", and the main process fetches the password from the vault itself.

A secret crosses to the interface only on an explicit reveal request, which checks the master password first when that setting is on.

### From the server to the screen

1. `mail/session.ts` fetches a message and writes it to the store.
2. On opening, `mail/mime.ts` parses it and `mail/sanitize.ts` writes its HTML out again from an allow list.
3. `mail/viewer.ts` registers the result under a random token. `main.ts` serves it at `mailfish-view://<token>/` with a policy that forbids scripts and all network access.
4. The interface shows that address in an `<iframe sandbox>`. Pictures inside the message and – if allowed – remote pictures fetched by the picture proxy are served under the same token.

A message is never inserted into the interface's own page.

## Interface

| File | Responsibility |
|------|----------------|
| `App.tsx` | The frame: title bar, activity bar, the views, tabs, status bar and overlays |
| `store.ts` | Application state (zustand): vault status, accounts, folders, messages, tabs, settings |
| `actions.tsx` | Commands, keyboard shortcuts and the mail actions behind them |
| `api.ts` | Typed access to the main process |
| `theme.ts` | Turns a theme into CSS variables |
| `components/` | Mail view, reader, composer, contacts, filters, developer tools, settings, lock screen and so on |

Themes are plain data: seven colours from which all other shades are derived. That is why a user's own theme needs nothing more than those seven values.

`src/shared` holds what both sides need: the types, the defaults (settings, themes, shortcuts, rule templates), the search language (`query.ts`) and the validation of filter rules (`rules.ts`).

## Design decisions

- **A vault file and a store.** The vault is one file, encrypted as a whole: simple to back up and move, and it hides how many entries exist. Mail is too large for that, so it gets a store whose files are sealed one by one under a key that lives in the vault.
- **A data key between password and data.** Changing the password re-creates both, so old passwords do not open later versions.
- **Argon2id as WebAssembly.** No native module, so no compiler is needed to build.
- **Locking closes everything.** A locked Mailfish forgets its keys *and* disconnects. It cannot notify about new mail while locked; that is the price of not keeping passwords in memory.
- **Messages are a foreign website.** They are cleaned in the main process and shown under an origin of their own, never as part of the interface. Three independent layers – sanitiser, sandboxed frame, content policy – each stop code on their own.
- **No network access for the interface.** Even a script injection in the interface could not send data anywhere: the content policy forbids connections and the main process cancels every request that is not one of the application's own files or a prepared message.
- **One place for TLS.** IMAP, SMTP, CardDAV and the developer console all open their sockets through `mail/tls.ts`, so the rules cannot be forgotten in one of them.
- **Plain IMAP is enough.** Every extension is optional; sorting, conversations and search work locally, so the program behaves the same on every server.
- **An engine without a window.** `core.ts` and `rpc.ts` do not depend on Electron's window, which lets the tests exercise the real code.
- **No update mechanism.** An updater is a remote-code-execution channel that has to be trusted forever. Mailfish leaves updates to the user.
