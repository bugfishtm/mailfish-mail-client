---
description: The security design of Mailfish – what it protects against and how, connections and certificate pinning, the hardened application, and an honest list of what it cannot protect against.
---

# Security design

Mailfish is built around one question: *what can somebody do who gets at your computer, your files or your connection?* This page lists the answers – including the ones that are "nothing can be done about that here".

## In short

| Threat | Protection |
|--------|------------|
| Somebody copies the data folder, steals the computer or reads a backup | Everything that belongs to your mail is encrypted with keys that only your master password opens: accounts and passwords, every cached message and attachment, contacts, drafts – including file names. See [Vault and master password](vault.md). |
| Somebody tries passwords on a copy of the vault | Argon2id makes every single guess cost between 64 MiB and 1 GiB of memory and noticeable time. |
| Somebody changes or swaps the files | Every encrypted block is authenticated. A changed, downgraded or exchanged file does not open. |
| Somebody uses the computer while you are away | Automatic locking; a locked Mailfish has no keys and no connections. |
| A message contains hostile code | The message is cleaned and then drawn in a sandbox without scripts and without network. See [Sandbox and privacy](sandbox.md). |
| A sender wants to know whether you read the mail | Remote pictures are blocked until you allow them, tracking pixels are removed, read receipts are ignored. |
| A link pretends to lead somewhere else | Mailfish shows the real address and asks before opening it. |
| A sender pretends to be somebody else | The results of the sender checks (SPF, DKIM, DMARC) are shown, and forged display names are pointed out. |
| Somebody listens on the network, or redirects you to a false server | Mail is only exchanged over TLS with a verified certificate. No password is sent before that check passed. |
| An attachment is a program in disguise | Files that can run code are marked and are never opened directly. |
| The program reports about you | It does not: no telemetry, no update check, no account. [What Mailfish connects to](sandbox.md#what-mailfish-connects-to) is a short, complete list. |

## Connections and certificates

Every connection to a mail server or an address-book server goes through one place in the program, the **TLS guard**. Its rules:

- **Encryption is not optional.** An account uses TLS from the first byte (ports 993 and 465) or STARTTLS (ports 143 and 587). If a server that should offer STARTTLS does not, Mailfish stops – it never falls back to an unencrypted connection, because that is exactly what an attacker in between would provoke.
- **TLS 1.2 is the oldest version accepted**, TLS 1.3 only if you choose so under **Settings › Security**.
- **The certificate must be valid for the server name** and issued by an authority your computer trusts – or it must be exactly the certificate you accepted for that server.
- **The check comes first.** Nothing that could carry a password is written to a connection that has not passed it.
- **Address books** are synchronised over HTTPS only, with the same checks. A redirect to an unencrypted address is refused.

### When a certificate does not validate

Self-signed certificates, expired ones or certificates for another name are common on private mail servers. Mailfish then stops and shows the certificate with its SHA-256 fingerprint.

| Answer | Result |
|--------|--------|
| **Trust this certificate** | Exactly this certificate is remembered ("pinned") for this server and port. |
| **Connect once** | Accepted until the vault locks. |
| **Do not connect** | Nothing is sent. |

A pin is stricter than normal trust: only that one certificate is accepted, not any certificate with the same name. If the server later presents a different one, Mailfish asks again and says that it is **not the certificate you trusted earlier** – either the administrator renewed it, or somebody is intercepting the connection. Compare the fingerprint with the administrator before you accept.

The pins are stored in the vault and listed under **Settings › Security › Certificates you chose to trust**.

**Trust the certificate authorities installed in Windows** (on by default) is needed when an organisation runs its own authority. Switched off, only the public authorities built into Mailfish count, so nothing that was added to Windows – by an administrator, by security software or by malware – can vouch for a mail server.

### Logging in

Mailfish logs in with user name and password (`PLAIN`, or `LOGIN` for older servers), always inside the encrypted connection. The password comes from the vault and exists in readable form only for that moment.

Not supported: OAuth sign-in in a browser window, as some large providers offer it. For such accounts, create an **app password** at the provider and use that.

### Unencrypted connections

They exist for one purpose: a test server on your own machine. They are only offered in [advanced mode](../guide/developer.md), have to be chosen explicitly for an account or in the console, and are marked as a problem in the server report.

## Inside the application

<figure class="diagram" markdown="span">
  ![The parts of Mailfish and what each one may do](../images/architecture.svg)
</figure>

Mailfish consists of parts with different rights, so that a mistake in one of them does not open everything.

- **The main process** is the only part that can read the vault, decrypt the store and open network connections.
- **The window** you see is a sandboxed page without access to files or to the network. Its content policy forbids every connection, and the main process additionally cancels every request that is not one of the program's own files or a prepared message. Even a successful attack on the interface could not send data anywhere.
- **The bridge** between the two passes requests through one checked channel. A request is only accepted from the program's own page, its name must be on a fixed list, and every argument is checked for type and length. While the vault is locked, only a handful of requests are accepted at all – unlocking and what the lock screen needs.
- **Passwords stay in the main process.** The window gets accounts without their passwords. A password is only handed out when you ask to see it, after the master password was confirmed.
- **Each message view** is a separate, sandboxed frame with an origin of its own. It cannot reach the bridge.

Further measures of the released program:

- It refuses to start with debugging switches, cannot be run as a plain scripting runtime and loads its code only from the integrity-checked archive it was shipped with.
- Permission requests (camera, microphone, location, notifications of web pages) are always refused; downloads, navigation and new windows are blocked.
- The interface keeps nothing on disk: no cache, no cookies, no history.
- A proxy configured in Windows is not used; Mailfish connects directly.
- Only one instance runs at a time.

## What it does not protect against

- **Malware on your computer while Mailfish is unlocked.** A program running under your Windows account can read the memory of other programs, record the keyboard and take screenshots. No mail program can prevent that. Locking limits the time window; it does not close it.
- **A weak master password.** Argon2id slows guessing down, it does not make `summer2026` safe.
- **Your mail server.** Mail lies readable on the server of your provider, and the provider sees whom you write to. Mailfish protects the copy on your computer and the way to the server, not the server.
- **End-to-end encryption.** Mailfish has no OpenPGP and no S/MIME. A message is protected on its way to your server and on your disk, but not from the servers it passes.
- **Your IP address when pictures are loaded.** Cookies, referrer and the mail program are hidden; the address of your connection is not.
- **Opened attachments.** Opening a file with another program writes a decrypted temporary copy. Mailfish removes it when the vault locks, but cannot control what the other program does with it.
- **Exported data.** Saved attachments, exported messages and contacts, a saved protocol log or server report are ordinary files.
- **`settings.json`.** Appearance and options are stored readable. No mail data is in it.
- **A forgotten master password.** There is no way back in.
- **Phishing you agree to.** Mailfish warns about forged senders and misleading links; it does not stop you from following one.

Further limits of this version: Windows is the only tested platform; there is no POP3, no calendar and no sign-in with OAuth.

## Updates

Mailfish has no automatic update and never contacts a server to look for one. An updater is a channel through which code reaches your computer, and it would have to be trusted forever.

New versions are published in the [repository](https://github.com/bugfishtm/mailfish-mail-client). Compare the SHA-256 checksum of a download with the published one – see [Download](../download.md). The installer is not code-signed.

## Reporting a problem

Please do not report security problems in public issues. Write to [security@bugfish.eu](mailto:security@bugfish.eu) with a description, the steps to reproduce it and the possible impact. See [Support](../support.md).
