/*
 * Mailfish – the settings: navigation, and the pages for reading, writing, notifications,
 * general behaviour and the program itself. The larger pages live in the Settings*.tsx files.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import '../styles/settings.css';
import { AtSign, Bell, BookOpen, Check, Code2, ExternalLink, FileText, HardDrive, Info, Keyboard, Lock, Palette, PenLine, RotateCcw, Scale, Shield, Signature, SlidersHorizontal, Tag } from 'lucide-react';
import { Fragment, type ReactNode } from 'react';
import type { Settings, SortKey, UnifiedRow } from '../../shared/types';
import { rpc } from '../api';
import { confirmDialog, showText } from '../dialogs';
import { app, useApp } from '../store';
import { applyTheme } from '../theme';
import { cx } from '../util';
import { AccountsSettings } from './SettingsAccounts';
import { AppearanceSettings, LazyText } from './SettingsAppearance';
import { SignaturesSettings, SnippetsSettings, TagsSettings } from './SettingsContent';
import { KeyboardSettings } from './SettingsKeyboard';
import { LinkButton, goTo, guard } from './SettingsParts';
import { PrivacySettings, SecuritySettings, StorageSettings } from './SettingsSecurity';
import { ASSISTANT_MODES } from './FilterAssistant';
import { UNIFIED } from './Sidebar';
import { Button, Checkbox, Logo, Notice, NumberInput, Row, Section, Segmented, Select, Toggle } from './ui';

/* ------------------------------------------------------------------ */
/* Reading & layout                                                     */
/* ------------------------------------------------------------------ */

const PANE_TEXT: Record<Settings['layout']['readingPane'], string> = {
  right: 'The open message is shown to the right of the list.',
  bottom: 'The open message is shown below the list.',
  off: 'Only the list is shown. A double-click opens a message in its own tab.',
};

const ORDER_LABELS: Record<SortKey, [string, string]> = {
  date: ['Newest first', 'Oldest first'],
  from: ['Z to A', 'A to Z'],
  subject: ['Z to A', 'A to Z'],
  size: ['Largest first', 'Smallest first'],
};

