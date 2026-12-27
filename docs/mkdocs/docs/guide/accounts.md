---
description: Mail accounts in Mailfish – adding an account, importing a Thunderbird profile, server settings, identities, special folders, synchronisation, certificates and what your IMAP server supports.
---

# Accounts

An account is one mailbox: the server Mailfish reads from (IMAP), the server it sends through (SMTP) and the names you write under. Accounts and their passwords live in the encrypted vault. You can add as many as you like.

## Add an account

Click **Add a mail account** in the empty mail view, or **Settings › Accounts › Add account**.

<figure class="shot" markdown="span">
  ![Adding a mail account](../screenshots/account-wizard.png)
  <figcaption>Name, address and password are enough for most providers.</figcaption>
</figure>

1. Enter **Your name** (what recipients see), the **E-mail address** and the **Password**.
2. Click **Find the settings**. Mailfish looks for the servers of your provider, then logs in to the incoming and the outgoing server to check that reading and sending really work.
3. When the box says **Everything works**, click **Add account**. **Review all settings** opens the full editor first.

Nothing is saved before both tests have passed. If the servers cannot be found, choose **Enter the settings by hand**.

!!! note "Two-factor authentication"
    Mailfish logs in with a user name and a password. If your provider uses two-factor sign-in, create an **app password** in the provider's security settings and use that one. Sign-in through a browser window (OAuth2) is not supported in this version.

### How the servers are found

Mailfish asks, in this order: the DNS of your mail domain (SRV records), the configuration file the domain itself publishes, the mail exchanger of the domain, and common host names such as `imap.example.org`. All of that only talks to the name service and to your own provider.

**Also ask the public provider database of Thunderbird** is off by default. When you tick it, the *domain* of your address – never the address itself – is sent to that database, which knows the settings of many providers.

## Import from Thunderbird

If you used Thunderbird until now, Mailfish can read its profile: **Import from Thunderbird** in the empty mail view, or **Settings › Accounts › Import from Thunderbird…**.

<figure class="shot" markdown="span">
  ![Importing a Thunderbird profile](../screenshots/thunderbird-import.png)
  <figcaption>You see what the profile contains before anything is imported.</figcaption>
</figure>

1. Choose the profile. Mailfish finds the profiles of this computer; **Choose a folder…** opens another one, for example from a backup.
2. Tick what you want and click **Import**.
3. Enter the password of each account when Mailfish asks for it.

| Part | What is imported |
|------|------------------|
| **Accounts** | IMAP accounts with their servers, all addresses, signatures and the folders for sent mail, drafts, junk, trash and archive. The messages come from the mail server. |
| **Address books** | The contacts, with their addresses, phone numbers, birthdays and notes. Mailing lists become [categories](contacts.md). Address books on a server (CardDAV) are set up again; enter their password under **Contacts**. |
| **Tags** | Names and colours. |
| **Message filters** | Translated into [rules](filters.md). What Mailfish has no counterpart for is named, and an incomplete rule arrives switched off. |

!!! note "Your passwords stay in Thunderbird"
    Mailfish does not read saved passwords. It only reads the profile and never changes anything in it, so you can go on using Thunderbird next to Mailfish. A second import adds nothing twice.

**Not imported:** POP3 accounts, news groups and feeds, address books in the old `.mab` format or from LDAP, and messages in **Local Folders**. To bring local messages along, copy them in Thunderbird into a folder of an IMAP account. An account that signs in through a browser window needs an app password.

## All settings of an account

**Settings › Accounts › Edit…**, or right-click the account in the folder list and choose **Account settings…**.

<figure class="shot" markdown="span">
  ![The account editor](../screenshots/account-editor.png)
  <figcaption>The account editor. The sections are tabs at the top.</figcaption>
</figure>

### General

| Field | Meaning |
|-------|---------|
| **Name of the account** | Shown in the folder list, for example "Work". |
| **E-mail address** | The address of the mailbox. |
| **Colour** | The coloured mark of the account in lists. |
| **Account is active** | Switched off, the account and its local copies stay, but nothing is fetched. |

### Servers

| Field | Meaning |
|-------|---------|
| **Server**, **Port** | For incoming mail usually port 993, for outgoing mail 465 or 587. |
| **Encryption** | **TLS** is encrypted from the first byte (recommended). **STARTTLS** starts unencrypted and is upgraded before the login; Mailfish refuses to continue if the upgrade fails. |
| **User name**, **Password** | Often the e-mail address. Leave the password empty to keep the saved one. |
| **Log in with the same user name and password as for incoming mail** | For the outgoing server. Untick it if your provider uses different logins. |
| **Test both connections** | Logs in to both servers with what you entered and shows the result, including the TLS version. |

The choice **None** (no encryption) only exists in [advanced mode](developer.md) and is meant for a test server on your own machine.

