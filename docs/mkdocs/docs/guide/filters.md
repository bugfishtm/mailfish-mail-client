---
description: Filters and spam protection in Mailfish – rules, templates, spam points, the learning filter, address lists, the explanation for every decision and the Sieve export.
---

# Filters and spam protection

A filter rule looks at a message and does something with it: move it into a folder, give it a tag, or count it as junk. Mailfish comes with a set of rules that recognise most junk and phishing, and with an editor in which you build your own without writing code.

Open the page with ++ctrl+3++ or the funnel symbol in the bar on the left. It has three parts: **Rules**, **Spam protection** and **Address lists**.

<figure class="shot" markdown="span">
  ![The list of filter rules](../screenshots/filters.png)
  <figcaption>The rules, in the order in which they are applied.</figcaption>
</figure>

## When the rules run

- Automatically on **new mail that arrives in the inbox**, while Mailfish is running and unlocked.
- On request for any folder: **Run on a folder now…** on the page, or **Run the filters on this folder** in the menu of a folder.

The rules run inside Mailfish, on your computer. They do not run while Mailfish is closed or locked – mail that arrived in the meantime is filtered the next time Mailfish sees it. For rules that have to work all the time, see [Export as Sieve](#export-as-sieve).

The switch **Check new mail with the rules** under **Spam protection** turns everything off at once.

## Spam points

Most junk cannot be recognised by one sign alone. Mailfish therefore counts **points**: every rule that finds something suspicious adds some, rules that find something reassuring take some away. A message that reaches the limit is treated as junk.

| Sign | Points |
|------|--------|
| The sender is on your allow list | never junk |
| The sender is on your block list | junk at once |
| Your mail server marked it as spam | +5 |
| DMARC failed: the message does not come from the domain it claims | +4 |
| SPF failed | +2 |
| DKIM signature invalid | +1.5 |
| The display name pretends to be another address | +3 |
| A link shows a different website than it leads to, from an unknown sender | +2.5 |
| Replies would go to a different domain, from an unknown sender | +1.5 |
| A file that can run code is attached, from an unknown sender | +4 |
| The learning filter is more than 92 % sure it is junk | +4 |
| The learning filter is more than 92 % sure it is good | −2 |

These are the recommended rules Mailfish starts with. They are ordinary rules: you can change the points, switch a rule off or delete it. **Restore recommended rules** brings back any you removed.

SPF, DKIM and DMARC are checks your **mail server** performs when it receives a message; it writes the results into the message. Mailfish reads those results – it does not repeat the checks itself.

## Spam protection

<figure class="shot" markdown="span">
  ![Spam protection with points and the learning filter](../screenshots/spam-protection.png)
</figure>

| Setting | Default | Meaning |
|---------|---------|---------|
| **Check new mail with the rules** | on | The master switch for all rules: sorting, tagging and spam protection. |
| **Limit for junk** | Balanced (5 points) | **Strict** 3, **Balanced** 5, **Relaxed** 8, or a limit of your own. |
| **When a message is junk** | Move it to the junk folder | Or only mark it and leave it where it is, or do nothing and just show the points. |
| **Trust my contacts** | on | Mail from people in your address books is never treated as junk. |
| **Use the learning filter** | on | See below. |

### The learning filter

The learning filter looks at the words of a message and compares them with what it has seen in your junk and in your good mail. It learns from what you do:

- **Mark as junk** (++j++) teaches it what junk looks like.
- **Not junk** teaches it the opposite.
- Messages you read and keep count as good mail.

It needs at least 10 junk and 10 good messages before it gives an opinion; the page shows how many it has. Everything it learned is stored in the encrypted store on your computer and never leaves it. **Forget everything learned** starts over.

## Create a rule

Click **New rule**. Mailfish offers templates for the common cases:

| Template | What it does |
|----------|--------------|
| **Block a sender or a whole domain** | Mail from an address or from everybody at a domain goes straight to junk. |
| **Forged sender (SPF, DKIM or DMARC failed)** | Adds points when the mail server could not confirm the sender. |
| **Display name pretends to be someone else** | The name shows one address, the message comes from another. |
| **Link text does not match its target** | The text says one website, the link leads to another. |
| **Programs, scripts and macro documents attached** | File types that can run code, from somebody who is not in your contacts. |
| **Typical junk words in the subject** | A list of words; every subject that contains one gets points. |
| **Unknown sender with many remote pictures** | A gentle sign of advertising, worth one point. |
| **Trust the spam score of your mail server** | Uses the score SpamAssassin, Rspamd and others write into a message, with a limit of your own. |
| **Not addressed to me** | Messages that do not name your address get a point. |
| **Newsletters and mailing lists into a folder** | Everything with a List-Id header leaves the inbox. |
| **File mail from a sender or domain** | Moves messages from a person, shop or organisation into a folder. |
| **Tag messages by subject** | Marks invoices, tickets or project mail with a coloured tag. |
| **Flag very large messages** | Flags messages above a size of your choice. |
| **Never treat a sender as junk** | Mail from an address or domain you rely on always stays out of the junk folder. |
| **Go easy on signed mail from known lists** | Messages that pass DKIM and come from a mailing list lose points. |
| **Empty rule** | Start with one condition and build what you need. |

You can also start from a message: **Create a filter from this message…** in the [message menu](reading.md#the-message-menu) fills in its sender, subject or mailing list. Or let the assistant do it while you tidy up:

## The filter assistant

When you move messages into a folder of your own, Mailfish offers to do it for you from now on: a note at the bottom has the button **Always move mail like this…**.

<figure class="shot" markdown="span">
  ![The filter assistant](../screenshots/filter-assistant.png)
  <figcaption>Choose what future messages have in common with this one.</figcaption>
</figure>

| Choice | Moves |
|--------|-------|
| **From this address** | Everything from this address – or from these addresses, when you moved several messages. |
| **From anybody at this domain** | Everything from the same company, shop or organisation. The domains of large mail providers are marked, because thousands of people share them. |
| **From this mailing list** | Everything that came through the same list. |
| **Sent to this address** | Everything sent to one particular address of yours. |
| **With these words in the subject** | Everything whose subject contains words you can edit. |

Only choices that fit the message are shown.

- If a rule already files mail into this folder, the assistant can **add to that rule** instead of making a second one.
- If another rule would send the message somewhere else, it tells you.
- The messages of the same kind that are still in the old folder can be moved in the same go.
- **More options…** opens the [rule editor](#the-rule-editor) with these settings.

**Move and make a rule…** in the message menu goes straight there. What happens after you move a message is up to you – the choice **Filter assistant** at the top of the filter page and under **Settings › General**:

| After I move messages into a folder | |
|---|---|
| **Offer it in a note** (default) | The note with the button appears. |
| **Open the assistant** | The assistant opens at once. |
| **Do nothing** | Only the message menu starts it. |

The assistant works for folders of your own. For junk, use **Mark as junk**, which trains the [learning filter](#the-learning-filter).

## The rule editor

<figure class="shot" markdown="span">
  ![Rule editor with conditions, actions and a live test](../screenshots/filter-editor.png)
  <figcaption>Conditions on the left, the live test on the right.</figcaption>
</figure>

### When a message arrives

Conditions say which messages the rule is about. Choose whether **all** of them, **at least one** or **none** has to apply. **Add group** nests a second set inside the first, for example "from this shop **and** (subject contains invoice **or** receipt)".

What a condition can look at:

| Group | Fields |
|-------|--------|
| **Who** | Sender · To · Cc · Any recipient · Reply-To · Sender is in my contacts |
| **Content** | Subject · Message text · Number of attachments · Attachment file name · Attachment type · Number of links · Number of remote pictures · Size in KB |
| **Technical** | Any header by name · All headers as text · Mailing list (List-Id) · Priority · Tag or keyword · Age in days |
| **Spam signals** | Server marked it as spam · Spam score of the server · SPF, DKIM and DMARC result · Display name pretends to be another address · Replies go to a different domain · Link text shows a different website · Learning filter: junk probability |

How a field is compared depends on its kind: text **contains**, **is**, **starts with**, **ends with**, **matches regular expression** or **is in the list**; numbers are **greater** or **less than**; yes/no fields are simply true or false. For addresses, `@example.org` stands for everybody at that domain.

### Do this

| Action | Does |
|--------|------|
| **Move to a folder** / **Copy to a folder** | Files the message. |
| **Archive** | Moves it to the archive folder of the account. |
| **Mark as read** / **Flag** | |
| **Add a tag** | One of your [tags](folders.md#tags). |
| **Add or subtract spam points** | Counts towards the junk limit. |
| **Treat as junk** | Junk, whatever the points say. |
| **Never treat as junk** | Protects the message from every junk decision. |
| **Move to trash** | |
| **Delete permanently** | Removes the message from the server. Use it with care – there is no way back. |
| **Do not notify** | No notification for this message. |
| **Stop checking further rules** | Ends the filtering of this message here. |

### In words, and the live test

Under the conditions Mailfish writes the rule out **in words**, so you can read what you built: *"If the sender is in the list Block list: treat as junk, and stop."*

**Test while I edit** on the right applies the unsaved rule to the messages of a folder and shows which ones it would catch – before anything is moved. Change a condition and the list changes with it.

**Applies to** restricts a rule to chosen accounts. **Notes** is a place for your own remarks.

### Order

Rules are applied from top to bottom. Drag a rule to move it. A rule with **Stop** ends the filtering of a message, so rules below it no longer see that message. The switch in front of a rule turns it off without deleting it.

## Address lists

Lists hold addresses, domains or words that several rules can use with **is in the list**. Two lists always exist:

| List | Used by |
|------|---------|
| **Allow list** | Senders on it are never treated as junk. |
| **Block list** | Senders on it are junk at once. **Block …** in the message menu adds the sender here. |

An entry is an address (`anna@example.org`), a whole domain (`@example.org` or `example.org`) or, in lists of your own, any text. Create more lists for your own rules – for example the addresses of a project team, or words you never want to see in a subject.

## Why was this message filtered?

Choose **Why was this message filtered?** in the menu of a message. Mailfish runs the rules on that message again and shows the result step by step: every rule, whether it matched, which condition decided it, the points it gave and the final sum against your limit.

<figure class="shot" markdown="span">
  ![Explanation why a message was filtered](../screenshots/filter-trace.png)
  <figcaption>Nothing is decided in secret: every rule and every point is listed.</figcaption>
</figure>

When a good message ended up in junk, this is the place to find the rule that did it. Then either change the rule, lower its points, or put the sender on the allow list.

## Export as Sieve

Sieve is the language in which mail *servers* filter. A rule that runs on the server works all the time, on every device, even when no mail program is running.

**Export as Sieve…** writes your rules as a Sieve script into a file. Upload that file where your provider manages filters (often called "Filters", "Sieve" or "ManageSieve" in the web interface). Mailfish does not upload the script itself.

Not everything Mailfish can test exists on a server. Rules that use the learning filter, your contacts or the analysis of links cannot be translated; they are written into the script as comments so that you can see what is missing.

## Good to know

- A rule that moves mail away from the inbox also keeps it from showing a notification there.
- Filters act on the mail server through IMAP: a moved message is moved for every device.
- The rules, the lists and the settings on this page are part of the encrypted vault.
- If you are unsure about a new rule, let it **add a tag** first instead of moving or deleting, and watch for a few days what it catches.