function ReadingSettings() {
  const layout = useApp((s) => s.settings.layout);
  const reading = useApp((s) => s.settings.reading);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const update = useApp((s) => s.updateSettings);
  const order = ORDER_LABELS[layout.sort] ?? ORDER_LABELS.date;
  return (
    <>
      <Section title="Message list">
        <Row title="Reading pane" description={PANE_TEXT[layout.readingPane]}>
          <Segmented
            value={layout.readingPane}
            onChange={(readingPane) => update({ layout: { readingPane } })}
            options={[
              { value: 'right', label: 'Right' },
              { value: 'bottom', label: 'Below' },
              { value: 'off', label: 'Off' },
            ]}
          />
        </Row>
        <Row title="Group conversations" description="Messages that answer each other are shown as one entry.">
          <Toggle checked={layout.conversations} onChange={(conversations) => update({ layout: { conversations } })} />
        </Row>
        <Row title="Group by date" description="Headings such as “Today” and “Yesterday” in the list. Applies while the list is sorted by date.">
          <Toggle checked={layout.groupByDate} onChange={(groupByDate) => update({ layout: { groupByDate } })} />
        </Row>
        <Row title="Sender pictures" description="A coloured circle with the initials of the sender, in the list and above the open message.">
          <Toggle checked={layout.avatars} onChange={(avatars) => update({ layout: { avatars } })} />
        </Row>
        <Row title="Preview text" description="Lines of the message text shown under the subject.">
          <Segmented
            value={String(layout.previewLines)}
            onChange={(value) => update({ layout: { previewLines: Number(value) } })}
            options={[
              { value: '0', label: 'None' },
              { value: '1', label: '1 line' },
              { value: '2', label: '2 lines' },
              { value: '3', label: '3 lines' },
            ]}
          />
        </Row>
        <Row title="Sort by">
          <Select value={layout.sort} onChange={(e) => update({ layout: { sort: e.target.value as SortKey } })}>
            <option value="date">Date</option>
            <option value="from">Sender</option>
            <option value="subject">Subject</option>
            <option value="size">Size</option>
          </Select>
          <Segmented
            value={layout.sortAscending ? 'up' : 'down'}
            onChange={(value) => update({ layout: { sortAscending: value === 'up' } })}
            options={[
              { value: 'down', label: order[0] },
              { value: 'up', label: order[1] },
            ]}
          />
        </Row>
        <Row title="Short dates" description="The time for today, “Yesterday”, the weekday for this week, otherwise the date. Off: always the full date and time.">
          <Toggle checked={reading.relativeDates} onChange={(relativeDates) => update({ reading: { relativeDates } })} />
        </Row>
        <Row
          title="Technical columns"
          description={
            advanced ? (
              'Shows the spam points given by your filters, the size and the UID on the server for every message.'
            ) : (
              <>
                Spam points, size and UID for every message. Part of the advanced mode – switch it on under <LinkButton onClick={() => goTo('general')}>General</LinkButton>.
              </>
            )
          }
        >
          <Toggle checked={layout.technicalColumns} disabled={!advanced} onChange={(technicalColumns) => update({ layout: { technicalColumns } })} />
        </Row>
      </Section>

      <Section title="Folder list">
        <Row title="Section “All accounts”" description="The entries at the top that show the mail of all accounts together. Off: the list starts with your accounts, and Mailfish opens the inbox of the first one.">
          <Toggle checked={layout.unifiedFolders} onChange={(unifiedFolders) => update({ layout: { unifiedFolders } })} />
        </Row>
        {layout.unifiedFolders && (
          <Row title="Entries of this section" stacked>
            <div className="check-grid">
              {(Object.keys(UNIFIED) as UnifiedRow[]).map((row) => (
                <Checkbox key={row} checked={layout.unifiedRows.includes(row)} onChange={(on) => update({ layout: { unifiedRows: on ? [...layout.unifiedRows, row] : layout.unifiedRows.filter((r) => r !== row) } })}>
                  {UNIFIED[row].label}
                </Checkbox>
              ))}
            </div>
          </Row>
        )}
        <Row title="Section “Tags”" description="Shows all messages with a tag. Hiding it takes nothing away from the messages.">
          <Toggle checked={layout.showTags} onChange={(showTags) => update({ layout: { showTags } })} />
        </Row>
        <Row title="Section “Saved searches”" description="Appears as soon as you have saved a search.">
          <Toggle checked={layout.showSavedSearches} onChange={(showSavedSearches) => update({ layout: { showSavedSearches } })} />
        </Row>
        <Row title="Numbers next to an account" description="For all folders of the account together, without junk and trash.">
          <Select value={layout.accountCounts} onChange={(e) => update({ layout: { accountCounts: e.target.value as Settings['layout']['accountCounts'] } })}>
            <option value="read">Unread / read</option>
            <option value="total">Unread / all</option>
            <option value="unread">Only unread</option>
            <option value="none">None</option>
          </Select>
        </Row>
        <Row title="Numbers next to folders" description="Drafts always show how many there are.">
          <Segmented
            value={layout.folderCounts}
            onChange={(folderCounts) => update({ layout: { folderCounts } })}
            options={[
              { value: 'unread', label: 'Unread' },
              { value: 'total', label: 'All messages' },
              { value: 'none', label: 'None' },
            ]}
          />
        </Row>
      </Section>

      <Section title="Reading a message">
        <Row title="Mark as read automatically" description="An opened message counts as read after the time below. Off: only when you mark it yourself.">
          <Toggle checked={reading.markReadSeconds >= 0} onChange={(on) => update({ reading: { markReadSeconds: on ? 1 : -1 } })} />
        </Row>
        {reading.markReadSeconds >= 0 && (
          <Row title="… after" description="0 marks a message the moment it is opened.">
            <NumberInput min={0} max={60} suffix="s" value={reading.markReadSeconds} onChange={(markReadSeconds) => update({ reading: { markReadSeconds } })} />
          </Row>
        )}
        <Row title="Text size" description="Size of the text in messages, 9 to 28. Formatted messages may set their own sizes.">
          <NumberInput min={9} max={28} suffix="px" value={reading.textSize} onChange={(textSize) => update({ reading: { textSize } })} />
        </Row>
        <Row title="Prefer plain text" description="Shows the plain-text version when a message has one: no layout, no pictures, nothing hidden. The formatted version can still be chosen for a single message.">
          <Toggle checked={reading.preferPlainText} onChange={(preferPlainText) => update({ reading: { preferPlainText } })} />
        </Row>
        <Row title="Dark reading mode" description="With a dark theme, formatted messages are shown with inverted colours instead of a bright white page; pictures keep their colours. Some designed newsletters look unusual this way.">
          <Toggle checked={reading.darkReader} onChange={(darkReader) => update({ reading: { darkReader } })} />
        </Row>
        <Row title="Fixed-width font for plain text" description="Messages without formatting are shown in a typewriter font, which keeps tables and drawings made of characters aligned.">
          <Toggle checked={reading.monospacePlainText} onChange={(monospacePlainText) => update({ reading: { monospacePlainText } })} />
        </Row>
        <Row title="Fold away quoted text" description="The earlier messages quoted in a reply are folded and can be opened with a click.">
          <Toggle checked={reading.collapseQuotes} onChange={(collapseQuotes) => update({ reading: { collapseQuotes } })} />
        </Row>
        <Row title="After deleting or moving the open message" description="Which message is shown next.">
          <Segmented
            value={reading.afterDelete}
            onChange={(afterDelete) => update({ reading: { afterDelete } })}
            options={[
              { value: 'next', label: 'The next' },
              { value: 'previous', label: 'The previous' },
              { value: 'none', label: 'None' },
            ]}
          />
        </Row>
        <div className="set-note">
          Whether pictures from the web are loaded is a question of privacy – see <LinkButton onClick={() => goTo('privacy')}>Privacy</LinkButton>.
        </div>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Writing                                                              */
/* ------------------------------------------------------------------ */

function ComposeSettings() {
  const compose = useApp((s) => s.settings.compose);
  const update = useApp((s) => s.updateSettings);
  return (
    <>
      <Section title="New messages">
        <Row title="Format" description="Formatted messages also carry a plain-text version for mail programs that show text only. The format can be changed for a single message while writing.">
          <Segmented
            value={compose.format}
            onChange={(format) => update({ compose: { format } })}
            options={[
              { value: 'html', label: 'Formatted' },
              { value: 'plain', label: 'Plain text' },
            ]}
          />
        </Row>
        <Row title="Font of the editor" description="The name of a font installed on this computer. Empty uses the font of the program. This is how the text looks while you write.">
          <LazyText className="control-wide" value={compose.fontFamily} placeholder="Font of the program" maxLength={80} onCommit={(fontFamily) => update({ compose: { fontFamily } })} />
        </Row>
        <Row title="Text size of the editor" description="9 to 28.">
          <NumberInput min={9} max={28} suffix="px" value={compose.fontSize} onChange={(fontSize) => update({ compose: { fontSize } })} />
        </Row>
        <Row title="Check spelling" description="Underlines words the spell checker does not know, in the subject and the text.">
          <Toggle checked={compose.spellcheck} onChange={(spellcheck) => update({ compose: { spellcheck } })} />
        </Row>
      </Section>

      <Section title="Replies and forwarding">
        <Row title="Quote the original message" description="Puts the message you answer into your reply.">
          <Toggle checked={compose.quoteOriginal} onChange={(quoteOriginal) => update({ compose: { quoteOriginal } })} />
        </Row>
        <Row title="Start writing" description="Where the cursor is placed in a reply that quotes the original.">
          <Segmented
            value={compose.replyPosition}
            onChange={(replyPosition) => update({ compose: { replyPosition } })}
            options={[
              { value: 'above', label: 'Above the quote' },
              { value: 'below', label: 'Below the quote' },
            ]}
          />
        </Row>
        <Row title="Forward messages" description={compose.forwardMode === 'attachment' ? 'The original is attached unchanged as a file, including all its header lines.' : 'The text of the original is placed in the new message, with its attachments.'}>
          <Segmented
            value={compose.forwardMode}
            onChange={(forwardMode) => update({ compose: { forwardMode } })}
            options={[
              { value: 'inline', label: 'In the text' },
              { value: 'attachment', label: 'As attachment' },
            ]}
          />
        </Row>
      </Section>

      <Section title="Sending">
        <Row title="Time to undo sending" description="A sent message waits this long in the outbox, and “Undo” brings it back. 0 sends at once. The longest wait is 120 seconds.">
          <NumberInput min={0} max={120} suffix="s" value={compose.undoSendSeconds} onChange={(undoSendSeconds) => update({ compose: { undoSendSeconds } })} />
        </Row>
        <Row title="Ask before sending without a subject">
          <Toggle checked={compose.warnEmptySubject} onChange={(warnEmptySubject) => update({ compose: { warnEmptySubject } })} />
        </Row>
        <Row title="Ask when an attachment seems to be missing" description="When your text mentions an attachment (“attached”, “enclosed”, “im Anhang” …) but no file is attached.">
          <Toggle checked={compose.warnMissingAttachment} onChange={(warnMissingAttachment) => update({ compose: { warnMissingAttachment } })} />
        </Row>
      </Section>

      <Section title="While writing">
        <Row title="Save drafts automatically" description="How often an unfinished message is saved to the Drafts folder of its account. 0 saves only when you choose “Save as draft”.">
          <NumberInput min={0} max={600} step={5} suffix="s" value={compose.autosaveSeconds} onChange={(autosaveSeconds) => update({ compose: { autosaveSeconds } })} />
        </Row>
        <Row title="Insert snippets by typing their shortcut" description="A shortcut such as ;thanks followed by a space, Enter or Tab is replaced by the text of the snippet.">
          <Toggle checked={compose.snippetTrigger} onChange={(snippetTrigger) => update({ compose: { snippetTrigger } })} />
        </Row>
        <Row title="Remember the addresses I write to" description="Recipients that are not in your contacts are added to the address book for collected addresses and suggested the next time. Like all contacts they are stored encrypted.">
          <Toggle checked={compose.collectAddresses} onChange={(collectAddresses) => update({ compose: { collectAddresses } })} />
        </Row>
        <div className="set-note">
          Texts you use often are under <LinkButton onClick={() => goTo('snippets')}>Text snippets</LinkButton>, what stands under your messages under <LinkButton onClick={() => goTo('signatures')}>Signatures</LinkButton>. What your messages reveal
          about you – time zone, mail program – is set under <LinkButton onClick={() => goTo('privacy')}>Privacy</LinkButton>.
        </div>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Notifications                                                        */
/* ------------------------------------------------------------------ */

const NOTIFY_TEXT: Record<Settings['notifications']['content'], string> = {
  none: 'Only “New message” – nothing about who wrote or what.',
  sender: 'The name or address of the sender.',
  full: 'The sender and the subject line.',
};

function NotificationSettings() {
  const notify = useApp((s) => s.settings.notifications);
  const several = useApp((s) => s.data.accounts.length > 1);
  const update = useApp((s) => s.updateSettings);
  return (
    <>
      <Section title="New mail">
        <Row title="Show a notification" description="A Windows notification for new, unread mail while the Mailfish window is not in front. Never for junk, and not for mail that a filter moved away or silenced.">
          <Toggle checked={notify.enabled} onChange={(enabled) => update({ notifications: { enabled } })} />
        </Row>
        <Row title="What a notification shows" description={`${NOTIFY_TEXT[notify.content]}${several ? ' With several accounts the name of the account is added.' : ''}`}>
          <Segmented
            value={notify.content}
            onChange={(content) => update({ notifications: { content } })}
            options={[
              { value: 'none', label: 'Nothing' },
              { value: 'sender', label: 'Sender' },
              { value: 'full', label: 'Sender and subject' },
            ]}
          />
        </Row>
        <Row title="Only for the inbox" description="Off: also for new mail in other folders, for example when the server sorts it there.">
          <Toggle checked={notify.onlyInbox} onChange={(onlyInbox) => update({ notifications: { onlyInbox } })} />
        </Row>
        <Row title="Mark on the taskbar icon" description="A red dot while unread mail is waiting in an inbox.">
          <Toggle checked={notify.taskbarBadge} onChange={(taskbarBadge) => update({ notifications: { taskbarBadge } })} />
        </Row>
      </Section>
      <Section title="Good to know">
        <ul className="set-bullets">
          <li>A notification can be read by anyone who sees your screen, and Windows keeps it in its notification centre. “Nothing” gives away the least.</li>
          <li>While the vault is locked Mailfish is not connected to your mail servers, so there are no notifications.</li>
          <li>Whether notifications appear at all, with sound or during “Do not disturb”, is decided in the Windows settings under System › Notifications.</li>
        </ul>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* General                                                              */
/* ------------------------------------------------------------------ */

const ADVANCED: [string, string][] = [
  ['Developer tools', 'A section of its own with the tools below.'],
  ['Protocol log', 'Every line Mailfish and the mail servers exchange, without passwords. Kept in memory only and erased when the vault is locked.'],
  ['Raw IMAP and SMTP console', 'Type protocol commands yourself and see the answers of the server.'],
  ['Server report', 'What a mail server supports, its certificate and its limits.'],
  ['Message analysis', 'Header lines, the route of a message, its structure and the results of the sender checks.'],
  ['Unencrypted test connections', 'Accounts and the console may connect without TLS – meant for a test server on your own machine.'],
  ['Extra header lines', 'Add header lines of your own to a message you write.'],
  ['Technical columns', 'Spam points, size and UID in the message list (switched on under “Reading & layout”).'],
];

function GeneralSettings() {
  const general = useApp((s) => s.settings.general);
  const update = useApp((s) => s.updateSettings);

  const reset = async () => {
    const ok = await confirmDialog({
      title: 'Reset all settings?',
      message: 'Everything on these pages goes back to the standard: theme and your own themes, layout, reading, writing, privacy, security options, notifications and keyboard shortcuts.',
      detail: 'Accounts, passwords, signatures, text snippets, tags, filters and contacts are not settings – they are in the vault and stay as they are. The master password is not changed.',
      confirmLabel: 'Reset settings',
      danger: true,
    });
    if (!ok) return;
    // The protection level describes how the vault is encrypted; it is not a preference to reset.
    const kdfProfile = app().settings.security.kdfProfile;
    await guard(async () => {
      const settings = await rpc('settings.reset');
      applyTheme(settings);
      app().set({ settings });
      if (settings.security.kdfProfile !== kdfProfile) app().updateSettings({ security: { kdfProfile } });
      app().toast('success', 'All settings are back to the standard.');
    });
  };

  return (
    <>
      <Section title="Advanced mode" description="For people who want to see what happens between Mailfish and the mail server. Nothing here is needed to read and write mail.">
        <Row title="Advanced mode" description={general.advancedMode ? 'Switched on. The developer tools are in the bar on the left.' : 'Switched off. The functions below are hidden and cannot be used.'}>
          <Toggle checked={general.advancedMode} onChange={(advancedMode) => update({ general: { advancedMode } })} />
        </Row>
        <dl className="set-help set-gap">
          {ADVANCED.map(([name, text]) => (
            <div key={name} style={{ display: 'contents' }}>
              <dt className="set-help-plain">{name}</dt>
              <dd>{text}</dd>
            </div>
          ))}
        </dl>
        {general.advancedMode && (
          <Notice tone="warn" title="Take care with what you share">
            The protocol log and the message analysis show addresses, subjects and server names in readable form. Look through them before you copy them into a support request.
          </Notice>
        )}
      </Section>

      <Section title="Start">
        <Row title="After unlocking, show" description="“All inboxes” starts with the new mail of all accounts. “Where I was” goes back to the folder that was open last.">
          <Segmented
            value={general.startView}
            onChange={(startView) => update({ general: { startView } })}
            options={[
              { value: 'unified', label: 'All inboxes' },
              { value: 'last', label: 'Where I was' },
            ]}
          />
        </Row>
      </Section>

      <Section title="Filter assistant">
        <Row title="After I move messages into a folder" description="The assistant suggests a rule that moves such mail by itself from then on – by sender, domain, mailing list, recipient or subject.">
          <Select value={general.filterAssistant} onChange={(e) => update({ general: { filterAssistant: e.target.value as Settings['general']['filterAssistant'] } })}>
            {ASSISTANT_MODES.map((mode) => (
              <option key={mode.value} value={mode.value}>
                {mode.label}
              </option>
            ))}
          </Select>
        </Row>
      </Section>

      <Section title="Questions before something is lost">
        <Row title="Ask before deleting permanently" description="Applies to “Delete permanently” and to deleting from the trash. Such messages are removed from the server and cannot be brought back.">
          <Toggle checked={general.confirmPermanentDelete} onChange={(confirmPermanentDelete) => update({ general: { confirmPermanentDelete } })} />
        </Row>
        <Row title="Ask before closing a message I am writing" description="Offers to save it as a draft or to discard it. Off: it is saved as a draft without asking.">
          <Toggle checked={general.confirmCloseWithDrafts} onChange={(confirmCloseWithDrafts) => update({ general: { confirmCloseWithDrafts } })} />
        </Row>
      </Section>

      <Section title="Notification area" description="The small icons next to the clock. The one of Mailfish shows a red dot while unread mail is waiting; its menu writes a message, checks for new mail, locks the vault and quits.">
        <Row title="Show the Mailfish icon" description="Windows may put it behind the arrow next to the clock; drag it out from there to keep it in sight.">
          <Toggle checked={general.trayIcon} onChange={(trayIcon) => update({ general: { trayIcon } })} />
        </Row>
        <Row title="Keep running when the window is closed" description="Mailfish goes on receiving mail in the notification area. Quit it with the menu of its icon.">
          <Toggle checked={general.trayIcon && general.closeToTray} disabled={!general.trayIcon} onChange={(closeToTray) => update({ general: { closeToTray } })} />
        </Row>
        <Row title="Hide the window when it is minimised" description="The button on the taskbar disappears; a click on the icon brings the window back.">
          <Toggle checked={general.trayIcon && general.minimizeToTray} disabled={!general.trayIcon} onChange={(minimizeToTray) => update({ general: { minimizeToTray } })} />
        </Row>
        {general.trayIcon && (general.closeToTray || general.minimizeToTray) && (
          <Notice tone="info" title="The vault stays open while the window is hidden">
            Until the idle lock closes it, or at once when “Lock when the window is minimised” is switched on under Security.
          </Notice>
        )}
      </Section>

      <Section title="When Mailfish is closed">
        <Row title="Empty the trash" description="The Trash folder of every account that is connected at that moment is emptied on the server. This cannot be undone, and it happens without a question.">
          <Toggle checked={general.emptyTrashOnExit} onChange={(emptyTrashOnExit) => update({ general: { emptyTrashOnExit } })} />
        </Row>
      </Section>

      <Section title="Reset">
        <Row title="Reset all settings" description="Puts every option of the settings back to its standard value. Your accounts and everything else in the vault are not touched.">
          <Button variant="danger" icon={<RotateCcw size={15} />} onClick={() => void reset()}>
            Reset…
          </Button>
        </Row>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* About                                                                */
/* ------------------------------------------------------------------ */

const LINKS: { label: string; url: string }[] = [
  { label: 'Source code on GitHub', url: 'https://github.com/bugfishtm/mailfish-mail-client' },
  { label: 'Documentation', url: 'https://bugfishtm.github.io/mailfish-mail-client/' },
  { label: 'bugfish.eu', url: 'https://bugfish.eu' },
];

function AboutPage() {
  const info = useApp((s) => s.info);
  const open = (url: string) => void guard(() => rpc('app.openExternal', url));
  const show = (title: string, load: () => Promise<string>) => void guard(async () => showText({ title, text: await load(), rows: 22 }));
  return (
    <>
      <Section>
        <div className="about">
          <Logo size={72} />
          <div className="about-text">
            <h2>Mailfish</h2>
            <div className="about-version">Version {info?.version ?? '–'}</div>
            <p>A mail and contacts program for Windows that works with any IMAP server and keeps accounts, messages and everything it stores on this computer in an encrypted vault.</p>
            <p>
              Made by Jan-Maurice Dahlmanns (Bugfish).
              <br />
              Copyright © 2026 Jan-Maurice Dahlmanns.
            </p>
            <div className="button-row about-links">
              {LINKS.map((link) => (
                <Button key={link.url} icon={<ExternalLink size={14} />} title={link.url} onClick={() => open(link.url)}>
                  {link.label}
                </Button>
              ))}
            </div>
          </div>
        </div>
      </Section>

      <Section title="Licence">
        <div className="section-intro">
          Mailfish is free software under the GNU General Public License, version 3 only (GPL-3.0-only). You may use, study, share and change it under the terms of that licence. It comes without any warranty, to the extent the law allows.
        </div>
        <div className="button-row">
          <Button icon={<Scale size={15} />} onClick={() => show('GNU General Public License, version 3', () => rpc('app.licenseText'))}>
            Read the licence
          </Button>
          <Button icon={<BookOpen size={15} />} onClick={() => show('Third-party notices', () => rpc('app.thirdPartyNotices'))}>
            Third-party notices
          </Button>
        </div>
        <div className="set-note">The third-party notices list the software and fonts Mailfish is built with, and their licences.</div>
      </Section>

      <Section title="This installation">
        <dl className="detail-list detail-compact">
          <div>
            <dt>Mailfish</dt>
            <dd>
              {info?.version ?? '–'}
              {info && !info.packaged ? ' (development build)' : ''}
            </dd>
          </div>
          <div>
            <dt>Electron</dt>
            <dd>{info?.electron ?? '–'}</dd>
          </div>
          <div>
            <dt>Chromium</dt>
            <dd>{info?.chrome ?? '–'}</dd>
          </div>
          <div>
            <dt>Node.js</dt>
            <dd>{info?.node ?? '–'}</dd>
          </div>
          <div>
            <dt>System</dt>
            <dd>{info ? `${info.platform} · ${info.arch}` : '–'}</dd>
          </div>
          <div>
            <dt>Date format</dt>
            <dd>{info?.locale || '–'}</dd>
          </div>
        </dl>
        <div className="set-note">
          Mailfish does not look for updates by itself. New versions are published on GitHub – <LinkButton onClick={() => open('https://github.com/bugfishtm/mailfish-mail-client/releases')}>open the releases page</LinkButton>.
        </div>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* The page                                                             */
/* ------------------------------------------------------------------ */

interface Page {
  id: string;
  label: string;
  icon: ReactNode;
  render: () => ReactNode;
}

const GROUPS: { title: string; pages: Page[] }[] = [
  {
    title: 'Mail',
    pages: [
      { id: 'accounts', label: 'Accounts', icon: <AtSign size={16} />, render: () => <AccountsSettings /> },
      { id: 'signatures', label: 'Signatures', icon: <Signature size={16} />, render: () => <SignaturesSettings /> },
      { id: 'snippets', label: 'Text snippets', icon: <FileText size={16} />, render: () => <SnippetsSettings /> },
      { id: 'tags', label: 'Tags', icon: <Tag size={16} />, render: () => <TagsSettings /> },
    ],
  },
  {
    title: 'Look and behaviour',
    pages: [
      { id: 'appearance', label: 'Appearance', icon: <Palette size={16} />, render: () => <AppearanceSettings /> },
      { id: 'reading', label: 'Reading & layout', icon: <BookOpen size={16} />, render: () => <ReadingSettings /> },
      { id: 'compose', label: 'Writing', icon: <PenLine size={16} />, render: () => <ComposeSettings /> },
      { id: 'notifications', label: 'Notifications', icon: <Bell size={16} />, render: () => <NotificationSettings /> },
      { id: 'keyboard', label: 'Keyboard', icon: <Keyboard size={16} />, render: () => <KeyboardSettings /> },
    ],
  },
  {
    title: 'Protection',
    pages: [
      { id: 'privacy', label: 'Privacy', icon: <Shield size={16} />, render: () => <PrivacySettings /> },
      { id: 'security', label: 'Security', icon: <Lock size={16} />, render: () => <SecuritySettings /> },
      { id: 'storage', label: 'Storage', icon: <HardDrive size={16} />, render: () => <StorageSettings /> },
    ],
  },
  {
    title: 'Program',
    pages: [
      { id: 'general', label: 'General', icon: <SlidersHorizontal size={16} />, render: () => <GeneralSettings /> },
      { id: 'about', label: 'About Mailfish', icon: <Info size={16} />, render: () => <AboutPage /> },
    ],
  },
];

const PAGES = GROUPS.flatMap((group) => group.pages);

export function SettingsPage() {
  const wanted = useApp((s) => s.settingsPage);
  const advanced = useApp((s) => s.settings.general.advancedMode);
  const counts: Record<string, number> = {
    accounts: useApp((s) => s.data.accounts.length),
    signatures: useApp((s) => s.data.signatures.length),
    snippets: useApp((s) => s.data.snippets.length),
    tags: useApp((s) => s.data.tags.length),
  };
  const problems = useApp((s) => s.data.accounts.filter((a) => a.enabled && ['error', 'needs-password', 'needs-trust'].includes(s.statuses[a.id]?.state ?? '')).length);
  const page = PAGES.find((p) => p.id === wanted) ?? PAGES[0];
  return (
    <div className="page settings-page">
      <nav className="settings-nav" aria-label="Settings">
        <div className="settings-nav-title">Settings</div>
        {GROUPS.map((group, index) => (
          <Fragment key={group.title}>
            <div className={cx('set-nav-group', index === 0 && 'is-first')}>{group.title}</div>
            {group.pages.map((entry) => (
              <button key={entry.id} type="button" className={cx('side-tab', page.id === entry.id && 'is-active')} aria-current={page.id === entry.id ? 'page' : undefined} onClick={() => goTo(entry.id)}>
                {entry.icon}
                <span>{entry.label}</span>
                {entry.id === 'accounts' && problems > 0 ? (
                  <span className="side-tab-count set-count-warn" title={problems === 1 ? 'One account needs your attention' : `${problems} accounts need your attention`}>
                    !
                  </span>
                ) : counts[entry.id] ? (
                  <span className="side-tab-count">{counts[entry.id]}</span>
                ) : entry.id === 'general' && advanced ? (
                  <span className="side-tab-count" title="Advanced mode is on">
                    <Code2 size={11} />
                  </span>
                ) : null}
              </button>
            ))}
          </Fragment>
        ))}
        <div className="set-nav-foot">
          <Check size={12} />
          <span>Changes are saved at once.</span>
        </div>
      </nav>
      <div className="settings-body" key={page.id}>
        <div className="settings-inner">{page.render()}</div>
      </div>
    </div>
  );
}