### Identities

An identity is a sender you can write as: your name, an address of this mailbox and a signature. You choose it in the **From** line of a message.

| Field | Meaning |
|-------|---------|
| **Name**, **E-mail address** | What recipients see as the sender. |
| **Signature** | One of the signatures from **Settings › Signatures**, or none. |
| **Organisation** | Optional, sent as a header line. |
| **Replies go to** | Only if answers should arrive at another address. |
| **Always send a blind copy to** | Addresses that receive a Bcc of everything this identity sends. |

**Add identity** creates another one, for example for an alias address of the same mailbox.

### Folders

Mailfish recognises the folders for **Sent**, **Drafts**, **Archive**, **Junk** and **Trash** from what the server announces (SPECIAL-USE) or from their names. Choose them by hand only when the detection is wrong.

| Setting | Meaning |
|---------|---------|
| **Keep a copy of sent messages in the Sent folder** | On by default. Switch it off if your provider files sent mail by itself. |
| **Deleting a message** | **Moves it to the trash**, or **Removes it at once**. |

### Synchronisation

| Setting | Default | Meaning |
|---------|---------|---------|
| **Push** | on | The server announces new mail in the inbox at once (IMAP IDLE). |
| **Check the other folders every** | 10 minutes | 0 checks only when you ask for it. |
| **Keep for reading without a connection** | The last 30 days | How much is downloaded in advance: nothing, 7 days, 30 days, 3 months, a year or everything. What is kept is stored encrypted and can be read without a connection. |
| **Do not download in advance above** | 2048 KB | Larger messages are fetched when you open them. |
| **Show only the folders that are subscribed on the server** | off | Hides folders you did not subscribe to. |

## Certificates

Mailfish only logs in over an encrypted connection whose certificate was verified. If the certificate of a server does not validate – self-signed, expired, wrong name – Mailfish stops *before* anything is sent and asks.

| Answer | Result |
|--------|--------|
| **Trust this certificate** | Exactly this certificate is remembered for this server and port. |
| **Connect once** | Accepted until the vault is locked. |
| **Do not connect** | The connection is not made. |

You have to confirm that you checked the SHA-256 fingerprint before the first two can be chosen. If a server later presents a *different* certificate than the one you trusted, Mailfish warns in red: either the administrator renewed it, or somebody is intercepting the connection. Trusted certificates are listed under **Settings › Security › Certificates you chose to trust**. More in [Security design](../security/design.md#connections-and-certificates).

## What your server supports

IMAP servers differ in what they can do. Mailfish asks each server and adapts; **Settings › Accounts** shows the result as chips under every account.

<figure class="shot" markdown="span">
  ![Accounts with the capabilities of their servers](../screenshots/settings-accounts.png)
  <figcaption>A crossed-out chip is not an error – hover over it to see what Mailfish does instead.</figcaption>
</figure>

| Chip | With it | Without it |
|------|---------|------------|
| **Push** (IDLE) | New mail shows up the moment the server receives it. | Mailfish looks for new mail at the interval set for the account. |
| **Quick sync** (CONDSTORE) | Only what changed since the last look is compared. | The flags of all messages are compared on every check. |
| **Move** (MOVE) | Messages are moved in one step. | Moving is done as copy, then delete. |
| **Special folders** (SPECIAL-USE) | The server says which folders are Sent, Drafts, Trash and Junk. | These folders are recognised by name; you can set them in the account. |
| **UIDPLUS** | Saved drafts and sent copies are found again without searching. | Saved drafts are looked up by their message id. |
| **Quota** (QUOTA) | The server reports how much space is used. | The server does not say how much space is used. |

The complete list of everything a server announces, with an explanation for each entry, is in the [server report](developer.md#server-report) of the developer tools.

## Working with accounts

Right-click an account in the folder list:

| Menu entry | Does |
|------------|------|
| **Check for new mail** | Synchronises all folders of the account now. |
| **New message from this account** | Opens the composer with this account as the sender. |
| **New folder…** | Creates a folder on the server. |
| **Disconnect** / **Connect** | Closes or opens the connections of the account. |
| **Account settings…** | Opens the account editor. |

Under **Settings › Accounts**, **Remove account…** deletes the account from Mailfish together with its local copies. Nothing on the mail server is touched. The order of the accounts there is the order in the folder list; you can also [drag them](folders.md#arrange-folders-and-accounts) in the list itself.

When a server refuses the saved password, Mailfish asks for it in a dialog; tick **Save it in the encrypted vault** to keep the new one.

## What Mailfish does not do

- **POP3** is not supported. Mailfish is built around IMAP, where the mail stays on the server.
- **OAuth2** sign-in is not supported; use an app password.
- **Exchange** and other proprietary protocols are not supported, only their IMAP and SMTP access where the provider offers it.
