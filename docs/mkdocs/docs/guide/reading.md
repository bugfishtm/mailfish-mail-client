---
description: Reading mail in Mailfish – the message list, conversations, the sandboxed reader, remote pictures, warnings, attachments, links and the message menu.
---

# Reading mail

## The message list

Choose a folder on the left; its messages appear in the list. Unread messages are bold, and small marks show whether a message was answered, forwarded, flagged or has attachments.

<figure class="shot" markdown="span">
  ![The mail view](../screenshots/mail.png)
</figure>

| Action | How |
|--------|-----|
| Open a message | Click it, or move with ++up++ and ++down++. ++f++ and ++b++ go to the next and the previous message. |
| Open it in a tab of its own | Double-click, press ++enter++, or **Open in a new tab** in the menu. |
| Select several | ++ctrl++ + click, ++shift++ + click, or ++ctrl+a++ for all. A bar with the common actions appears above the list. |
| Check for new mail | ++f5++ for the current folder, ++shift+f5++ for all accounts. With push, new mail in the inbox arrives by itself. |
| Sorting and layout | The button with the two arrows above the list: sort by date, sender, subject or size, group conversations, group by date, preview lines, position of the reading pane. |

The section **All accounts** at the top of the folder list – **All inboxes**, **Unread**, **Flagged**, **Drafts** and **Sent** – show the messages of all accounts together.

## Conversations

With **Group conversations** switched on, messages that answer each other appear as one entry in the list. The number next to the subject says how many messages belong to it. Opening the entry shows one message of the conversation; the strip **Conversation with N messages** above it lists all of them with sender, first words and date – click one to read it.

<figure class="shot" markdown="span">
  ![A conversation of several messages](../screenshots/conversation.png)
  <figcaption>A conversation. The strip above the message lists everything that belongs to it.</figcaption>
</figure>

Quoted text of earlier messages inside a reply is folded away as well (**Settings › Reading & layout › Fold away quoted text**). Switch conversations off in the layout menu of the list or under **Settings › Reading & layout** if you prefer one row per message.

## The reader

The toolbar above an open message has **Reply**, **Reply to all**, **Forward**, **Archive**, **Move to folder…**, junk, **Delete**, read and flag, and a switch for how the message is shown:

| View | Shows |
|------|-------|
| **Formatted** | The message with its layout – cleaned and drawn in the sandbox. |
| **Plain text** | Only the text, without the layout of the sender. |
| **Source** | The message exactly as it was received (++ctrl+u++). |

Under the sender, a strip shows what Mailfish knows about the message:

| Mark | Meaning |
|------|---------|
| **sandboxed** | The message is drawn in its own process, scripts switched off, without access to the network, to files or to Mailfish. Always the case. |
| **SPF**, **DKIM**, **DMARC** | What your mail server found when it checked whether the sender is genuine. Green passed, red failed. |
| **N trackers blocked** | Tracking pixels that were removed. |
| **active content removed** | Scripts, forms or embedded objects were in the message and were taken out. |
| **pictures loaded** | Remote pictures were fetched for this message. |
| **spam points** | What your filter rules gave this message. |

[Sandbox and privacy](../security/sandbox.md) explains what happens behind these marks.

## Pictures from the web

Many newsletters contain pictures that are fetched from the sender's server when the message is shown. Each fetch tells the sender that, and when, you opened the message. Mailfish therefore does not load them until you say so.

<figure class="shot" markdown="span">
  ![A newsletter with blocked pictures](../screenshots/reader-privacy.png)
  <figcaption>Remote pictures are not loaded; two tracking pixels were removed.</figcaption>
</figure>

- **Load pictures** (++i++) loads them for this message.
- **Always…** remembers the choice for the sender's address or for the whole domain.
- Pictures that are *part of the message itself* are always shown – they need no connection.
- Messages in the junk folder never load pictures.

The standing rule is under **Settings › Privacy › Load pictures from the web**: **Never**, **When I allow it** (the default) or **Always**. The senders you allowed are listed there and can be removed again.

