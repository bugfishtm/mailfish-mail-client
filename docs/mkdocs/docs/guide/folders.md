---
description: Folders and tags in Mailfish – the folder list and what it shows, arranging and nesting folders, moving messages between folders and accounts, tags and how they are stored.
---

# Folders and tags

## The folder list

The folder list on the left has four parts:

| Part | Contents |
|------|----------|
| **All accounts** | **All inboxes**, **Unread**, **Flagged**, **Drafts** and **Sent** – the messages of all accounts together. **Archive**, **Junk** and **Trash** can be added. |
| **Accounts** | Each account with its folders, exactly as they exist on the mail server. Click the name of an account to fold its folders away. |
| **Tags** | Your tags. A click shows every message that carries the tag. |
| **Saved searches** | Searches you saved – see [Searching](search.md#saved-searches). |

The number next to a folder counts its unread messages; **Drafts** always shows how many there are. Next to the name of an account stand its **unread / read** messages, for all its folders together. Junk and trash are not counted.

++ctrl+shift+b++ shows and hides the whole list. Drag the divider next to it to change its width.

### Choose what the list shows

Click the symbol with the two sliders above the list, or right-click a heading such as **All accounts** or **Tags**:

<figure class="shot" markdown="span">
  ![The menu of the folder list](../screenshots/folder-list.png)
  <figcaption>Every section can be hidden. What is left can be just your accounts.</figcaption>
</figure>

| Menu entry | Does |
|------------|------|
| **Show "All accounts"**, **Show tags**, **Show saved searches** | Shows or hides a section. |
| **Fold all accounts** / **Unfold all accounts** | Closes or opens the folders of every account. |
| **More settings for this list…** | Opens **Settings › Reading & layout**, where you also choose the entries of **All accounts** and what the numbers count. |

A click on a heading folds its section. Without **All accounts**, Mailfish opens the inbox of your first account after unlocking. Hiding a section only changes the view: tags stay on their messages, saved searches stay saved.

### Arrange folders and accounts

Folders are sorted by name, with the special folders first. To put them in an order of your own:

- **Drag a folder** to the line between two others, or use **Move up** and **Move down** in its menu.
- **Drag it onto another folder** to put it *inside* that one – see [Nested folders](#nested-folders).
- **Drag the name of an account**, or use **Move account up** and **Move account down**, to order the accounts.
- **Sort all folders by name again** in the menu goes back to the usual order.

The order is kept in Mailfish, encrypted. The mail server and other programs do not know about it.

## Special folders

Inbox, Sent, Drafts, Archive, Junk and Trash have a role and their own symbol. Mailfish learns the roles from the server (SPECIAL-USE) or from the folder names, whatever language they are in on your server. If the detection is wrong, set them in the account under [Folders](accounts.md#folders).

## Work with folders

Right-click a folder:

| Menu entry | Does |
|------------|------|
| **Check for new mail** | Synchronises this folder now. |
| **Mark all as read** | Marks every message in the folder as read. |
| **Search in this folder** | Opens the folder with the search field ready. |
| **New subfolder…** | Creates a folder inside this one, on the server. |
| **Rename…** | Renames the folder on the server. |
| **Move to another folder…** | Puts the folder, with everything in it, inside another one or on the top level. |
| **Move up** / **Move down** | Changes its place in the list. |
| **Empty trash…** / **Empty junk…** | Removes everything in the folder from the server for good. |
| **Run the filters on this folder** | Applies your [filter rules](filters.md) to the messages that are already there. |
| **Subscribe** / **Unsubscribe** | Sets the subscription flag on the server. |
| **Delete folder…** | Removes the folder and the messages in it from the server. Special folders cannot be deleted. |

**New folder…** in the menu of an account creates a folder at the top level.

Folders are real folders on your mail server. What you create, rename, nest or delete here changes for every mail program and every device that uses the mailbox.

### Nested folders

Folders can lie inside each other as deeply as the mail server allows. **New subfolder…** creates one; dragging a folder onto another one, or **Move to another folder…**, moves an existing folder there. Mailfish asks before it moves a dragged folder.

[Filter rules](filters.md) that move messages into a folder follow when the folder is renamed or moved, and so do the folders inside it. Special folders such as Inbox and Trash stay where they are. A few servers do not allow folders inside certain others; Mailfish then shows what the server answered.

## Move, archive and delete

| Action | How |
|--------|-----|
| Move to a folder | Drag the message – or several selected ones – onto a folder in the list. Or press ++ctrl+shift+m++ and choose the folder. |
| Move to another account | The same: drag it onto a folder of the other account, or choose one with ++ctrl+shift+m++. See [below](#move-messages-to-another-account). |
| Move and never think of it again | **Move and make a rule…** in the message menu starts the [filter assistant](filters.md#the-filter-assistant). |
| Copy to a folder | Hold ++ctrl++ while you drop the message, or **Copy to folder…** in the [message menu](reading.md#the-message-menu). |
| Archive | ++a++ moves the message to the Archive folder of its account. |
| Junk | ++j++ moves it to the Junk folder and teaches the learning filter; in the Junk folder the same key means **Not junk**. |
| Delete | ++delete++ moves it to the Trash folder. ++shift+delete++ removes it from the server at once. |

Mailfish shows the result immediately and tells the server in the background. If the server refuses, a notice says why.

What happens after deleting or moving the open message – show the next one, the previous one or nothing – is set under **Settings › Reading & layout**.

### Move messages to another account

Mail servers cannot hand messages to each other, so Mailfish carries them: it fetches each message, stores it in the other account, and removes the original only after the other server has confirmed the copy. The message stays exactly as it is, with its attachments, its date, its tags and whether it was read or flagged.

- With many messages, Mailfish shows how far it is.
- If something fails on the way – no connection, a full mailbox – the messages that were not stored stay where they are, and a notice says how many arrived. No message is lost; at worst it is in both accounts, and Mailfish says so.
- A few servers do not accept tags of your own; the message then arrives without them.

!!! warning "Deleting permanently"
    A message deleted with ++shift+delete++, deleted from the Trash folder, or removed by **Empty trash…** is gone from the server and cannot be brought back. Mailfish asks first unless you switched the question off under **Settings › General**.

Two settings change what deleting means:

- In the account: **Deleting a message › Removes it at once** skips the trash for that account.
- **Settings › General › When Mailfish is closed › Empty the trash** empties the Trash folder of every connected account on exit, without a question.

## Tags

Tags are coloured labels for messages. A message can carry several.

- Set or remove a tag in the [message menu](reading.md#the-message-menu): **Tag: Work**, **Tag: Important** and so on.
- Tags are shown next to the subject in the list and above the open message.
- A click on a tag in the folder list shows all messages with it, across folders.
- In the search field, `tag:work` finds them, and `has:tag` finds everything that carries any tag.
- [Filter rules](filters.md) can set tags automatically with the action **Add a tag**.

Mailfish starts with five tags: **Important**, **Work**, **Personal**, **To do** and **Later**. Create, rename, recolour and delete tags under **Settings › Tags**.

### How tags are stored

- A tag is an IMAP keyword on the message itself. It lives on the mail server, not only in Mailfish, so it is there on every device.
- The keywords `$label1` to `$label5` are the ones Thunderbird uses for its five standard tags, so those show up in both programs.
- A few mail servers do not accept keywords of your own. On those, tags cannot be stored.

The *names* and *colours* of your tags are part of the encrypted vault.

## Flags

The star (++s++) marks a message as flagged; **Flagged** under **All accounts** lists all of them. Like tags, the flag is stored on the server.
