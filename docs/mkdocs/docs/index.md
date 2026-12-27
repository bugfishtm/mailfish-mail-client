---
description: Mailfish is a modern, security-focused IMAP mail and contacts client for Windows that keeps accounts, messages and the whole cache in an encrypted vault.
---

# Mailfish

Mail and contacts client for Windows with an encrypted vault, a master password and a sandbox for every message.

!!! warning "The master password cannot be recovered: without it, the accounts, messages and contacts Mailfish keeps on this computer cannot be read. Only use mail accounts you own or are authorized to use."

-----------

## Introduction

A modern, security-focused mail client for Windows that works with any IMAP server. It does two things – mail and contacts – and nothing it stores can be read without your master password: not the passwords, not the messages, not even the names of the files on disk.

- Encrypted vault for accounts, passwords, signatures, text snippets and filter rules
- Cached messages, attachments, contacts and drafts are encrypted as well, file names included
- You choose where the data is stored, including a portable mode
- Messages are shown in a sandbox: no scripts, no network, pictures from the web only when you allow them – with a page that explains and demonstrates it
- Several IMAP accounts with push, offline reading, conversations, tags and a search language; messages move between accounts by drag and drop
- Imports accounts, address books, tags and filters from Thunderbird
- Filters and spam protection with an assistant, spam points, a learning filter and an explanation for every decision
- Contacts with groups, vCard files and two-way synchronisation with Nextcloud
- Developer tools: server report, protocol log, raw IMAP and SMTP console
- Ten themes, your own themes and freely assignable shortcuts
- No telemetry, no update checks, no account

<ul class="facts">
  <li>Windows 10 and 11 (64 bit)</li>
  <li>AES-256-GCM · Argon2id</li>
  <li>IMAP · SMTP · CardDAV</li>
  <li>Installer and portable version</li>
  <li>Free software · GPL v3</li>
</ul>

<div style="display: grid; grid-template-columns: repeat(1, 1fr); gap: 10px;">
  <img src="./screenshots/mail.png" alt="Mailfish with the folder list, the message list and an open message" style="width: 100%; height: auto;">
</div>

--------

## Where to start

<div class="grid cards" markdown>

-   :material-download: **Get it running**

    ---

    Download the installer or the portable version, create your vault and add an account.

    [Download](download.md) · [Installation](installation.md) · [First start](guide/first-start.md) · [Accounts](guide/accounts.md)

-   :material-email-open: **Read and write mail**

    ---

    Read safely, find anything again, and write with signatures and text snippets.

    [Reading](guide/reading.md) · [Searching](guide/search.md) · [Writing](guide/writing.md) · [Folders and tags](guide/folders.md)

-   :material-filter: **Keep junk out**

    ---

    Build rules, tune the spam protection and see why a message was treated the way it was.

    [Filters and spam protection](guide/filters.md)

-   :material-account-multiple: **Keep your contacts**

    ---

    Address books on this computer, vCard files and synchronisation with Nextcloud.

    [Contacts and Nextcloud](guide/contacts.md)

-   :material-shield-lock: **Understand the protection**

    ---

    What is encrypted, how a message is shown safely, and where the limits are.

    [Vault](security/vault.md) · [Data location](security/data-location.md) · [Sandbox and privacy](security/sandbox.md) · [Security design](security/design.md)

-   :material-palette: **Make it yours**

    ---

    Themes, layouts, fonts, shortcuts and every setting explained.

    [Customization](guide/customization.md) · [Settings](guide/settings.md) · [Shortcuts](guide/shortcuts.md)

-   :material-flask: **Look under the hood**

    ---

    What your mail server supports, what is said on the line, and how a message is built.

    [Developer tools](guide/developer.md)

</div>

New to Mailfish? The [tutorials](tutorials.md) walk through the common jobs step by step.

--------

## Spread the Word

Help us grow by sharing this project with others! You can:  

* Tweet about it – Share your thoughts on [Twitter/X](https://twitter.com) and link us!  
* Post on LinkedIn – Let your professional network know about this project on [LinkedIn](https://www.linkedin.com).  
* Share on Reddit – Talk about it in relevant subreddits like [r/programming](https://www.reddit.com/r/programming/) or [r/opensource](https://www.reddit.com/r/opensource/).  
* Tell Your Community – Spread the word in Discord servers, Slack groups, and forums.  
