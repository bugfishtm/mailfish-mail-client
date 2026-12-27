# Mailfish

> ⚠️ The master password cannot be recovered: without it, the accounts, messages and contacts Mailfish keeps on this computer cannot be read. Only use mail accounts you own or are authorized to use. Always comply with local laws.

## 🔍 Introduction

> [!TIP]
> Mailfish is a young project. Users are welcome to create issues or feature requests, which will be reviewed and responded to within 1–3 weeks.

A modern, security-focused mail and contacts client for Windows that works with any IMAP server and keeps accounts, passwords, messages and the whole cache in an encrypted vault behind a master password.

![Image](./_screenshots/mail.png)

## ✨ Features

- Encrypted vault for accounts, passwords, signatures, text snippets, filter rules and tags (AES-256-GCM, key derived from the master password with Argon2id)
- Everything else is encrypted as well: cached messages, attachments, contacts, drafts and what the junk filter learned – including the file names on disk
- You choose where the data is stored: any folder, another drive or a USB stick, plus a portable mode
- Automatic locking when idle, when Windows locks or sleeps, or when the window is minimised
- Messages are shown in a sandbox: the HTML is cleaned first, then drawn in a separate process without scripts and without network access
- Pictures from the web stay blocked until you allow them and are then fetched without cookies or referrer; tracking pixels are removed, links are checked, SPF, DKIM and DMARC results are shown
- A page inside the program explains the sandbox, what it can and cannot do, and shows it at work on a hostile test message
- Several IMAP accounts with combined folders, push (IDLE), offline reading, conversations and tags; messages can be moved between accounts
- Folder list of your own: nested folders, any order by drag and drop, unread and read numbers per account, sections that can be hidden
- Import from Thunderbird: accounts, signatures, address books, tags and message filters (passwords stay where they are)
- Recognises what each IMAP server supports (IDLE, CONDSTORE, MOVE, SPECIAL-USE, UIDPLUS, QUOTA) and works around what is missing
- Search with a small query language, filter chips, saved searches and search on the server
- Composer with formatted and plain text, identities, signatures, text snippets with placeholders and typed shortcuts, undo send and recovered drafts
- Filters and spam protection: an assistant that turns a moved message into a rule, a rule editor with nested conditions, spam points, a learning filter, block and allow lists, 16 templates, an explanation for every decision and export as Sieve
- Contacts with address books, groups, photos, vCard import and export, duplicate search and two-way synchronisation with Nextcloud (CardDAV)
- Advanced mode for developers: server report, protocol log, raw IMAP and SMTP console, DNS check and message analysis
- Ten themes, your own themes, accent colours, layouts, fonts, interface scale, a command palette and freely assignable shortcuts
- Icon in the notification area, on request with Mailfish running on when the window is closed
- No telemetry, no update checks, no account: Mailfish only talks to your mail servers and the address-book servers you set up

## 🖱️ Usage Information

