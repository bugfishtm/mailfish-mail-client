---
description: Solutions for common problems with Mailfish – connection errors, rejected logins, certificate warnings, missing pictures, sending problems, filters, contact synchronisation and a lost master password.
---

# Troubleshooting

Where a message is quoted, it is quoted the way Mailfish shows it. The status bar and **Settings › Accounts** show the state of each account – an account that needs attention names the reason there.

## Connecting

??? question "The server name … could not be found"
    The name of the mail server does not exist, or your computer cannot look it up.

    - Check the spelling of **Server** in the account. Providers often use names such as `imap.example.org` and `smtp.example.org`.
    - Check that the computer is online.
    - In the account wizard, **Enter the settings by hand** lets you type the names your provider gives you.

??? question "… refused the connection on port …"
    The server answered, but nothing accepts connections on that port.

    - Incoming mail normally uses port 993 (TLS) or 143 (STARTTLS), outgoing mail 465 (TLS) or 587 (STARTTLS).
    - Some networks – hotels, companies – block mail ports. Try another network.

??? question "… did not answer in time"
    No answer came back at all.

    - The address may be wrong, or the server is down.
    - A firewall between you and the server drops the packets.
    - Mailfish connects directly and does not use a proxy configured in Windows. In a network that only allows connections through a proxy, mail servers cannot be reached.

??? question "… does not speak TLS on this port"
    The **Encryption** setting does not fit the port. Use **TLS** for ports 993 and 465, **STARTTLS** for 143 and 587.

??? question "… does not offer STARTTLS on port …. Mailfish does not continue without encryption."
    The account is set to STARTTLS, but the server did not offer the upgrade. Mailfish stops here on purpose: continuing would send your password unprotected, and an attacker between you and the server can provoke exactly this situation.

    - Switch the account to **TLS** with port 993 (incoming) or 465 (outgoing) if your provider offers it.
    - If this appears suddenly with a server that worked before, be careful – especially in a public network.

??? question "… only offers TLS versions that are older than the minimum"
    The server only speaks TLS 1.0 or 1.1, which are considered broken, or you set **Settings › Security › Oldest TLS version accepted** to **TLS 1.3 only** and the server does not offer it. Mailfish does not connect with less than TLS 1.2.

??? question "The account keeps showing 'connecting' or loses the connection"
    - Right-click the account and choose **Disconnect**, then **Connect**.
    - Some servers limit the number of connections per mailbox. Close other mail programs that use the same mailbox to check.
    - In [advanced mode](guide/developer.md), the **Protocol log** shows what the server said before it closed the connection.

## Logging in

??? question "The server did not accept the user name or password"
    - Check the **User name**: many providers expect the complete e-mail address, some only the part before the `@`.
    - With two-factor sign-in at your provider, your normal password does not work in mail programs. Create an **app password** in the security settings of the provider and use that.
    - Some providers require IMAP access to be switched on in their web interface first.
    - Type the password again in the account (**Settings › Accounts**); an old one may be saved.

??? question "My provider only offers 'Sign in with Google / Microsoft'"
    Sign-in through a browser window (OAuth2) is not supported in this version. Use an app password where the provider offers one. Where a provider has switched off password logins completely, Mailfish cannot be used with that mailbox.

??? question "Reading works, but sending asks for a password or fails"
    The outgoing server may want a different login. Open the account, go to **Servers** and untick **Log in with the same user name and password as for incoming mail**, then enter what your provider names for sending. **Test both connections** checks it.

## Certificates

??? question "The certificate is self-signed / has expired / was issued for a different server name"
    Mailfish could not verify who is on the other end and stopped before sending anything.

    - With a provider, this should not happen. Check the server name first: a certificate for `mail.example.org` does not fit a server you entered as `example.org`.
    - With a server of your own, compare the **SHA-256 fingerprint** shown in the dialog with the one of your server, then choose **Trust this certificate**.
    - **Connect once** accepts it until the vault locks.

??? question "It is not the certificate you trusted earlier for this server"
    You pinned a certificate for this server, and the server now presents a different one. Either the administrator renewed it – or somebody is intercepting the connection.

    Ask the administrator for the new fingerprint and compare. Only then choose **Replace the trusted certificate**.

??? question "The certificate was issued by an authority that is not trusted"
    - In a company with its own certificate authority, **Settings › Security › Trust the certificate authorities installed in Windows** has to be on.
    - Some security programs open encrypted connections to scan mail and present their own certificate. Mailfish reports that as what it is: somebody in the middle. Switch off mail scanning in that program or trust its certificate knowingly.

## Reading

