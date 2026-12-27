---
description: Make Mailfish your own – themes, your own colours, accent colour, interface size and density, fonts, layout of the mail view, reading and writing options, notifications and shortcuts.
---

# Customization

Nearly everything about how Mailfish looks and behaves can be changed under **Settings** (++ctrl+comma++). Changes apply at once; there is no save button.

## Themes

**Settings › Appearance** shows every theme as a small preview. Click one to use it.

<figure class="shot" markdown="span">
  ![Theme selection in the settings](../screenshots/settings-appearance.png)
  <figcaption>Ten themes are built in.</figcaption>
</figure>

| Theme | Character |
|-------|-----------|
| **Abyss** | Dark blue-grey with a teal accent. The default. |
| **Midnight** | Deep blue with a soft blue accent. |
| **Graphite** | Neutral grey with an amber accent. |
| **Carbon black** | Pure black for OLED screens, green accent. |
| **Nordic** | The cool, muted colours of the Nord palette. |
| **Dracula** | The well-known purple palette. |
| **Solarized dark** | Solarized, dark variant. |
| **Rosewood** | Warm dark tones with a pink accent. |
| **Paper (light)** | A bright theme with a teal accent. |
| **Sand (light)** | A warm, bright theme with an amber accent. |

<figure class="shot" markdown="span">
  ![Mailfish with a light theme](../screenshots/light-theme.png)
  <figcaption>The same window with the theme "Paper (light)".</figcaption>
</figure>

A theme colours the program. Messages keep their own colours – for those, see [Dark reading mode](#reading) below.

## Your own theme

1. Click **New theme**, or **Make a copy to change** on a built-in theme.
2. Give it a name and choose whether it is **Dark** or **Light**.
3. Set the seven colours: **Background**, **Panels and dialogs**, **Title bar and sidebar**, **Borders**, **Text**, **Secondary text** and **Accent**. Every other shade is derived from these, and the preview follows while you change them.
4. Save.

**Export as a file** writes a theme into a small file (`name.mailfish-theme.json`) that **Import…** reads again – on another computer, or from somebody who shares theirs. You can keep up to 50 themes of your own.

## Accent colour

The accent is the colour of buttons, links, selections and the unread marker. **Settings › Appearance › Accent colour** offers nine colours and a field for any colour of your own; **Use the accent of the theme** goes back to what the theme brings along.

## Interface

| Setting | Choices |
|---------|---------|
| **Size** | 80, 90, 100, 110, 125 or 150 % – scales text and controls of the whole window. |
| **Density** | **Comfortable**, or **Compact** to see more messages and folders in the same space. |
| **Font** | The name of a font installed on this computer, for example `Segoe UI`. Empty uses the built-in font (Inter). |
| **Animations** | Short transitions when dialogs open. Off: everything changes at once. |
| **Panel sizes** | Width of the folder list and of the message list. You normally drag the dividers between the panels; here you can set exact values or go back to the standard. |

## Layout of the mail view

**Settings › Reading & layout** arranges the mail view:

- **Reading pane** to the right of the list, below it, or off – then a message opens in a tab of its own. ++f8++ switches between the three.
- **Group conversations** shows messages that answer each other as one entry.
- **Group by date**, **Sender pictures**, the number of **Preview text** lines (none to three) and **Short dates** decide how much each line of the list shows.
- **Folder list** – which sections it shows (**All accounts** with entries of your choice, **Tags**, **Saved searches**) and what the numbers next to accounts and folders count. If you only want to see your accounts, switch the other sections off.

Folders and accounts can be dragged into an order of your own; the symbol with the two sliders above the list shows and hides its sections. See [Folders and tags](folders.md#choose-what-the-list-shows).

++ctrl+shift+b++ hides the folder list when you need the space.

## Reading

| Setting | What it changes |
|---------|-----------------|
| **Text size** | The size of the text in messages, independent of the size of the interface. |
| **Dark reading mode** | With a dark theme, formatted messages are shown with inverted colours instead of a bright white page; pictures keep their colours. |
| **Prefer plain text** | Shows the plain-text version of a message when it has one: no layout, no pictures, nothing hidden. |
| **Fixed-width font for plain text** | Keeps tables and drawings made of characters aligned. |
| **Fold away quoted text** | Folds the earlier messages quoted in a reply. |
| **Mark as read automatically** | After how many seconds an opened message counts as read – or never. |

## Writing

**Settings › Writing** sets the format of new messages (formatted or plain text), font and text size of the editor, where the cursor starts in a reply, whether forwarded messages are put into the text or attached, the [time to undo sending](writing.md#sending-and-undo), and the questions Mailfish asks before sending.

[Signatures](writing.md#signatures) and [text snippets](writing.md#text-snippets) have their own pages in the settings, and so have the [tags](folders.md#tags): name and colour of each tag are yours to choose.

## Notifications

**Settings › Notifications** decides whether new mail shows a Windows notification, whether only the inbox counts, and whether the taskbar icon gets a red dot while there are unread messages. The icon in the **notification area** next to the clock, and whether Mailfish keeps running there when you close the window, is set under **Settings › General**.

A notification shows **nothing** about the message by default – only that mail arrived. You can let it show the sender, or sender and subject; keep in mind that notifications are visible on a locked screen and in the notification centre of Windows.

## Shortcuts

Every shortcut can be changed under **Settings › Keyboard** – see [Keyboard shortcuts](shortcuts.md).

## Per account

Each account has its own colour, identities, signature, folders for sent mail, drafts, trash, junk and archive, the interval for checking mail and how much mail is kept for offline reading. See [Accounts](accounts.md).

## Where the settings are stored

All of the above is stored in `settings.json` in the [data folder](../security/data-location.md). The file is readable text and contains no addresses, server names or passwords – accounts, signatures, snippets, tags and filter rules are in the encrypted vault.

**Settings › General › Reset all settings** puts every option back to its standard value. Accounts and everything else in the vault are not touched.
