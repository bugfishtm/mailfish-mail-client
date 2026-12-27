---
description: Install Mailfish with the installer, use the portable version, update it or remove it again.
---

# Installation

- Download mailfish-VERSION-setup.exe from _releases/_executable and run it.
- Choose whether to install for you or for all users, and the folder.
- Start Mailfish from the Start menu or the desktop shortcut.
- Choose a master password, add a mail account and use the application.

The rest of this page has the details.

-----------------

## Requirements

- Windows 10 or Windows 11, 64 bit
- About 300 MB of disk space for the program; the encrypted copies of your mail come on top
- A mail account on a server that speaks IMAP (for reading) and SMTP (for sending)
- No administrator rights when you install only for yourself

## Installer

1. Run `mailfish-VERSION-setup.exe`.
2. Accept the licence (GNU General Public License, version 3).
3. Choose who the installation is for: only you, or everyone who uses the computer. Installing for everyone asks for administrator rights.
4. Choose the folder. For a single user the suggestion is `%LOCALAPPDATA%\Programs\Mailfish`.
5. Click **Install**.

The installer creates a Start menu entry and a desktop shortcut and registers Mailfish under **Installed apps**.

!!! note "Windows SmartScreen"
    The installer is not code-signed. The first time you run it, Windows may show "Windows protected your PC". Compare the [checksum](download.md) first; then choose **More info** and **Run anyway**.

### Without questions

The installer accepts `/S` for a silent installation with the default choices (only for you, default folder):

```powershell
.\mailfish-1.1.0-setup.exe /S
```

## Portable version

1. Unpack `mailfish-VERSION-portable.7z` to any folder or onto a USB stick. Windows 11 opens `.7z` archives in Explorer; on Windows 10 use [7-Zip](https://www.7-zip.org).
2. Start `Mailfish.exe` in the unpacked folder.

As long as the file `portable.txt` is next to `Mailfish.exe`, Mailfish keeps the vault, the encrypted store and the settings in a folder named `mailfish-data` beside the program and writes nothing to the Windows user profile. See [Data location](security/data-location.md).

## First start

Mailfish asks for a master password and creates the encrypted vault. [First start](guide/first-start.md) describes the choices, [Accounts](guide/accounts.md) how to add your mailbox.

## Updating

Run the installer of the newer version. It replaces the program files. The vault, the encrypted store and the settings are not part of the program folder and stay as they are. If Mailfish is running – also hidden in the notification area next to the clock – quit it first.

For the portable version, unpack the new archive and move your `mailfish-data` folder into it.

Mailfish never checks for updates by itself and never downloads anything.

## Removing

Use **Installed apps** in the Windows settings, or run `Uninstall Mailfish.exe` in the program folder.

Removing the program does **not** delete your data. The vault, the encrypted store and the settings stay in their folder, by default `%APPDATA%\Mailfish\data`. Delete the folder `%APPDATA%\Mailfish` yourself if you no longer need it. Your mail is not affected by that: it stays on the mail server. Contacts in an address book **on this computer** exist only in that folder – [export them](guide/contacts.md#import-and-export) first.
