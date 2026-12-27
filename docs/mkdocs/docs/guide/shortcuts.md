---
description: All keyboard shortcuts of Mailfish with their default keys, the fixed keys of the message list, and how to change them.
---

# Keyboard shortcuts

These are the defaults. Every one of them can be changed, see [Change a shortcut](#change-a-shortcut).

## Messages

In the message list and in an open message.

| Action | Default |
|--------|---------|
| New message | ++ctrl+n++ |
| Reply | ++ctrl+r++ |
| Reply to all | ++ctrl+shift+r++ |
| Forward | ++ctrl+l++ |
| Delete | ++delete++ |
| Delete permanently | ++shift+delete++ |
| Archive | ++a++ |
| Mark as junk / not junk | ++j++ |
| Mark as read / unread | ++m++ |
| Flag / remove flag | ++s++ |
| Next message | ++f++ |
| Previous message | ++b++ |
| Move to folder… | ++ctrl+shift+m++ |
| Load remote pictures of the open message | ++i++ |
| Show message source | ++ctrl+u++ |
| Print the open message | ++ctrl+p++ |
| Search | ++ctrl+k++ |
| Check the current folder for new mail | ++f5++ |
| Check all accounts | ++shift+f5++ |
| Select all messages | ++ctrl+a++ |

Shortcuts that are a single key, such as ++a++ or ++j++, only act while you are not typing in a field.

## Writing

Only inside a message you are writing.

| Action | Default |
|--------|---------|
| Send the message | ++ctrl+enter++ |
| Save as draft | ++ctrl+s++ |
| Insert text snippet | ++ctrl+semicolon++ |
| Attach files | ++ctrl+shift+a++ |

## Views and tabs

| Action | Default |
|--------|---------|
| Show mail | ++ctrl+1++ |
| Show contacts | ++ctrl+2++ |
| Show filters | ++ctrl+3++ |
| Show developer tools | ++ctrl+4++ |
| Show how Mailfish protects you | ++ctrl+5++ |
| Open settings | ++ctrl+comma++ |
| Toggle sidebar | ++ctrl+shift+b++ |
| Cycle the reading pane position | ++f8++ |
| Close tab | ++ctrl+w++ |
| Next tab | ++ctrl+tab++ |
| Previous tab | ++ctrl+shift+tab++ |

**Show developer tools** needs the [advanced mode](developer.md).

## Program

| Action | Default |
|--------|---------|
| Open command palette | ++ctrl+shift+p++ |
| Lock vault | ++ctrl+shift+l++ |

The command palette reaches every command by name, including those without a shortcut: type a part of a command, a folder, a tag, the name of a contact or words to search for.

## Fixed keys

These always work and cannot be changed.

| Where | Keys |
|-------|------|
| Message list | ++up++ and ++down++ move, ++page-up++ and ++page-down++ move by a page, ++home++ and ++end++ jump to the first and last message. |
| Message list | ++shift++ with the arrow keys extends the selection; ++ctrl++ with a click adds or removes a single message; ++shift++ with a click selects a range. |
| Message list | ++enter++ or a double-click opens the message in a tab of its own. ++esc++ reduces a selection of several messages to one. |
| Dialogs | ++esc++ closes a dialog or a menu. |
| Text snippets | The typed shortcut of a snippet, followed by ++space++, ++enter++ or ++tab++ – see [Writing mail](writing.md#text-snippets). |

## Change a shortcut

1. Open **Settings › Keyboard**.
2. Click **Change** next to an action.
3. Press the new keys. ++esc++ cancels.

<figure class="shot" markdown="span">
  ![Keyboard settings](../screenshots/settings-keyboard.png)
  <figcaption>All shortcuts, grouped like on this page.</figcaption>
</figure>

- If the keys are already used by another action, Mailfish names it and asks whether to use them here instead; the other action is then left without a shortcut. The same keys may be used once for messages and once for writing, because those two never apply at the same moment.
- **Remove the shortcut** leaves an action without keys; it stays reachable from the command palette and the menus.
- **Back to the standard** next to an action restores its default. **Reset all** restores every default. The search field above the list finds an action by name.
- While a dialog is open, shortcuts are paused – except **Lock vault**, which always works.

Shortcuts are stored in `settings.json` and move with the [data folder](../security/data-location.md).
