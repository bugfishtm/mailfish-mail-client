---
description: The first start of Mailfish – choosing the master password, creating the vault and finding your way around the window.
---

# First start

The first time Mailfish starts it has nothing stored yet. It asks for one thing: the master password.

<figure class="shot" markdown="span">
  ![The welcome screen with the master password fields](../screenshots/master-password.png)
  <figcaption>The welcome screen. The bar under the first field rates the password.</figcaption>
</figure>

## Choose the master password

The master password encrypts everything Mailfish keeps on this computer: accounts and their passwords, the copies of your messages, attachments, contacts, drafts and filter rules. Mailfish does not store it anywhere and nobody can recover it for you.

- Use a long passphrase that you do not use anywhere else. At least 8 characters are required; five or more random words are much better.
- The strength bar under the field rates what you typed.
- If you forget it, the vault cannot be opened again. Consider writing it down and keeping the note somewhere safe.

The master password is not the password of your mailbox. Forgetting it costs you what is stored on this computer – the mail itself stays on the mail server.

### Protection against guessing

Somebody who gets a copy of your vault file can try passwords on it. This setting decides how expensive each attempt is. Mailfish uses Argon2id, which needs a fixed amount of memory for every single guess.

| Choice | Memory per guess | Unlocking takes |
|--------|------------------|-----------------|
| **Standard** | 64 MiB | well under a second on most computers |
| **Strong** | 256 MiB | about a second |
| **Maximum** | 1 GiB | a few seconds, and needs that much free memory |

You can change this later together with the master password under **Settings › Security**.

### Where the data is kept

The line at the bottom of the card shows the folder for the vault, the encrypted store and the settings. **Change…** lets you pick another one before anything is written – another drive, an encrypted volume or a USB stick. [Data location](../security/data-location.md) has the details.

Click **Create vault**. The mail view opens and offers **Add a mail account** and **Import from Thunderbird** – see [Accounts](accounts.md).

## The window

<figure class="shot" markdown="span">
  ![The mail view with folder list, message list and reading pane](../screenshots/mail.png)
  <figcaption>The mail view, here with a demo mailbox.</figcaption>
</figure>

| Part | What it is for |
|------|----------------|
| **Bar on the left** | Switches between Mail, Contacts, Filters and spam protection, and **How Mailfish protects you** – a page that [explains the sandbox](../security/sandbox.md#see-it-for-yourself). In [advanced mode](developer.md) the Developer tools appear here as well. At the bottom: Settings and the lock. |
| **Folder list** | **All accounts** with entries such as **All inboxes**, then each account with its folders, your tags and saved searches. ++ctrl+shift+b++ shows and hides it. |
| **Message list** | The messages of the chosen folder, with the search field above. |
| **Reading pane** | The open message, to the right of the list or below it. ++f8++ changes the position. |
| **Tabs** | The mail view is the first tab. Messages you write and messages you open in a tab of their own appear next to it. **+** starts a new message. |
| **Status bar** | State of the vault and when it locks by itself, and whether the accounts are connected, synchronising or need attention. |

++ctrl+shift+p++ opens the command palette: type a part of a command, a folder, a tag, a name from your contacts or words to search for.

<figure class="shot" markdown="span">
  ![The command palette](../screenshots/palette.png)
  <figcaption>The command palette finds commands, folders, people and settings pages.</figcaption>
</figure>

## Unlocking

From now on Mailfish starts locked and asks for the master password.

<figure class="shot" markdown="span">
  ![The lock screen](../screenshots/locked.png)
  <figcaption>Every start begins here.</figcaption>
</figure>

It also locks by itself after 15 minutes without input and when Windows is locked or goes to sleep. You can lock at any time with ++ctrl+shift+l++.

A locked Mailfish is not connected to your mail servers: it fetches nothing and shows no notifications. Messages you were writing are kept, encrypted, and come back after unlocking – see [Vault and master password](../security/vault.md).
