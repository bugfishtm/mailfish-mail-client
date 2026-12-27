---
description: Download the Mailfish installer, the portable version or the source code.
---

# Download

Here, you can easily access the latest version of the software, including all relevant files and resources.

-----------------

## Installer and portable version

The program files of every release are in the folder `_releases/_executable` of the repository.

| File | What it is |
|------|------------|
| `mailfish-VERSION-setup.exe` | The installer. Recommended for most people. |
| `mailfish-VERSION-portable.7z` | The portable version: unpack it anywhere, for example onto a USB stick. |
| `mailfish-VERSION-sha256.txt` | SHA-256 checksums of the two files above. |

[Release files](https://github.com/bugfishtm/mailfish-mail-client/tree/main/_releases/_executable){.md-button .md-button--primary}

The installer is not code-signed, so compare the checksum after downloading. In PowerShell:

```powershell
Get-FileHash .\mailfish-1.1.0-setup.exe -Algorithm SHA256
```

The value has to match the line for that file in `mailfish-VERSION-sha256.txt`. Continue with the [installation](installation.md).

-----------------

You can explore the complete codebase, documentation, and all the associated files in the GitHub repository. By clicking the link below, you'll be directed to the repository where you can review the project's source code, contribute to its development, report issues, and more.

[GitHub](https://github.com/bugfishtm/mailfish-mail-client){.md-button}

-----------------

To download the latest version of the project, simply click the link below. This will allow you to get the most up-to-date version of the repository, including all files and resources in a zip format.

[Download](https://github.com/bugfishtm/mailfish-mail-client/archive/refs/heads/main.zip){.md-button}

-----------------

## Source code

The source of each release is archived as `_releases/_source/VERSION.zip`; the current state is in the folder `_source`. [Build from source](developers/build.md) explains how to turn it into a program.
