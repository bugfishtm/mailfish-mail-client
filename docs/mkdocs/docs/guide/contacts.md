---
description: Contacts in Mailfish – address books, groups, favourites, pictures, vCard import and export, duplicates and two-way synchronisation with Nextcloud and other CardDAV servers.
---

# Contacts and Nextcloud

The second symbol in the bar on the left (++ctrl+2++) opens the contacts. They are kept in **address books**, and like everything else they are stored encrypted.

<figure class="shot" markdown="span">
  ![Contacts with address books, groups and an open contact](../screenshots/contacts.png)
  <figcaption>Address books and groups on the left, the people in the middle, the open contact on the right.</figcaption>
</figure>

## Address books

| Kind | Where the contacts live |
|------|-------------------------|
| **On this computer** | Only inside the encrypted data folder of Mailfish. |
| **Nextcloud or CardDAV** | On your server, with an encrypted copy on this computer. Changes travel in both directions – see [Nextcloud and CardDAV](#nextcloud-and-carddav). |

Two address books exist from the start: **Personal**, and **Collected addresses**, which fills by itself with the people you write to. You can switch the collecting off under **Settings › Writing › Remember the addresses I write to**.

**+** above the list of address books offers **On this computer…** and **Nextcloud or CardDAV…**. Right-click an address book for:

| Menu entry | Does |
|------------|------|
| **New contact here** | Opens an empty contact in this address book. |
| **Synchronise now** | Only for address books on a server. |
| **Import vCard file…** / **Export vCard…** | See [Import and export](#import-and-export). |
| **Find duplicates…** | See [Duplicates](#duplicates). |
| **Edit address book…** | Name, colour and the options below. |
| **Remove address book…** | Removes it from Mailfish. Contacts on a server stay on the server. The last address book cannot be removed. |

Every address book has two switches:

| Option | Meaning |
|--------|---------|
| **Offer these addresses when typing recipients** | Whether the people in it are suggested in the composer. |
| **Read-only** | Nothing in it can be changed or deleted from Mailfish. Useful for a shared address book you only want to look things up in. Marking a favourite still works – that is kept on this computer only. |

## People

Click **New contact** above the list. A contact can hold:

<figure class="shot" markdown="span">
  ![Editing a contact](../screenshots/contact-editor.png)
  <figcaption>Only what you fill in is stored.</figcaption>
</figure>

- the name in its parts – title, first, middle and last name, an addition after the name – and how it is **Shown as**, plus a nickname
- **Organisation**, **Department** and **Position**
- any number of **E-mail** addresses, **Phone** numbers, postal **Addresses** and **Web** addresses, each with a kind such as Home, Work or Mobile, or a label of your own
- **Birthday** and **Anniversary** (the year is optional), notes and **Groups**
- a picture (JPEG, PNG, GIF or WebP)

In the open contact, a click on an address starts a message to it; the small buttons next to each line copy the value. The star marks a **favourite** – favourites have their own entry at the top of the list.

The search field above the list looks through names, addresses and numbers.

### Several at once

Select several people with ++ctrl++ or ++shift++ and a click. The panel on the right then offers **Write to all**, **Move or copy…** (into another address book), **Add to group…**, **Export…** and **Delete…**. Contacts of a read-only address book are left alone and counted in the message that follows.

## Groups

A group is a label on a contact, such as *Family* or *Project team*. One person can be in several groups, and groups reach across address books.

- **Add to group…** in the menu of a contact, or the **Groups** field in the editor.
- Right-click a group to **Rename…** it, to **Write to everyone in this group**, to **Export group as vCard…** or to **Remove group…** – removing a group keeps the people.
- In the composer, typing the name of a group offers it as a recipient; choosing it adds every member.

Groups are stored inside the contacts themselves (as vCard categories). That is why Nextcloud shows the same groups.

## Contacts while writing

When you type in **To**, **Cc** or **Bcc**, Mailfish suggests people from every address book that has **Offer these addresses when typing recipients** switched on. Favourites and the people you wrote to often or recently come first. See [Writing mail](writing.md).

In the mail view, senders that are in your address books are treated as known: the [search](search.md) understands `is:known`, and [filter rules](filters.md) can treat known and unknown senders differently. The menu of a sender in an open message adds them to your contacts.

## Nextcloud and CardDAV

Mailfish synchronises address books with the **Contacts** app of a Nextcloud, and with any other server that speaks CardDAV.

<figure class="shot" markdown="span">
  ![Connecting the address books of a Nextcloud](../screenshots/nextcloud.png)
  <figcaption>The address of the Nextcloud is enough – Mailfish finds the address books.</figcaption>
</figure>

1. Open **Contacts**, click **+** above the address books and choose **Nextcloud or CardDAV…**.
2. Enter the **Server address**, for example `https://cloud.example.org`. A complete CardDAV address works as well.
3. Enter **User name** and **Password**.
4. Click **Find address books**, tick the ones you want and save.

!!! tip "Use an app password"
    In Nextcloud, create an app password for Mailfish under **Settings › Security › Devices & sessions** and enter that one. It works with two-factor sign-in and can be revoked on its own, without changing your real password.

The password is stored in the encrypted vault. Address books are only synchronised over HTTPS, and the certificate of the server is checked the same way as for mail servers – see [Security design](../security/design.md#connections-and-certificates).

### How synchronising works

| | |
|---|---|
| **When** | At the interval you choose for the address book – every 5, 15 or 30 minutes, every hour, every 3 hours, once a day or **Only when I ask for it** – and with **Synchronise now** or the button above the list. |
| **What is transferred** | Only what changed since the last time, when the server supports that (Nextcloud does). |
| **Your changes** | A contact you add, change or delete is sent to the server at once. Without a connection it is marked as waiting and sent with the next synchronisation. |
| **Changed on both sides** | If the same contact was changed in Mailfish and on the server since the last synchronisation, the version of the server is kept. The summary after a synchronisation says how often that happened. |
| **Fields Mailfish does not show** | They stay untouched. A contact is never rebuilt from scratch: what another program wrote into it – messenger names, keys, custom fields – survives a change made in Mailfish. |

An address book that could not be synchronised shows a warning sign with the reason; the local copy stays usable in the meantime.

## Import and export

- **Import vCard file…** reads a `.vcf` file with one or many contacts (vCard 2.1, 3.0 and 4.0) into an address book.
- **Export vCard…**, **Export all contacts…** and **Export group as vCard…** write contacts into a `.vcf` file that other programs and phones can read.

An exported file is an ordinary, unencrypted file – it leaves the protection of the vault. Import is limited to vCard files; lists from a spreadsheet (CSV) have to be converted first.

## Duplicates

**Find duplicates…** looks for contacts that share an e-mail address or a name, in one address book or in all of them.

For each set, choose the card to keep and click **Merge** – or **Merge all**. Nothing that was filled in gets lost: e-mail addresses, phone numbers, addresses, groups and notes of all cards are combined into the one that stays.

## Good to know

- Address books, pictures and the copies of synchronised contacts are part of the encrypted data folder. An [encrypted backup](../security/data-location.md#backup) contains them.
- Mailfish has no calendar. Birthdays are shown with the contact; they do not create reminders.
- Removing a synchronised address book from Mailfish deletes nothing on the server.
