---
description: How Mailfish shows messages safely – the HTML sanitiser, the sandboxed message view without scripts and network, remote pictures and tracking pixels, links, attachments, and a complete list of what Mailfish connects to.
---

# Sandbox and privacy

A formatted e-mail is a small web page written by a stranger. Mail programs have been attacked through exactly that for decades. Mailfish therefore never puts a message into its own interface. It cleans the message and draws it in a locked-down view of its own.

## The message view

<figure class="diagram" markdown="span">
  ![The way of a message from the mail server to the screen](../images/sandbox.svg)
</figure>

Three layers stand between a message and your computer. Each one alone stops code from running.

| Layer | What it does |
|-------|--------------|
| **1 · Sanitiser** | The HTML of the message is parsed in the protected part of Mailfish and written out again from scratch. Only harmless elements and attributes on an allow list survive. Scripts, forms, frames, embedded objects, event handlers, external style sheets and fonts are dropped; styles are cleaned of everything that could load something. No address remains that could be fetched without Mailfish knowing. |
| **2 · Sandboxed frame** | The cleaned message gets a random, one-time address of its own and is drawn in a sandboxed frame: a separate process, an origin of its own, scripts switched off. It cannot reach the interface of Mailfish, the vault, your files or other messages; it cannot submit forms, open windows or navigate. |
| **3 · Content policy** | The view is delivered with a policy that forbids all network access. The only thing it may load is pictures from its own one-time address – and those come from Mailfish, not from the internet. On top of that, Mailfish cancels every request of the window that is not one of its own files or a prepared message. |

The mark **sandboxed** above every open message stands for this. It is not a setting: there is no way to show a message outside the sandbox.

The same view shows the plain-text version, the source of a message, the preview of an attachment and what you print.

!!! note "What you see when something was removed"
    **active content removed** above a message means that scripts, forms or embedded objects were in it. The message is shown without them.

### See it for yourself

The shield in the bar on the left (++ctrl+5++) opens **How Mailfish protects you**. The page explains the sandbox inside the program: the way of a message, what a message cannot do to you, what the sandbox *cannot* do for you, and how careful your current settings are.

<figure class="shot" markdown="span">
  ![The page "How Mailfish protects you" with the test message](../screenshots/protection-test.png)
  <figcaption>A hostile test message and what was left of it.</figcaption>
</figure>

**Open the test message** runs a built-in, deliberately hostile message through the same sanitiser and the same sandbox as every real one. You can compare what was sent with what was left of it, and see a list of the tricks that were stopped. The message only names addresses that do not exist.

### What the sandbox cannot do

