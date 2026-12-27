---
description: Where Mailfish stores its data, how to move the data folder to another drive or a USB stick, backups and restoring, portable mode, and how to set the folder with a command-line switch.
---

# Data location

Mailfish keeps everything in one folder, the **data folder**. You decide where it is.

| In the data folder | Contains |
|--------------------|----------|
| `vault.mailfish` | The encrypted vault: accounts, passwords, signatures, snippets, filter rules, tags and the key of the store. |
| `vault.mailfish.bak` | The previous version of the vault file, renewed once per session. Encrypted like the vault. |
| `store\` | The encrypted store: copies of your messages, contacts, junk filter data, unsent messages. File and folder names are meaningless hashes. |
| `settings.json` | Appearance, layout, shortcuts and options. Readable, contains no mail data. |

After a normal installation the data folder is `%APPDATA%\Mailfish\data`. **Settings › Storage** shows the folder in use and why it is used.

What each part holds and how it is encrypted is described in [Vault and master password](vault.md).

## Move the data

1. Open **Settings › Storage** and click **Change location…**.
2. Enter the **New location** or pick it with **Browse…**. A folder that does not exist yet is created.
3. Choose what should happen:

    | Choice | What happens |
    |--------|--------------|
    | **Move my vault and settings there** | Vault, settings and the encrypted store are copied and verified before Mailfish switches over. Tick **Delete the files in the old folder afterwards** to leave nothing behind. The vault has to be unlocked for this. |
    | **Start with a new, empty vault there** | The current vault stays untouched in its folder. After the restart you choose a master password for the new one. |
    | *The folder already contains a vault* | Mailfish opens that vault. Nothing is copied or overwritten. |

4. Mailfish restarts and uses the new folder.

The same dialog is reachable on the welcome screen before the first vault is created (**Change…**).

Mailfish remembers the chosen folder in `%APPDATA%\Mailfish\location.json`. That small file contains nothing but the path.

## Good places

| Place | Good for |
|-------|----------|
| The default folder | Most people. It is inside your Windows profile and not readable by other users of the computer. |
| An encrypted volume (BitLocker, VeraCrypt) | A second lock in front of the vault. Mailfish only starts with the volume open. |
| A USB stick | Carrying mail accounts between computers – see [Portable mode](#portable-mode). |
| A folder of a file-sync service | Possible, but not recommended: the store consists of many small files that change constantly, and two computers must never use the folder at the same time. Use the [backup](#backup) for copies instead. |

## Backup

**Settings › Storage › Save an encrypted backup** asks for a folder and writes `mailfish-backup-DATE` into it.

| In the backup | Not in the backup |
|---------------|-------------------|
| The vault – accounts, passwords, signatures, snippets, filter rules, tags | The cached mail. It is on your mail server and is downloaded again. |
| The settings | |
| Your contacts with their pictures | |
| What the junk filter learned | |
| Unsent messages and the state of the window | |

The backup is exactly as protected as the original and opens with the same master password.

**Restoring:** a backup is a complete, smaller data folder. Click **Change location…**, choose the backup folder (or a copy of it – Mailfish will work in that folder from then on) and confirm. Mailfish opens the vault it finds there and fetches the mail again.

!!! tip "Copy by hand"
    You can also copy the whole data folder yourself while Mailfish is closed. That copy includes the cached mail.

## Portable mode

The portable archive `mailfish-VERSION-portable.7z` is set up for this already. For any other copy of the program:

1. Create an empty folder named `mailfish-data` next to `Mailfish.exe`. An empty file named `portable.txt` next to the program has the same effect.
2. Start Mailfish.

Mailfish then keeps everything in `mailfish-data` next to the program – vault, store, settings, and the working files of the built-in browser engine. Nothing is written to the Windows profile, and **Change location…** is switched off, because the location is fixed.

!!! note "On a foreign computer"
    The data on the stick is encrypted, but while Mailfish is unlocked the computer it runs on can read everything you can. Only unlock on computers you trust.

## Set the folder from outside

For a shortcut, a script or a test, the data folder can be given when starting:

=== "Command line"

    ```powershell
    & "$env:LOCALAPPDATA\Programs\Mailfish\Mailfish.exe" --data-dir="D:\Secure\mailfish"
    ```

=== "Environment variable"

    ```powershell
    $env:MAILFISH_DATA_DIR = "D:\Secure\mailfish"
    & "$env:LOCALAPPDATA\Programs\Mailfish\Mailfish.exe"
    ```

A folder set this way cannot be changed in the settings while it applies.

## Order of precedence

Mailfish uses the first of these that applies:

1. `--data-dir=…` on the command line, or the environment variable `MAILFISH_DATA_DIR`
2. Portable mode: a folder `mailfish-data` or a file `portable.txt` next to the program
3. The folder you chose in the settings
4. The default, `%APPDATA%\Mailfish\data`

## What else is written

| Place | What | Contains mail data |
|-------|------|--------------------|
| `%APPDATA%\Mailfish\location.json` | The path of the data folder, if you changed it. | No |
| `%APPDATA%\Mailfish\runtime` | Working files of the built-in browser engine. In portable mode and with `--data-dir` this folder is `runtime` inside the data folder. | No – the views of messages are served from memory and are not cached there |
| `%TEMP%\mailfish-…` | Decrypted copies of attachments you opened with another program. Deleted when the vault locks and when Mailfish closes. | Yes, for as long as they exist |
| Wherever you save | Attachments, exported messages, vCards, reports, a saved protocol log. | Yes – these are ordinary files |

Mailfish writes no log files and nothing to the Windows registry. The installer adds the usual entries for the Start menu and for uninstalling.
