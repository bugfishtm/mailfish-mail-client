---
description: Step-by-step tutorials for Mailfish – first account, a spam filter of your own, newsletters out of the inbox, snippets and signatures, Nextcloud contacts, portable use and testing a mail server.
---

# Tutorials  

If you're looking for guidance on using this software, you're in the right place! Below, you'll find helpful resources, including videos and documentation, to assist both end-users and developers in understanding and working with the project.  

--- 

## Step by Step

Each tutorial takes a few minutes and builds on a working installation. The examples use a mailbox `anna@example.org`; use your own instead.

### 1. Your first account

**Goal:** create the vault and read your mail.

1. [Install](installation.md) Mailfish and start it.
2. Choose a master password and click **Create vault**. Take a long passphrase – it protects everything Mailfish stores from now on, and nobody can reset it.
3. Click **Add a mail account**.
4. Enter **Your name**, the **E-mail address** (`anna@example.org`) and the **Password** of the mailbox. With two-factor sign-in at your provider, create an app password there and use that one.
5. Click **Find the settings**. Mailfish looks for the servers and tests reading and sending.
6. When the box says **Everything works**, click **Add account**.

The inbox fills. New mail now arrives by itself, and ++ctrl+n++ starts a message.

More: [First start](guide/first-start.md), [Accounts](guide/accounts.md)

### 2. Read without being watched

**Goal:** understand what Mailfish holds back in a newsletter, and decide per sender.

1. Open a newsletter. Under the sender, the strip shows **sandboxed** and, for most newsletters, **trackers blocked**.
2. The pictures are missing: they would have to be fetched from the sender's server, which tells the sender that you opened the mail.
3. Press ++i++ (**Load pictures**) to load them for this one message.
4. For a sender you trust, choose **Always…** and pick the address or the whole domain.
5. Look at **Settings › Privacy › Senders with their own rule**: your decision is listed there and can be removed again.

Tracking pixels stay blocked even when pictures are loaded.

More: [Reading mail](guide/reading.md), [Sandbox and privacy](security/sandbox.md)

### 3. Build your own spam filter

**Goal:** catch a kind of junk the recommended rules let through, and see why a message was filtered.

1. Open **Filters** with ++ctrl+3++. The recommended rules are already there; each gives or takes **spam points**.
2. Click **New rule** and choose the template **Typical junk words in the subject**.
3. Replace the example words with the ones your junk uses, and set the points. Keep them below the limit for junk (5 points with **Balanced**), so that one word alone does not condemn a message.
4. Watch **Test while I edit** on the right: it lists the messages of a folder the rule would catch, before anything is moved.
5. Save the rule.
6. In the inbox, mark what still gets through with ++j++ (**Mark as junk**). The learning filter learns from every such decision.
7. If a good message lands in junk, right-click it and choose **Why was this message filtered?** – every rule and every point is listed. Then click **Not junk**.

To block one sender for good, use **Block …** in the menu of a message instead: it puts the address on the block list.

More: [Filters and spam protection](guide/filters.md)

### 4. Keep newsletters out of the inbox

**Goal:** let mailing lists and newsletters go into a folder of their own.

1. Right-click a newsletter and choose **Create a filter from this message…**. Sender, subject and mailing list are filled in.
2. Keep the condition on the mailing list (or the sender) and remove the others.
3. Under **Do this**, choose **Move to folder** and pick or create the folder, for example `Newsletters`.
4. Add **Do not notify**, so these messages stay quiet.
5. Save, then click **Run on a folder now…** and choose the inbox to tidy up what is already there.

For *all* lists at once, use the template **Newsletters and mailing lists into a folder** instead.

More: [Filters and spam protection](guide/filters.md), [Folders and tags](guide/folders.md)

### 5. Answer faster with snippets and a signature

**Goal:** insert a standard answer by typing a few characters.

1. Open **Settings › Signatures**, click **New signature** and choose the signature for your identity in the account.
2. Open **Settings › Text snippets** and click **New snippet**.
3. Name it `Thanks`, give it the shortcut `;thanks` and write the text. `{{first_name}}` stands for the first name of the recipient, `{{cursor}}` for the place where you continue writing.
4. Press ++ctrl+r++ on a message to reply.
5. Type `;thanks` and a space. The shortcut is replaced by the text, with the placeholders filled in.
6. Press ++ctrl+enter++ to send. For 8 seconds, **Undo** brings the message back.

