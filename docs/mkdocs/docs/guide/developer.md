---
description: The advanced mode of Mailfish for developers and administrators – server report with IMAP capabilities, protocol log, raw IMAP and SMTP console, DNS check and message analysis.
---

# Developer tools

Mailfish has an **advanced mode** for people who run or test mail servers, or who simply want to see what happens on the line. Nothing in it is needed to read and write mail, which is why it is switched off at first.

## Switch on advanced mode

**Settings › General › Advanced mode.** A new symbol, the flask, appears in the bar on the left (++ctrl+4++).

| Advanced mode adds | |
|--------------------|---|
| **Developer tools** | The section described on this page: server report, protocol log, console and DNS check. |
| **Message analysis** | **Analyse (headers, route, structure)** in the menu of every message. |
| **Unencrypted test connections** | Accounts and the console may connect without TLS – meant for a test server on your own machine. |
| **Extra header lines** | **Reply-To and extra header lines** in the options menu of the composer adds header lines of your own to a message. |
| **Technical columns** | Spam points, size and UID in the message list, switched on under **Settings › Reading & layout**. |

!!! warning "Take care with what you share"
    The protocol log and the message analysis show addresses, subjects and server names in readable form. Look through them before you copy them into a support request or a bug report.

## Server report

The report answers the question "what can this server do, and is it set up well?".

<figure class="shot" markdown="span">
  ![Server report with findings, certificate and capabilities](../screenshots/developer-report.png)
  <figcaption>Findings first, the details below.</figcaption>
</figure>

Choose the account at the top and click **Run report**. Mailfish connects to the incoming and the outgoing server of the account with the saved settings, logs in, asks what they offer and looks up the DNS records of the mail domain. Nothing is changed on the server.

