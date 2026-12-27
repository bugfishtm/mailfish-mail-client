---
description: How Mailfish protects what it stores – the vault, the encrypted store for messages and contacts, Argon2id and AES-256-GCM, locking, changing the master password, backups and limits.
---

# Vault and master password

Mailfish writes nothing that belongs to your mail to disk unencrypted. Without the master password the files in the data folder are random bytes – also for somebody who copies the folder, steals the computer or restores it from a backup.

## What is stored where

| Part | Contains | Encrypted |
|------|----------|-----------|
| **Vault** `vault.mailfish` | Accounts with their passwords, identities, signatures, text snippets, filter rules and address lists, tags, saved searches, address-book connections with their passwords, the certificates you chose to trust – and the key of the encrypted store. | Yes, as a whole |
| **Encrypted store** `store\` | The copies of your messages with their attachments, the message lists of your folders that searching uses, your contacts and their pictures, what the junk filter learned, messages you are writing or that wait to be sent, and the state of the window. | Yes, every file on its own – including the file and folder names |
| **Settings** `settings.json` | Theme, layout, shortcuts and the options of the settings pages. | No |

`settings.json` is the only readable file. It contains no addresses, server names, subjects or passwords – it has to be readable so that Mailfish can show the lock screen in your colours before the vault is open.

## How it is protected

<figure class="diagram" markdown="span">
  ![From the master password to the keys of vault and store](../images/vault-keys.svg)
</figure>

1. From your master password and a random salt, **Argon2id** calculates a key. This step is slow and memory-hungry on purpose: it makes every guess of an attacker expensive.
2. That key unwraps the **data key**, a random 256-bit key that exists only in wrapped form on disk.
3. The data key decrypts the vault with **AES-256-GCM**.
4. Inside the vault lies the random **store key**. Two keys are derived from it with HKDF-SHA-256: one encrypts the content of every file of the store (AES-256-GCM), the other turns file and folder names into meaningless hashes (HMAC-SHA-256).

| Property | Value |
|----------|-------|
| Key derivation | Argon2id, 16 random bytes of salt |
| Protection levels | **Standard** 64 MiB and 3 passes · **Strong** 256 MiB and 4 passes · **Maximum** 1 GiB and 4 passes |
| Encryption | AES-256-GCM, a fresh random nonce for every encryption |
| Tampering | Every encrypted block is authenticated. The format, the version and the key derivation parameters are bound to the wrapped key, and every store file is bound to its logical name – a changed, downgraded or swapped file fails to open instead of being read wrongly. |
| Names on disk | `store\<hash>\<2 characters>\<hash>` – no folder name, sender or subject appears in a path |
| Master password | Never stored, in no form |

What the store reveals to somebody who looks at the folder: roughly how many items are cached and how large each one is. Nothing about what they are.

## Locking

A locked Mailfish has forgotten every key. Accounts, messages and contacts cannot be read until you unlock again, **all connections to mail and address-book servers are closed**, nothing is fetched and no notification is shown.

<figure class="shot" markdown="span">
  ![The lock screen](../screenshots/locked.png)
  <figcaption>Locked: the keys are gone from memory.</figcaption>
</figure>

| Mailfish locks | Setting (default) |
|----------------|-------------------|
| when you press ++ctrl+shift+l++ or click the lock | always |
| after a time without input | **Lock automatically when idle** (15 minutes) |
| when Windows is locked or goes to sleep | on |
| when the window is minimised | off |
| when it is closed | always |

Messages you were writing are not lost: they are kept in the encrypted store and come back after unlocking. The protocol log of the [advanced mode](../guide/developer.md), the temporary files of opened attachments and anything a message view had loaded are discarded.

## Showing and copying secrets

- A saved password is never shown unasked. Revealing the password of an account or an address book asks for the master password first (**Settings › Security › Ask for the master password before showing a saved password**).
- A password you copy is removed from the clipboard after 30 seconds. The time can be changed; 0 leaves it there.
- **Hide the window from screen capture** keeps the Mailfish window out of screenshots, recordings and screen sharing.

The interface of Mailfish never holds your passwords: logging in to a server happens in the protected part of the program, the window only asks for it. See [Security design](design.md).

## Change the master password

**Settings › Security › Master password › Change…**

<figure class="shot" markdown="span">
  ![Changing the master password](../screenshots/master-password.png)
  <figcaption>The same strength bar as on first start.</figcaption>
</figure>

1. Enter the current master password, then the new one twice. At least 8 characters are required.
2. Choose the **protection against guessing** for the new password.
3. Optionally tick **Also give the message cache a new key**.

Changing the password creates a new salt and a new data key and encrypts the vault again; the previous vault file is replaced, including its safety copy `vault.mailfish.bak`. An old copy of the vault from an earlier backup still opens with the *old* password – delete such copies if the old password became known.

Giving the cache a new key throws the cached mail away and encrypts everything that follows with a fresh key. The messages are fetched again from the server; contacts, the junk filter data, unsent messages and the window state are kept and encrypted again. Do this when you suspect that somebody copied the data folder *and* learned the old master password.

## Backups

**Settings › Storage › Save an encrypted backup** writes a folder `mailfish-backup-DATE` with the vault, the settings, your contacts, the junk filter data and unsent messages. Cached mail is left out – it is on the server. See [Data location](data-location.md#backup) for restoring.

A backup is exactly as protected as the original and opens with the master password that was valid when it was made.

While you work, Mailfish keeps the previous version of the vault file as `vault.mailfish.bak` next to it, renewed once per unlocked session. It is encrypted like the vault.

## If you forget the master password

There is no reset, no recovery key and nobody who can help: the vault cannot be opened.

What you lose is what exists only on this computer – the saved account passwords, signatures, snippets, filter rules, local address books and unsent messages. **Your mail is still on the mail server**, and synchronised contacts are still on the address-book server.

To start again, close Mailfish, move the data folder away (or delete it) and start Mailfish: it offers to create a new vault.

## Limits

- The master password protects the data **at rest**. While Mailfish is unlocked, the keys are in memory; malware that runs under your Windows account at that moment can read what you can read.
- Opening an attachment with another program writes a decrypted temporary file. It is deleted when the vault locks or the program closes – but the other program may keep copies of its own.
- Files you save or export – attachments, messages, vCards, the protocol log – are ordinary files outside the vault.
- A short or reused master password can be guessed, whatever the protection level. Length is what counts.
- `settings.json` is not encrypted. It holds no mail data, but it does show how you set Mailfish up.

More in [Security design](design.md#what-it-does-not-protect-against).
