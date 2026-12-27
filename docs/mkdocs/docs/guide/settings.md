---
description: Reference of all Mailfish settings with their default values – appearance, reading and layout, writing, notifications, keyboard, privacy, security, storage and general options.
---

# Settings reference

**Settings** (++ctrl+comma++) is divided into pages. This reference lists every option with its default. Changes apply at once.

The pages are grouped the way the settings show them: **Mail** (Accounts, Signatures, Text snippets, Tags), **Look and behaviour** (Appearance, Reading & layout, Writing, Notifications, Keyboard), **Protection** (Privacy, Security, Storage) and **Program** (General, About Mailfish).

## Accounts, signatures, snippets and tags

These four pages hold what belongs to your mail, and all of it is stored in the encrypted vault:

| Page | Described in |
|------|--------------|
| **Accounts** | [Accounts](accounts.md) |
| **Signatures** | [Writing mail › Signatures](writing.md#signatures) |
| **Text snippets** | [Writing mail › Text snippets](writing.md#text-snippets) |
| **Tags** | [Folders and tags › Tags](folders.md#tags) |

<figure class="shot" markdown="span">
  ![The accounts page of the settings](../screenshots/settings-accounts.png)
  <figcaption>The accounts page.</figcaption>
</figure>

## Appearance

| Setting | Default | Meaning |
|---------|---------|---------|
| Theme | Abyss | Colours of the program. See [Customization](customization.md). |
| Accent colour | accent of the theme | Colour of buttons, links, selections and the unread marker. |
| Size | 100 % | Scales text and controls of the whole window: 80, 90, 100, 110, 125 or 150 %. |
| Density | Comfortable | **Compact** shows more messages and folders in the same space. |
| Font | empty | A font installed on this computer. Empty uses the built-in font (Inter). |
| Animations | on | Short transitions when dialogs open and things change. |
| Folder list | 250 | Width of the folder list in pixels (180 to 520). |
| Message list, reading pane on the right | 400 | Width of the message list (260 to 1200). |
| Message list, reading pane below | 300 | Height of the message list (140 to 1200). |

## Reading & layout

<figure class="shot" markdown="span">
  ![Reading and layout settings](../screenshots/settings-reading.png)
  <figcaption>How the mail view is arranged and how messages are shown.</figcaption>
</figure>

### Message list

| Setting | Default | Meaning |
|---------|---------|---------|
| Reading pane | Right | **Right**, **Below** or **Off**. Off opens a message in a tab of its own. |
| Group conversations | on | Messages that answer each other are shown as one entry. |
| Group by date | on | Headings such as "Today" and "Yesterday", while the list is sorted by date. |
| Sender pictures | on | A coloured circle with the initials of the sender, in the list and above the open message. |
| Preview text | 1 line | Lines of the message text under the subject: none, 1, 2 or 3. |
| Sort by | Date, newest first | Date, Sender, Subject or Size, in either direction. |
| Short dates | on | The time for today, "Yesterday", the weekday for this week, otherwise the date. Off: always the full date and time. |
| Technical columns | off | Spam points, size and UID of every message. Needs [advanced mode](developer.md). |

### Folder list

| Setting | Default | Meaning |
|---------|---------|---------|
| Section "All accounts" | on | "All inboxes", "Unread" and the others, for all accounts together. Off: the list starts with your accounts. |
| Entries of this section | five | Which of **All inboxes**, **Unread**, **Flagged**, **Drafts**, **Sent**, **Archive**, **Junk** and **Trash** are shown. |
| Section "Tags" | on | The list of your tags. |
| Section "Saved searches" | on | Appears as soon as you have saved a search. |
| Numbers next to an account | Unread / read | **Unread / read**, **Unread / all**, **Only unread** or **None** – for all folders of the account together, without junk and trash. |
| Numbers next to folders | Unread | **Unread**, **All messages** or **None**. Drafts always show how many there are. |

### Reading a message

| Setting | Default | Meaning |
|---------|---------|---------|
| Mark as read automatically | on | An opened message counts as read after the time below. |
| … after | 1 second | 0 marks a message the moment it is opened. |
| Text size | 14 | Size of the text in messages, 9 to 28. |
| Prefer plain text | off | Shows the plain-text version when a message has one. |
| Dark reading mode | off | With a dark theme, formatted messages are shown with inverted colours; pictures keep theirs. |
| Fixed-width font for plain text | off | Plain messages in a typewriter font. |
| Fold away quoted text | on | Quoted earlier messages are folded and open with a click. |
| After deleting or moving the open message | The next | Which message is shown then: **The next**, **The previous** or **None**. |

## Writing

### New messages

| Setting | Default | Meaning |
|---------|---------|---------|
| Format | Formatted | **Formatted** or **Plain text**. Formatted messages also carry a plain-text version. |
| Font of the editor | empty | A font installed on this computer; empty uses the font of the program. |
| Text size of the editor | 14 | 9 to 28. |
| Check spelling | on | Underlines unknown words, using the dictionaries of Windows. Nothing is downloaded. |

### Replies and forwarding

| Setting | Default | Meaning |
|---------|---------|---------|
| Quote the original message | on | Puts the message you answer into your reply. |
| Start writing | Above the quote | Where the cursor is placed in a reply: above or below the quoted text. |
| Forward messages | In the text | **In the text**, or **As attachment** – the original unchanged as a file, with all its header lines. |

### Sending

| Setting | Default | Meaning |
|---------|---------|---------|
| Time to undo sending | 8 seconds | A sent message waits this long in the outbox. 0 sends at once, the longest wait is 120 seconds. |
| Ask before sending without a subject | on | |
| Ask when an attachment seems to be missing | on | When the text mentions an attachment but no file is attached. |

### While writing

| Setting | Default | Meaning |
|---------|---------|---------|
| Save drafts automatically | every 30 seconds | How often an unfinished message is saved to the Drafts folder. 0 saves only when you choose **Save as draft**. |
| Insert snippets by typing their shortcut | on | A shortcut such as `;thanks` followed by a space, ++enter++ or ++tab++ is replaced by the snippet. |
| Remember the addresses I write to | on | Recipients that are not in your contacts are added to **Collected addresses**. |

## Notifications

| Setting | Default | Meaning |
|---------|---------|---------|
| Show a notification | on | A Windows notification for new, unread mail while the window is not in front. Never for junk. |
| What a notification shows | Nothing | **Nothing** about the message, the **Sender**, or **Sender and subject**. |
| Only for the inbox | on | Off: also for new mail in other folders. |
| Mark on the taskbar icon | on | A red dot while there are unread messages in your inboxes. |

A locked Mailfish is not connected and shows no notifications.

## Keyboard

Every shortcut can be changed. See [Keyboard shortcuts](shortcuts.md).

## Privacy

<figure class="shot" markdown="span">
  ![Privacy settings](../screenshots/settings-privacy.png)
  <figcaption>What a message may load, and what your own mail gives away.</figcaption>
</figure>

| Setting | Default | Meaning |
|---------|---------|---------|
| Load pictures from the web | When I allow it | **Never**, **When I allow it** or **Always**. See [Sandbox and privacy](../security/sandbox.md#pictures-from-the-web). |
| Block tracking pixels | on | Invisible one-pixel pictures and addresses of known tracking services are left out even when pictures are loaded. |
| Senders with their own rule | none | The decisions made with **Always load pictures from this sender**, for an address or a whole domain. |
| When a sender asks for a read receipt | Never answer | **Never answer** or **Ask me**. A receipt is only ever sent when you say yes. |
| Ask before a link is opened | When suspicious | **Always, and show the full address**, **When suspicious** (the visible text names a different address than the link), or **Never**. |
| Remove tracking parameters from links | on | Additions such as `utm_source`, `fbclid` or `gclid` are cut off before a link is opened. |
| Write the date of sent messages in UTC | off | Hides your time zone in the Date line. |
| Name Mailfish in sent messages | off | Adds a User-Agent line with program name and version. |
| Tell the mail server which program connects | off | Sends name and version of Mailfish with the IMAP ID command. |

The page ends with **What Mailfish connects to** – the complete list is in [Sandbox and privacy](../security/sandbox.md#what-mailfish-connects-to).

## Security

<figure class="shot" markdown="span">
  ![Security settings](../screenshots/settings-security.png)
  <figcaption>Master password, locking, secrets and connections.</figcaption>
</figure>

### Master password

| Setting | Default | Meaning |
|---------|---------|---------|
| Master password | – | **Change…** encrypts the vault again with a fresh key and salt. See [Vault and master password](../security/vault.md#change-the-master-password). |
| Protection against guessing | Standard | **Standard** (64 MiB), **Strong** (256 MiB) or **Maximum** (1 GiB) of memory for every attempt. Changing it asks for the master password. |

### Locking

| Setting | Default | Meaning |
|---------|---------|---------|
| Lock automatically when idle | 15 minutes | Never, 1, 5, 15, 30 or 60 minutes, or 4 hours without input in Mailfish. |
| Lock when Windows is locked or goes to sleep | on | |
| Lock when the window is minimised | off | While locked, Mailfish does not fetch mail and cannot notify you. |

### Secrets on screen and in the clipboard

| Setting | Default | Meaning |
|---------|---------|---------|
| Ask for the master password before showing a saved password | on | Applies to revealing the password of a mail account or an address book. |
| Clear copied secrets from the clipboard | 30 seconds | A copied password is removed again after this time. 0 leaves it there. |
| Hide the window from screen capture | off | Screenshots, recordings and screen sharing do not show the Mailfish window. |

### Connections and attachments

| Setting | Default | Meaning |
|---------|---------|---------|
| Oldest TLS version accepted | TLS 1.2 | **TLS 1.2** or **TLS 1.3 only**. |
| Trust the certificate authorities installed in Windows | on | Needed when your organisation runs its own certificate authority. Off: only the public authorities built into Mailfish count. |
| Mark attachments that can run code | on | Programs, scripts, shortcuts, disk images, web pages and Office files with macros get a warning sign. Such files can only be saved, never opened directly – whatever is set here. |
| Certificates you chose to trust | none | Certificates you accepted for a server although they did not validate. Remove one to be asked again. |

## Storage

<figure class="shot" markdown="span">
  ![Storage settings](../screenshots/settings-storage.png)
  <figcaption>Where the data is, what is stored and how much room it takes.</figcaption>
</figure>

| Entry | Meaning |
|-------|---------|
| Where Mailfish keeps its data | The data folder and why it is used. **Change location…** moves it – see [Data location](../security/data-location.md). |
| What is stored, and how | The three parts of the data folder: vault, encrypted store and settings. |
| Local copies of your mail | How much room the copies of each account take. **Clear local copies** deletes them on this computer only; they are fetched again when needed. |
| New cache key | Throws the cached mail away and encrypts what follows with a fresh random key. Contacts, the junk filter data and unsent messages are kept. |
| Save an encrypted backup | Writes a backup folder – see [Backup](../security/data-location.md#backup). |
| Portable use | How to keep everything next to the program – see [Portable mode](../security/data-location.md#portable-mode). |

## General

| Setting | Default | Meaning |
|---------|---------|---------|
| Advanced mode | off | Shows the [developer tools](developer.md) and allows unencrypted test connections. |
| After unlocking, show | All inboxes | **All inboxes**, or **Where I was** – the folder that was open last. |
| Ask before deleting permanently | on | Applies to **Delete permanently** and to deleting from the trash. |
| Ask before closing a message I am writing | on | Offers to save it as a draft or to discard it. Off: it is saved as a draft without asking. |
| After I move messages into a folder | Offer it in a note | What the [filter assistant](filters.md#the-filter-assistant) does: **Open the assistant**, **Offer it in a note** or **Do nothing**. |
| Show the Mailfish icon (notification area) | on | The small icon next to the clock. It shows a red dot while unread mail is waiting; its menu opens Mailfish, writes a message, checks for new mail, locks the vault and quits. |
| Keep running when the window is closed | off | Closing the window hides it; Mailfish goes on receiving mail. **Quit Mailfish** in the menu of the icon ends it. |
| Hide the window when it is minimised | off | The button on the taskbar disappears; a click on the icon brings the window back. |
| Empty the trash (when Mailfish is closed) | off | Empties the Trash folder of every connected account on the server. This cannot be undone. |
| Reset all settings | – | Puts every option back to its standard value. Accounts and everything else in the vault are not touched. |

!!! note "The vault while the window is hidden"
    Hidden in the notification area, Mailfish stays unlocked until the [automatic lock](#locking) closes the vault. **Lock when the window is minimised** also locks it when the window is hidden.

## About Mailfish

<figure class="shot" markdown="span">
  ![The About page](../screenshots/settings-about.png)
  <figcaption>Version, licence and the third-party notices.</figcaption>
</figure>

Shows the version of Mailfish and of the components it is built on, the licence, and the notices of all included software and fonts. Mailfish does not check for updates – see [Download](../download.md).