Even when pictures are loaded, Mailfish fetches them itself, without cookies and without a referrer – but the server still sees your IP address. Details in [Sandbox and privacy](../security/sandbox.md#pictures-from-the-web).

## Warnings

<figure class="shot" markdown="span">
  ![A phishing message with warnings](../screenshots/junk-warning.png)
  <figcaption>A phishing attempt from the demo mailbox: junk, with the reasons.</figcaption>
</figure>

| Notice | Meaning |
|--------|---------|
| **The sender may not be who the name says** | The display name contains an e-mail address that differs from the real one – a common trick. |
| **This message is treated as junk** | With the reasons, for example a failed DMARC check. **Not junk** takes it back and teaches the learning filter. |
| **One link shows a different address than the one it leads to** | The usual sign of phishing. Mailfish asks before opening such a link. |
| **The sender asks for a confirmation that you read this message** | **Send receipt** or **Ignore**. By default such requests are ignored without asking (**Settings › Privacy › Read receipts**). |
| **This is a mailing list** | **Unsubscribe** uses the address the sender published for that purpose. |

## Links

A link in a message never opens inside Mailfish. It is handed to your web browser – after these checks:

- If the visible text of a link looks like a different address than the one it really leads to, Mailfish shows both and asks. You can make it ask for every link, or never, under **Settings › Privacy › Ask before a link is opened**.
- Tracking parameters such as `utm_source`, `fbclid` or `gclid` are cut off before the link is opened.
- Only web and mail links are opened. A `mailto:` link starts a new message in Mailfish.

Right-click a link for **Copy link address**.

## Attachments

<figure class="shot" markdown="span">
  ![A message with attachments](../screenshots/reader-attachments.png)
</figure>

Attachments are listed above the message text. Click one for the menu:

| Menu entry | Does |
|------------|------|
| **Preview** | Shows pictures, text files and attached messages inside Mailfish, in the same sandbox as the message. Nothing is written to disk. |
| **Save as…** | Saves the file where you choose. **Save all…** saves every attachment into one folder. |
| **Open with another program…** | Hands the file to the program Windows uses for it. |

!!! warning "Opening leaves the vault"
    To open an attachment in another program, Mailfish has to write a decrypted copy into the temporary folder of Windows. It says so and asks first, and it deletes these copies when the vault is locked or the program closes. A file you save yourself is an ordinary file from then on.

Files that can run code – programs, scripts, shortcuts, disk images, web pages and Office files with macros – are marked **can run code**. Mailfish never opens such a file directly; it can only be saved. Watch out for names such as `invoice.pdf.exe`: the real type is the last ending.

## The message menu

Right-click a message, or use **More** in the toolbar of the reader.

<figure class="shot" markdown="span">
  ![Context menu of a message](../screenshots/message-menu.png)
</figure>

| Menu entry | Does |
|------------|------|
| **Reply**, **Reply to all**, **Forward** | Start an answer. **Forward as attachment** attaches the original unchanged; **Use as a new message** copies it into a new one. |
| **Mark as read / unread**, **Flag** | Also ++m++ and ++s++. |
| **Tag: …** | Sets or removes one of your [tags](folders.md#tags). |
| **Archive**, **Move to folder…**, **Copy to folder…** | Also ++a++ and ++ctrl+shift+m++. The folder may belong to [another account](folders.md#move-messages-to-another-account). |
| **Move and make a rule…** | Moves the message and opens the [filter assistant](filters.md#the-filter-assistant). |
| **Mark as junk** / **Not junk** | Moves the message and teaches the learning filter (++j++). |
| **Delete** | ++delete++ moves to the trash, ++shift+delete++ deletes permanently. |
| **Open in a new tab**, **Print…**, **Save as file (.eml)…** | |
| **Add … to the contacts…** | Opens the contact editor with name and address filled in. |
| **Create a filter from this message…** | Opens the rule editor with sender, subject or mailing list of the message. |
| **Block …** | Puts the sender on the block list. |
| **Why was this message filtered?** | Shows every rule that looked at the message and what it found – see [Filters](filters.md#why-was-this-message-filtered). |
| **Show the source** | The raw message. |
| **Analyse (headers, route, structure)** | Only in [advanced mode](developer.md#message-analysis). |

Clicking a name in the header of a message offers **Add to the contacts…**, **Copy the address**, **Show all mail from this address** and the picture rules for that sender.

## Reading comfort

| Setting | Where |
|---------|-------|
| Position of the reading pane: right, below or off | ++f8++, or the layout menu of the list |
| Text size of messages | **Settings › Reading & layout › Text size** |
| Dark reading mode: formatted messages with inverted colours instead of a bright white page | **Settings › Reading & layout** |
| Always show the plain-text version | **Settings › Reading & layout › Prefer plain text** |
| Fixed-width font for plain text | **Settings › Reading & layout** |
| When a message counts as read | **Settings › Reading & layout › Mark as read automatically** |