- It cannot tell whether a message **tells the truth**. A polite text that asks for money looks harmless to every program.
- It ends where the message ends: a **web page** you open from a link, or a **file** you save and start, runs outside of it.
- It cannot protect a computer on which **malware is already running**; see [Security design](design.md).
- It depends on the browser engine inside Mailfish having no unknown hole. Three independent layers make that unlikely to be enough, and [updates](../installation.md#updating) close what becomes known.

## Pictures from the web

Pictures that are *part of the message* are shown at once – they need no connection. Pictures that have to be *fetched from a server* tell that server that, when and roughly where you opened the message. That is how newsletters count their readers.

| Setting **Load pictures from the web** | Behaviour |
|----------------------------------------|-----------|
| **When I allow it** (default) | Remote pictures are left out. **Load pictures** (++i++) fetches them for this message; **Always…** remembers the decision for the sender or the whole domain. |
| **Never** | Remote pictures are left out; you can still load them for a single message. |
| **Always** | Remote pictures are fetched when a message is opened. |

Whatever is set: messages in the junk folder never load pictures unless you ask for it for that one message.

When pictures are loaded, the message view still does not touch the network. Mailfish fetches them itself, through a **picture proxy** inside the program:

- no cookies, no referrer, and a generic request that does not name Mailfish, your system or your address
- pictures only: what comes back is checked by its content, anything else is discarded; at most 12 MB per picture
- never from an address inside your own network – a message cannot use you to reach your router or another device at home or in the office

!!! warning "What loading pictures still reveals"
    The server that delivers a picture sees the **IP address** of your internet connection and the time of the request – enough to know that the message was opened, and roughly from where. Mailfish cannot hide that. If it matters, do not load pictures, or use a VPN.

### Tracking pixels

With **Block tracking pixels** on (the default), invisible one-pixel pictures and the addresses of known tracking services are left out even when pictures are loaded. The count is shown above the message (**2 trackers blocked**). This catches the common cases, not every trick – a sender can also hide the counting in an ordinary picture.

## Links

A link never opens inside Mailfish. It is handed to your web browser, after these checks:

- **Mismatch:** if the visible text of a link looks like an address, and that address differs from where the link really leads, Mailfish shows both and asks. This is the usual sign of phishing.
- **Tracking parameters** such as `utm_source`, `fbclid` or `gclid` are cut off.
- Only web links (`http`, `https`) and mail links (`mailto`) are opened at all.

Both checks can be changed under **Settings › Privacy**. Right-click a link for **Copy link address** to look at it without opening it.

## Attachments

- Attachments stay encrypted in the store until you ask for one.
- **Preview** shows pictures, text and attached messages inside the sandbox. Nothing is written to disk.
- **Save as…** writes the file where you choose. From then on it is an ordinary file.
- **Open with another program…** needs a decrypted copy in the temporary folder of Windows. Mailfish asks first and deletes these copies when the vault locks or the program closes.
- Files that **can run code** – programs, scripts, shortcuts, disk images, web pages, Office files with macros – are marked and can only be saved, never opened directly from Mailfish.

## What your own mail reveals

| Detail | Default | Setting under **Settings › Privacy** |
|--------|---------|---------------------------------------|
| Which mail program you use | Not revealed. No `User-Agent` or `X-Mailer` line is added. | **Name Mailfish in sent messages** |
| The program name towards the mail server | Not sent. | **Tell the mail server which program connects** |
| Your time zone | Part of the Date line, as in every mail program. | **Write the date of sent messages in UTC** hides it |
| Read receipts | Requests are ignored, and the sender is not told. | **When a sender asks for a read receipt** |
| Pictures in your signature | Pictures loaded from the web are removed from signatures. | – |

Your IP address is seen by your own mail server, as with every mail program. Whether it is passed on to recipients in the header lines of a sent message is decided by that server, not by Mailfish.

## What Mailfish connects to

Mailfish has no telemetry, no crash reporting, no automatic update check and no account. These are all the connections it ever opens:

| Connects to | When | What is sent |
|-------------|------|--------------|
| **Your mail servers** (IMAP, SMTP) | While unlocked | Your login and your mail, always inside TLS. |
| **Your address-book servers** (CardDAV, HTTPS) | When an address book synchronises | Your login and your contacts. |
| **Picture servers named in a message** | Only when you allow pictures | An anonymous request for the picture. Your IP address is visible to that server. |
| **The name service of your computer (DNS)** | To find servers; during account set-up; in the DNS check | The server or domain name. |
| **The provider of a new account** | During account set-up | A request for its published configuration file (`autoconfig`), without your password. |
| **The public provider list of Thunderbird** | During account set-up, only if you tick that option | Only the domain of your address – never the address or the password. |
| **The unsubscribe address of a mailing list** | Only when you click **Unsubscribe** in a message of that list | The one request the list asks for (a single HTTPS request without cookies, or an e-mail with the word the list expects). Never to an address inside your own network. |

Nothing else. In particular:

- **Spell checking** uses the dictionaries of Windows. Nothing is downloaded.
- **Fonts and icons** are built in. Nothing is loaded from a font service.
- **Updates** are not checked. See [Download](../download.md) for new versions.
- **Links** are opened by your web browser, not by Mailfish.

The interface itself cannot open any connection at all – see [Security design](design.md#inside-the-application).
