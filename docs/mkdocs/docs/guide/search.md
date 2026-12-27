---
description: Searching in Mailfish – the search field, filter chips, the search language, searching on the server and saved searches.
---

# Searching

Press ++ctrl+k++ or click into the field above the message list. Type words and press ++enter++.

<figure class="shot" markdown="span">
  ![Search with filter chips](../screenshots/search.png)
  <figcaption>Words, filter chips and the scope switch under the search field.</figcaption>
</figure>

Plain words are looked for in the subject, the sender, the recipients and the first lines of the text. Several words must all occur. ++esc++ clears the search.

## Filter chips

The chips under the field add a condition with one click, and remove it with the next:

| Chip | Adds | Meaning |
|------|------|---------|
| **Unread** | `is:unread` | Messages you have not read |
| **Flagged** | `is:flagged` | Messages with the star |
| **Attachments** | `has:attachment` | Messages with files attached |
| **Last 7 days** | `newer:7d` | Received during the last week |
| **From contacts** | `is:known` | The sender is in one of your address books |

## Where to search

| Scope | Searches |
|-------|----------|
| **This folder** / **This view** | Only what the list shows without a search |
| **Whole account** | Every folder of the account |
| **Everywhere** | Every folder of every account |

## The search language

Everything the chips do can be typed, and more. Conditions are combined: every one of them has to match.

| You type | Finds |
|----------|-------|
| `invoice` | Messages with that word in subject, sender, recipients or the first lines |
| `"annual report"` | The exact phrase |
| `from:anna` | The sender's name or address contains "anna" |
| `to:jonas` `cc:mira` | Recipient or copy |
| `subject:offer` | Only in the subject |
| `body:deadline` | In the text of the message |
| `has:attachment` | With attachments |
| `is:unread` `is:read` `is:flagged` `is:answered` `is:forwarded` `is:draft` `is:junk` | By state |
| `is:known` `is:unknown` | Sender is, or is not, in your contacts |
| `tag:work` | Carries the tag "Work" |
| `list:announce` | From a mailing list whose id contains "announce" |
| `in:Archive` | In a folder with that name |
| `account:work` | In the account with that name |
| `after:2026-01-01` `before:2026-02-01` `on:2026-01-15` | By date. `31.01.2026`, `2026-01`, `today` and `yesterday` work too |
| `newer:7d` `older:6m` | By age: `h` hours, `d` days, `w` weeks, `m` months, `y` years |
| `larger:5M` `smaller:200K` | By size |
| `header:X-Mailer:outlook` | A header line by name |
| `-from:newsletter` | A minus in front excludes |
| `from:anna OR from:jonas` | Alternatives |

Some words have short and alternative forms: `f:` for `from:`, `s:` for `subject:`, `label:` for `tag:`, `folder:` for `in:`, `since:` for `after:`, `until:` for `before:`.

If a condition is not understood, Mailfish says which one and why – for example that `larger:` needs a size such as `500K` or `5M`.

## Search on the server

Mailfish searches its encrypted local copies first. That is instant and works without a connection, but it only knows what was downloaded: of the message text, the first lines.

**Also search on the server** under the search field sends the same search to the mail server as an IMAP search. The server looks through the complete text of every message, including mail that Mailfish never downloaded. Searches with `body:` or `header:` need the server for a complete answer; the link is highlighted for them.

## Saved searches

The bookmark button in the search field saves the current search under a name. Saved searches appear at the bottom of the folder list and in the command palette; a click runs them again. Right-click one to delete it.

Saved searches are stored in the encrypted vault.

## Related

- A click on a tag in the folder list shows all messages with that tag – see [Folders and tags](folders.md#tags).
- **Show all mail from this address** in the menu of a sender starts a search for that address.
- A search that you want to run on *new* mail automatically is a [filter rule](filters.md).