| Part | Shows |
|------|-------|
| **Findings** | The conclusions in plain words, each marked good, note, warning or problem: TLS version and cipher, days until the certificate expires, a pinned certificate, missing push, a full mailbox, a slow login, the largest message the outgoing server accepts, problems in the DNS records. |
| **IMAP – server:port** | The server your mail is read from: greeting, connection security, TLS version and cipher, the certificate with issuer, validity and SHA-256 fingerprint, the login methods offered, the name the server gives itself, namespaces, number of folders, mailbox space, and how long connecting, the TLS handshake, the login and the folder list took. |
| **Capabilities** | Every extension the server announces – before and after the login – with the RFC it comes from, what it means and **what Mailfish does with it**. The filter narrows the list to what Mailfish makes use of. Extensions Mailfish does not know are listed separately. |
| **SMTP – server:port** | The server your mail is sent through: greeting, encryption and certificate, login methods, the extensions with an explanation and the largest message accepted. |
| **DNS of the mail domain** | The same records as the [DNS check](#dns-check). |
| **The connection right now** | What the running session of the account knows; it changes while you watch. |

**Copy as text**, **Save as text…** and **Save as JSON…** take the report along. It contains no password.

### What Mailfish does with IMAP extensions

Mailfish needs nothing but plain IMAP (IMAP4rev1). Everything else is used when the server offers it:

| Extension | With it | Without it |
|-----------|---------|------------|
| **IDLE** | New mail in the inbox appears the moment it arrives. | The account is checked at its interval (10 minutes by default). |
| **CONDSTORE** | Only flags that changed since the last look are fetched. | The flags of every message are compared at each synchronisation. |
| **MOVE** | Moving, archiving and deleting to the trash take one step. | Messages are copied and then deleted. |
| **UIDPLUS** | Local copies follow a moved message without downloading it again; permanent delete removes exactly the chosen messages. | Moved messages are downloaded again in their new folder. |
| **SPECIAL-USE** | Sent, Drafts, Trash, Junk and Archive get their role automatically, whatever they are called. | The folders are recognised by their names; you can set them in the account. `XLIST` is understood as a fallback. |
| **LIST-STATUS** | Checking all folders takes a single request. | Each folder is asked on its own. |
| **NAMESPACE** | New folders are created in the right place. | Folders are created at the top level. |
| **COMPRESS=DEFLATE** | The working connection is compressed: faster synchronisation. | Data is transferred as it is. |
| **QUOTA** | The used and available space is shown. | No information about space. |
| **LITERAL+**, **SASL-IR** | Fewer round trips when uploading and logging in. | One round trip more. |
| **ENABLE**, **UTF8=ACCEPT** | Folder names and addresses in UTF-8. | The classic encoding of folder names is used. |
| **ID** | Mailfish reads the name of the server software. It sends nothing about itself unless you allow it under **Settings › Privacy**. | – |
| **STARTTLS** | Used for accounts set to STARTTLS. | An account set to STARTTLS does not connect: Mailfish never continues without encryption. |

Announced by many servers but **not used**: `SORT` and `THREAD` (Mailfish sorts and builds conversations itself, so they work the same on every server), `QRESYNC`, `NOTIFY`, `BINARY`, `CATENATE`, `ACL`, `METADATA`, `OBJECTID`, `PREVIEW`. Logins with OAuth (`AUTH=XOAUTH2`, `AUTH=OAUTHBEARER`) and Kerberos (`AUTH=GSSAPI`) are not supported; Mailfish logs in with `PLAIN` or `LOGIN` inside the encrypted connection. A login referral of a server is ignored – Mailfish never follows it with your password.

## Protocol log

The log shows every line Mailfish and the servers exchange – IMAP, SMTP and CardDAV – while advanced mode is on.

<figure class="shot" markdown="span">
  ![The protocol log](../screenshots/developer-log.png)
  <figcaption>What Mailfish sent, what the server answered, and remarks such as the TLS version.</figcaption>
</figure>

- Filter by **Account** and by **Connection** (for example the working connection, the one that waits for new mail, or sending), and show or hide what Mailfish sent, what was received and the remarks.
- **Find in the log** searches the lines. ++end++ jumps to the newest line and keeps following.
- A line can be copied; the whole log can be saved to a file or cleared.

**Passwords never reach the log.** Logins appear as `AUTH PLAIN (credentials hidden)` or with the password replaced, and the text of a message you send is noted as its size only.

The log is kept in memory only – the newest 6,000 lines – and is erased when the vault locks. A saved log file is an ordinary file: it contains folder names, addresses and subjects.

## Console

The console lets you talk to an IMAP or SMTP server by hand, line by line.

<figure class="shot" markdown="span">
  ![The raw IMAP console](../screenshots/developer-console.png)
  <figcaption>A command, and exactly what the server answers.</figcaption>
</figure>

| Connect to | |
|------------|---|
| **One of my accounts** | Uses the saved settings. The login is done by Mailfish itself: the password stays in the vault, is not shown and is not written to the transcript. |
| **Any server** | Enter **Server**, port, **Protocol** (IMAP or SMTP) and **Security** (TLS, STARTTLS or none). You are not logged in automatically. A password you type into a `LOGIN` or `AUTH` command is sent and shown exactly as typed. |

- IMAP commands get their tag automatically (`c1`, `c2`, …). A line that does not start with a command – `DONE`, a literal, the answer to a continuation – is sent as it is.
- The buttons above the input line hold common commands such as `CAPABILITY`, `LIST "" "*"`, `SELECT INBOX`, `IDLE` or `EHLO`. A click sends one; a right-click puts it into the input line to change it first.
- The transcript can be copied or saved; ++ctrl+l++ clears it. Several consoles can be open at once.

Connections of the console go through the same checks as every other connection: the certificate is verified before anything is sent. A connection without encryption has to be chosen explicitly and is marked as such.

!!! warning "Commands are carried out"
    The console is not a simulation. `DELETE`, `EXPUNGE` or `STORE` change your mailbox for real.

## DNS check

Enter a domain and click **Check**. **Use …** fills in the domain of the chosen account.

<figure class="shot" markdown="span">
  ![DNS check of a mail domain](../screenshots/developer-dns.png)
  <figcaption>What a domain publishes about its mail.</figcaption>
</figure>

| Record | Tells |
|--------|-------|
| **MX** | Which servers receive mail for the domain. |
| **SPF** (TXT) | Which servers may send mail in its name. |
| **DMARC** (`_dmarc`) | What receivers should do with mail that fails the sender checks. |
| **MTA-STS** (`_mta-sts`) | Whether other servers must use verified TLS when delivering to the domain. |
| **TLS-RPT** (`_smtp._tls`) | Where reports about TLS problems are sent. |
| **SRV** (`_imaps`, `_submissions`, `_submission`) | Where mail programs find the servers – this is what the account set-up uses first. |
| **autoconfig** | Whether the domain publishes a configuration file for mail programs. |

Each record is shown with its published value and a remark; **Copy as text** takes the result along. DKIM keys are not looked up: their names (selectors) differ from sender to sender and are only known from a message – the [message analysis](#message-analysis) shows the DKIM result of a concrete message.

The check asks the name service of your computer. The domain you enter is therefore visible to your DNS resolver, nothing else is sent anywhere.

## Message analysis

Right-click a message and choose **Analyse (headers, route, structure)**.

<figure class="shot" markdown="span">
  ![Analysis of a message](../screenshots/message-analysis.png)
  <figcaption>The route of a message, hop by hop.</figcaption>
</figure>

| Tab | Shows |
|-----|-------|
| **Summary** | The results of the sender checks (SPF, DKIM, DMARC) as the receiving server recorded them, and the way the message took: every server that handled it, with the time between the hops. |
| **Headers** | Every header line, with a search field. |
| **Structure** | The MIME parts: text, formatted text, pictures inside the message and attachments, with type, encoding and size. |
| **Source** | The message exactly as it is stored on the server. Of a very large message only the first 512 KB are shown; save the message as a file to get all of it. |
| **Filters** | What your [filter rules](filters.md) make of the message as it is now: every rule, every condition and what it found. Nothing is moved or changed by looking. |

The source is shown as text, inside the same [sandbox](../security/sandbox.md) as every message: nothing in it is executed or loaded.
