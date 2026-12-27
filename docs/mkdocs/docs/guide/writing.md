---
description: Writing mail in Mailfish – the composer, recipients, formatting, attachments, signatures, text snippets with placeholders, undo send and drafts.
---

# Writing mail

Press ++ctrl+n++ or click **+** next to the tabs. Each message you write is a tab of its own, so you can look something up in the mail view and come back.

<figure class="shot" markdown="span">
  ![Writing a message](../screenshots/compose.png)
  <figcaption>The composer.</figcaption>
</figure>

| You want to | Press |
|-------------|-------|
| Write a new message | ++ctrl+n++ |
| Reply, reply to all | ++ctrl+r++, ++ctrl+shift+r++ |
| Forward | ++ctrl+l++ |
| Send | ++ctrl+enter++ |
| Save as draft | ++ctrl+s++ |
| Attach files | ++ctrl+shift+a++ |
| Insert a text snippet | ++ctrl+semicolon++ |

## Sender and recipients

- **From** lists every identity of every account. Choosing another one also switches to its signature. Identities are set up in the [account](accounts.md#identities).
- **To**, **Cc** and **Bcc**: start typing a name or an address and pick a suggestion. Suggestions come from your address books, from the addresses you wrote to before and from your contact groups – choosing a group adds all its members.
- Paste a whole list of addresses, separated by commas, semicolons or line breaks; Mailfish splits it.
- **Cc** and **Bcc** appear when you click their names next to the From line.
- Click a recipient to edit, copy or remove it.

Recipients that are not in your contacts are remembered in the address book **Collected addresses** and suggested the next time. Like all contacts they are stored encrypted; switch this off under **Settings › Writing › Remember the addresses I write to**.

## Text and formatting

The switch **Formatted | Plain text** in the toolbar decides what is sent. A formatted message also carries a plain-text version for mail programs that show text only.

The toolbar of the editor has bold, italic, underline and strike-through, text size and headings, text colour and highlight, bullet and numbered lists, indent, quote, alignment, links, pictures, a horizontal line and **Remove formatting**.

- **Insert picture** places a picture inside the text. You can also paste one from the clipboard.
- **Insert link** asks for the address; only `https://` and `mailto:` links are accepted.
- Spelling is checked with the dictionaries of Windows. Right-click an underlined word for suggestions or to add it to the dictionary. Nothing is sent anywhere for this, and Mailfish downloads no dictionaries.

## Attachments

Click **Attach**, press ++ctrl+shift+a++, or drag files into the composer. Attached files are listed under the subject with their size; the **×** next to a file removes it. Above 20 MB in total Mailfish warns that many servers refuse messages this large.

If your text mentions an attachment ("attached", "enclosed", "im Anhang" …) but no file is attached, Mailfish asks before sending. The same goes for an empty subject. Both questions can be switched off under **Settings › Writing › Sending**.

Mail servers limit the size of a message, often to 20 or 25 MB, and attachments grow by about a third on the way. The [server report](developer.md#server-report) shows the limit of your outgoing server.

## Signatures

A signature is the text under your messages. Create signatures under **Settings › Signatures** and choose one for each identity in the account. While writing, the **Signature** button changes it or leaves it out for a single message.

Pictures loaded from the web are removed from a signature – they would report to their server every time one of your messages is opened.

## Text snippets

Snippets are texts you write again and again: a greeting, an answer to a common question, your address. Create them under **Settings › Text snippets**.

<figure class="shot" markdown="span">
  ![Inserting a text snippet](../screenshots/compose-snippets.png)
  <figcaption>The snippet list in the composer.</figcaption>
</figure>

There are two ways to insert one:

1. Click **Snippets** or press ++ctrl+semicolon++ and pick it from the list.
2. Type its **shortcut**, for example `;thanks`, followed by a space, ++enter++ or ++tab++. The shortcut is replaced by the text.

A snippet has a name, an optional category, an optional shortcut, an optional subject (it fills in the subject line when that is still empty) and the text.

### Placeholders

Placeholders are filled in at the moment the snippet is inserted:

| Placeholder | Becomes |
|-------------|---------|
| `{{first_name}}` | First name of the first recipient |
| `{{last_name}}` | Last name of the first recipient |
| `{{name}}` | Full name of the first recipient |
| `{{email}}` | Address of the first recipient |
| `{{my_name}}` | Your sender name |
| `{{my_email}}` | Your sender address |
| `{{date}}` | Today's date |
| `{{time}}` | The current time |
| `{{subject}}` | Subject of the message |
| `{{cursor}}` | Where the cursor is placed after inserting |

An example:

```text
Hello {{first_name}},

thank you for your message. {{cursor}}

Kind regards
{{my_name}}
```

With the recipient "Jonas Weber" and the shortcut `;thanks`, typing `;thanks` and a space writes the greeting to Jonas and puts the cursor where your answer goes.

Typing shortcuts can be switched off under **Settings › Writing › Insert snippets by typing their shortcut**.

## More options

The button **Priority, read receipt and more** in the toolbar offers:

| Option | Meaning |
|--------|---------|
| **High priority** / **Low priority** | Marks the message for the recipient's mail program. |
| **Ask for a read receipt** | Asks the recipient's program for a confirmation. Many programs, Mailfish included, do not answer by default. |
| **Different reply address (Reply-To)** | Shows a field for an address that answers should go to. |
| **Reply-To and extra header lines** | The same entry in [advanced mode](developer.md): it also shows **Headers**, where you add header lines of your own. |

The eye button shows **This is what the recipients get** – the finished message as it will arrive, drawn in the same sandbox as received mail.

## Sending and undo

Click **Send** or press ++ctrl+enter++. The message waits in the outbox for a few seconds, and a notice at the bottom offers **Undo**: the message comes back into the composer as if nothing happened.

The waiting time is **8 seconds** by default and can be set from 0 (send at once) to 120 seconds under **Settings › Writing › Time to undo sending**. Messages that are still waiting when you close Mailfish are sent before it exits.

A copy of what you sent is stored in the Sent folder of the account, unless you switched that off in the account.

## Drafts

- ++ctrl+s++ saves the message in the **Drafts** folder of the account. Mailfish also does that by itself every 30 seconds (**Settings › Writing › Save drafts automatically**).
- Closing a message you did not send asks **Keep this message?** with **Save as draft**, **Keep writing** and **Discard**.
- Open a draft from the Drafts folder to continue writing.

Independently of the Drafts folder, Mailfish keeps what you are writing in its encrypted store. When the vault locks while a message is open, or the computer loses power, the message is there again after unlocking – the lock screen tells you how many are waiting.

## Replies and forwards

| Setting | Default | Meaning |
|---------|---------|---------|
| **Quote the original message** | on | Puts the message you answer into your reply. |
| **Start writing** | above the quote | Where the cursor is placed in a reply. |
| **Forward messages** | in the text | Or attached unchanged as a file, including all its header lines. |

All three are under **Settings › Writing**. For a single message, the [message menu](reading.md#the-message-menu) has **Forward as attachment** and **Use as a new message**.

## What recipients can see

By default Mailfish gives away as little as possible about you:

- No header line names the mail program (**Name Mailfish in sent messages** is off).
- The outgoing server is greeted with a neutral name instead of the name of your computer.
- **Write the date of sent messages in UTC** hides your time zone; it is off by default because some recipients find UTC times confusing.

These switches are under **Settings › Privacy › What your own mail reveals**. What Mailfish cannot hide is what your mail *server* adds, such as its own name and often your IP address.

Mailfish does not encrypt or sign messages with PGP or S/MIME in this version. The connection to your mail server is encrypted; the message itself travels the way your provider and the recipient's provider handle it.