- Download mailfish-VERSION-setup.exe from _releases/_executable and run it. The installer asks for the folder and whether to install for you or for all users.
- Alternatively unpack mailfish-VERSION-portable.7z to any folder or USB stick. The portable version keeps its data next to the program.
- Start Mailfish and choose a master password. It encrypts everything Mailfish stores and cannot be recovered.
- Add a mail account with name, address and password. Mailfish finds the servers and tests reading and sending before it saves anything.
- Write a message with Ctrl+N, search with Ctrl+K and open the command palette with Ctrl+Shift+P.
- The full documentation with guides and tutorials is in the docs folder and at [https://bugfishtm.github.io/mailfish-mail-client/](https://bugfishtm.github.io/mailfish-mail-client/).
- To build Mailfish yourself, see the README.md in the _source folder.

## ❓ Support Channels

If you encounter any issues or have questions while using this software, feel free to contact us:

- **GitHub Issues** is the main platform for reporting bugs, asking questions, or submitting feature requests: [https://github.com/bugfishtm/mailfish-mail-client/issues](https://github.com/bugfishtm/mailfish-mail-client/issues)
- **Discord Community** is available for live discussions, support, and connecting with other users: [Join us on Discord](https://discord.com/invite/xCj7AEMmye)  
- **Email support** is recommended only for urgent security-related issues: [security@bugfish.eu](mailto:security@bugfish.eu)
- **Documentation** with guides and tutorials, at [https://bugfishtm.github.io/mailfish-mail-client/](https://bugfishtm.github.io/mailfish-mail-client/).

## 📢 Spread the Word

Help us grow by sharing this project with others! You can:  

* **Tweet about it** – Share your thoughts on [Twitter/X](https://twitter.com) and link us!  
* **Post on LinkedIn** – Let your professional network know about this project on [LinkedIn](https://www.linkedin.com).  
* **Share on Reddit** – Talk about it in relevant subreddits like [r/programming](https://www.reddit.com/r/programming/) or [r/opensource](https://www.reddit.com/r/opensource/).  
* **Tell Your Community** – Spread the word in Discord servers, Slack groups, and forums.  

## 📁 Repository Structure 

This table provides an overview of key files and folders related to the repository. Click on the links to access each file for more detailed information. If certain folders are missing from the repository, they are irrelevant to this project.

|Document Type|Description|
|----|-----|
| .github | Folder with github setup files. |
| [.github/CODE_OF_CONDUCT.md](./.github/CODE_OF_CONDUCT.md) | The community guidelines. |
| _changelogs | Folder for changelogs. |
| _images | Folder for project images. |
| _licenses | Folder for 3rd party licenses. |
| _releases | Folder for releases. |
| _screenshots | Folder with project screenshots. |
| _source | Folder with the source code. |
| .gitattributes | Repository setting file. Only for development purposes. |
| .gitignore | Repository ignore file. Only for development purposes. |
| docs | Folder for Github Pages Documentation. |
| README.md | Readme of this project. You are currently looking at this file. |
| github_reset.bat | File to reset this repository. Only for development purposes. |
| github_update.bat | File to update this repository. Only for development purposes. |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Information for contributors. | 
| [CHANGELOG.md](CHANGELOG.md) | Information about changelogs. | 
| [SECURITY.md](SECURITY.md) | How to handle security issues. |
| [LICENSE.md](LICENSE.md) | License of this project. |

## 📑 Changelog Information

Refer to the `_changelogs` folder for detailed insights into the changes made across different versions. The changelogs are available in **HTML format** within this folder, providing a structured record of updates, modifications, and improvements over time. Additionally, **GitHub Releases** follow the same structure and also include these changelogs for easy reference.

## 🤝 Community Guidelines

We’re on a mission to create groundbreaking solutions, pushing the boundaries of technology. By being here, you’re an integral part of that journey. 

**Positive Guidelines:**
- Be kind, empathetic, and respectful in all interactions.
- Engage thoughtfully, offering constructive, solution-oriented feedback.
- Foster an environment of collaboration, support, and mutual respect.

**Unacceptable Behavior:**
- Harassment, hate speech, or offensive language.
- Personal attacks, discrimination, or any form of bullying.
- Sharing private or sensitive information without explicit consent.

Let’s collaborate, inspire one another, and build something extraordinary together!

## 🛡️ Warranty and Security

I take security seriously and appreciate responsible disclosure. If you discover a vulnerability, please follow these steps:

- **Do not** report it via public GitHub issues or discussions. Instead, please contact the [security@bugfish.eu](mailto:security@bugfish.eu) email address directly.   
- Provide as much detail as possible, including a description of the issue, steps to reproduce it, and its potential impact.  

I aim to acknowledge reports within **2–4 weeks** and will update you on our progress once the issue is verified and addressed.

This software is provided as-is, without any guarantees of security, reliability, or fitness for any particular purpose. We do not take responsibility for any damage, data loss, security breaches, or other issues that may arise from using this software. By using this software, you agree that We are not liable for any direct, indirect, incidental, or consequential damages. Use it at your own risk.

What Mailfish does not protect against, and what this version does not do:

- While Mailfish is unlocked, malware running under the same Windows user can read its memory. The encryption protects the data at rest.
- Opening an attachment in another program writes a decrypted temporary file. It is removed when the vault locks.
- Loading remote pictures hides cookies, referrer and mail program, but not the IP address. Addresses of the local network are never fetched.
- settings.json (appearance, window size, options – no mail data) is not encrypted.
- Replacing the cache key throws the cached mail away and fetches it again. Contacts, the learning filter, the outbox and the window state are kept.
- A backup contains the vault, the settings, contacts, the learning filter and the outbox, not the cached mail.
- No OAuth2 sign-in (use app passwords), no PGP or S/MIME, no POP3, no calendar. Windows is the tested platform.
- Spell checking uses the dictionaries of Windows and downloads nothing. The provider database lookup during account set-up is opt-in and sends only the domain.

## 📜 License Information

The license for this software can be found in the [LICENSE.md](LICENSE.md) file. Third-party licenses are located in the ./_licenses folder. The software may also include additional licensed software or libraries.

🐟 Bugfish 