??? question "Pictures are missing in a message"
    Pictures that would be fetched from the internet are held back, because fetching them tells the sender that you opened the mail. Press ++i++ or click **Load pictures**; **Always…** remembers it for the sender. See [Reading mail](guide/reading.md#pictures-from-the-web).

    If a picture stays empty after loading: the address may no longer exist, it may not be a picture, or it points into your own network, which Mailfish never fetches from.

??? question "A message looks different than in the web mailer"
    Mailfish removes scripts, forms, external style sheets and fonts before it shows a message. Most mail looks the same without them; some elaborate newsletters lose part of their layout. The plain-text view and the **Source** view are always available.

??? question "A message has a dark background that makes it hard to read – or a glaring white one"
    **Settings › Reading & layout › Dark reading mode** inverts the colours of formatted messages when a dark theme is active. Switch it on or off, whichever reads better.

??? question "An attachment cannot be opened, only saved"
    Files that can run code – programs, scripts, shortcuts, disk images, web pages, Office files with macros – are never opened directly. Save the file first if you are sure about it.

??? question "A link does not open"
    Only web links and mail links are opened. Links with other schemes are ignored on purpose. Right-click the link and choose **Copy link address** to see where it leads.

??? question "Older mail is not there without a connection"
    Mailfish downloads in advance what the account says under **Synchronisation › Keep for reading without a connection** – the last 30 days by default. Older messages show in the list and are fetched when you open them, which needs a connection.

??? question "New mail arrives late"
    - Only the inbox is watched with push. Other folders are checked at the interval of the account (10 minutes by default).
    - If the server has no IDLE support, the inbox is checked at that interval as well. The [server report](guide/developer.md#server-report) tells you.
    - A locked Mailfish fetches nothing.

## Writing and sending

??? question "The server answered: … (the message is refused)"
    The text after the colon comes from your mail server. Common reasons: the sender address does not belong to the account you are sending with, the message is too large, or the provider limits how many messages you may send.

??? question "… is too large to be sent by e-mail"
    Mail servers accept limited sizes, often 20 to 50 MB, and attachments grow by a third when they are sent. Share large files with a link instead. The [server report](guide/developer.md#server-report) shows the limit of your server.

??? question "A sent message is twice in the Sent folder"
    Your provider files sent mail by itself. Switch off **Keep a copy of sent messages in the Sent folder** in the account.

??? question "Sent mail, drafts or deleted mail end up in the wrong folder"
    The server did not say which folder is which, and the names were not recognised. Choose the folders for **Sent**, **Drafts**, **Archive**, **Junk** and **Trash** in the account under **Folders**.

??? question "Typing a snippet shortcut does nothing"
    - The shortcut is replaced when it is followed by a space, ++enter++ or ++tab++.
    - **Settings › Writing › Insert snippets by typing their shortcut** has to be on.
    - Check the shortcut of the snippet under **Settings › Text snippets**. It is compared exactly as written, capital letters included, and has to stand at the beginning or after a space.

??? question "The spell checker does not underline anything"
    Mailfish uses the dictionaries of Windows and downloads none itself. Add the language under **Time & language › Language & region** in the Windows settings, and check **Settings › Writing › Check spelling**.

## Filters and junk

??? question "A good message was treated as junk"
    Right-click it and choose **Why was this message filtered?** to see which rules gave points. Then click **Not junk**, and either lower the points of that rule or put the sender on the allow list. See [Filters and spam protection](guide/filters.md#why-was-this-message-filtered).

??? question "A rule does not catch a message"
    - Rules are applied from top to bottom; a rule with **Stop** above yours ends the filtering.
    - Rules run on new mail in the inbox. For other folders and older mail use **Run on a folder now…**.
    - Check **Applies to**: the rule may be limited to another account.
    - Open the rule and use **Test while I edit** on the folder with that message.

??? question "Mail was not filtered while the computer was off"
    The rules run inside Mailfish. They do not run while it is closed or locked; mail that arrived meanwhile is filtered when Mailfish sees it next. For rules that work all the time, [export them as Sieve](guide/filters.md#export-as-sieve) and install them at your provider.

??? question "No rule is offered when I move a message"
    - The [filter assistant](guide/filters.md#the-filter-assistant) may be switched off: **Settings › General › After I move messages into a folder**.
    - It is quiet when a rule already files such mail into this folder, and for special folders such as Trash and Junk.

??? question "The learning filter has no opinion"
    It needs at least 10 junk and 10 good messages. The page **Spam protection** shows how many it has.

## Contacts

??? question "No address books were found at this address"
    - Enter the address of the Nextcloud itself, for example `https://cloud.example.org`.
    - If the Nextcloud is installed in a subfolder, enter its DAV address: `https://example.org/nextcloud/remote.php/dav/`.
    - For other servers, enter the complete CardDAV address the provider names.

??? question "The server did not accept the user name or password (Nextcloud)"
    With two-factor sign-in enabled, Nextcloud needs an app password: **Settings › Security › Devices & sessions** in Nextcloud.

??? question "A change I made was replaced by the version of the server"
    The same contact was changed in Mailfish and on the server since the last synchronisation. In that case the server wins. Synchronise before editing when a contact is also maintained elsewhere, or choose a shorter interval for the address book.

??? question "A contact cannot be changed"
    The address book is marked **Read-only** in Mailfish, or the server does not allow you to write to it (a shared address book). Marking a favourite still works.

## Display

??? question "Everything is too small or too large"
    **Settings › Appearance › Size** scales the whole window. The text of messages has its own size under **Settings › Reading & layout › Text size**.

??? question "A panel became too narrow or disappeared"
    ++ctrl+shift+b++ shows the folder list again. **Settings › Appearance › Panel sizes** sets the panels back to their standard sizes.

??? question "A section of the folder list is missing"
    It was hidden. Click the symbol with the two sliders above the list and switch the section on again, or use **Settings › Reading & layout › Folder list**.

??? question "I closed the window, but Mailfish is still running"
    **Settings › General › Keep running when the window is closed** is switched on. The icon next to the clock – perhaps behind the small arrow there – brings the window back; **Quit Mailfish** in its menu ends the program.

??? question "A shortcut does not work"
    - Single keys such as ++a++ or ++j++ only act while you are not typing in a field.
    - While a dialog is open, shortcuts are paused.
    - Another program may have reserved the keys for the whole system. Choose different keys under **Settings › Keyboard**.

## Import from Thunderbird

??? question "Thunderbird is not found"
    Mailfish looks where Thunderbird keeps its profiles in Windows. For a portable Thunderbird or a backup, click **Choose a folder…** and pick the folder that contains `prefs.js`.

??? question "An imported account does not connect"
    - Enter the password once; passwords are not imported.
    - If Thunderbird signed in through a browser window, the account needs an **app password** from your provider.
    - If Thunderbird used no encryption, Mailfish tries STARTTLS and refuses to go on without it. Ask your provider for the encrypted settings.

??? question "An imported rule is switched off"
    It was switched off in Thunderbird, or it uses something Mailfish has no counterpart for. The note in the rule says what is missing; complete the rule, then switch it on.

??? question "Messages from Local Folders are missing"
    They exist only on your computer, not on a mail server. Copy them in Thunderbird into a folder of an IMAP account; then they appear in Mailfish.

## Vault and start

??? question "I forgot the master password"
    It cannot be recovered or reset. What is stored only on this computer – saved passwords, signatures, snippets, filter rules, local address books – is lost; your mail is still on the mail server. To start over, see [Vault and master password](security/vault.md#if-you-forget-the-master-password).

??? question "Mailfish starts with the welcome screen although I already had a vault"
    Mailfish is looking in a different data folder. The line at the bottom of the welcome screen shows which one; **Change…** lets you point it at the folder that contains `vault.mailfish`. This happens after moving the data by hand, when a portable copy is started from another place, or when a shortcut with `--data-dir` is used. See [Data location](security/data-location.md#order-of-precedence).

??? question "The vault was created by a newer version of Mailfish"
    An older program cannot read a vault that a newer version wrote. Install the newer version again.

??? question "The vault file could not be read / the vault contents are damaged"
    The file `vault.mailfish` is incomplete or was changed. Close Mailfish, keep a copy of the damaged file, then rename `vault.mailfish.bak` in the data folder to `vault.mailfish` – it holds the previous version – or restore the folder from a [backup](security/data-location.md#backup).

??? question "Unlocking takes very long"
    The protection level **Maximum** needs 1 GiB of free memory and a few seconds for every unlock. Change the level under **Settings › Security › Protection against guessing**.

??? question "After unlocking, the mail has to load again"
    The copies of your mail are kept, encrypted, and are there at once. If they were removed – with **Clear local copies**, with a new cache key or by restoring a backup – Mailfish fetches the messages from the server again.

??? question "Windows shows 'Windows protected your PC' when installing"
    The installer is not code-signed. Compare its SHA-256 checksum with the published one ([Download](download.md)), then choose **More info** and **Run anyway**.

## Still stuck

Open an issue at [GitHub Issues](https://github.com/bugfishtm/mailfish-mail-client/issues) with the version of Mailfish (**Settings › About Mailfish**), what you did, what you expected and the exact message. In [advanced mode](guide/developer.md), the server report and the protocol log help a lot – but look through them first and remove addresses, server names and subjects you do not want to publish. They never contain passwords. See also [Support](support.md).