++ctrl+semicolon++ opens the list of all snippets instead.

More: [Writing mail](guide/writing.md)

### 6. Bring your Nextcloud contacts along

**Goal:** use the address book of your Nextcloud in Mailfish, synchronised in both directions.

1. In Nextcloud, open **Settings › Security › Devices & sessions** and create an app password for Mailfish.
2. In Mailfish, open **Contacts** with ++ctrl+2++, click **+** above the address books and choose **Nextcloud or CardDAV…**.
3. Enter the **Server address** (`https://cloud.example.org`), your **User name** and the app password.
4. Click **Find address books**, tick the ones you want and save.
5. Write a new message and type a name: the contacts of your Nextcloud are offered as recipients.

A contact you change in Mailfish appears in Nextcloud, and the other way round.

More: [Contacts and Nextcloud](guide/contacts.md)

### 7. Carry Mailfish on a USB stick

**Goal:** have your mail accounts with you, encrypted, without leaving traces on the computer.

1. Unpack `mailfish-VERSION-portable.7z` onto the stick.
2. Start `Mailfish.exe` from the stick and create a vault with a strong master password.
3. Add your accounts.
4. On another computer, plug in the stick, start `Mailfish.exe` and unlock.

Vault, cached mail and settings stay in the folder `mailfish-data` on the stick. Lock (++ctrl+shift+l++) or close Mailfish before you remove it.

More: [Data location](security/data-location.md)

### 8. Check a mail server

**Goal:** find out what a mail server supports and how it is set up.

1. Open **Settings › General** and switch on **Advanced mode**.
2. Press ++ctrl+4++ for the developer tools and open **Server report**.
3. Choose the account and click **Run report**. Read the **Findings** first: encryption, certificate, push, mailbox space.
4. Scroll to the capabilities to see every IMAP extension the server announces and what Mailfish does with it.
5. Open **DNS check** to see the MX, SPF, DMARC and MTA-STS records of the mail domain.
6. Open **Console**, connect with **One of my accounts** and type `LIST "" "*"` to talk to the server yourself.

**Protocol log** shows every line Mailfish itself exchanges with the server – without passwords.

More: [Developer tools](guide/developer.md)

--- 

## Video Documentation

Explore video content related to this project, if this repository contains a `_videos` folder, be sure to check there for additional recordings.

| **Description**                                                       | **Link**                                                                                         |
|----------------------------------------------------------------------|-------------------------------------------------------------------------------------------------|
| There is no video for this project yet. The step-by-step tutorials above and the user guide cover every feature. | [First start](guide/first-start.md) |
| If this repository contains a _videos folder, you can check that as well. | |

## Repository Structure

This table provides an overview of key files and folders related to the repository. Click on the links to access each file for more detailed information. If certain folders are missing from the repository, they are irrelevant to this project.

|Document Type|Description|
|----|-----|
| .github | Folder with github setup files. |
| .github/CODE_OF_CONDUCT.md | The community guidelines. |
| _changelogs | Folder for changelogs. |
| _images | Folder for project images. |
| _licenses | Folder for 3rd party licenses. |
| _releases | Folder for releases. |
| _releases/_executable | Installer, portable version and checksums. |
| _releases/_source | Source code archive of each release. |
| _screenshots | Folder with project screenshots. |
| _source | Folder with the source code. |
| docs | Folder for the documentation. | 
| docs/mkdocs | Source of the documentation (MkDocs). |
| .gitattributes | Repository setting file. Only for development purposes. |
| .gitignore | Repository ignore file. Only for development purposes. |
| README.md | Readme of this project. |
| github_reset.bat | File to reset this repository. Only for development purposes. |
| github_update.bat | File to update this repository. Only for development purposes. |
| CONTRIBUTING.md | Information for contributors. | 
| CHANGELOG.md | Information about changelogs. | 
| SECURITY.md | How to handle security issues. |
| LICENSE.md | License of this project. |
