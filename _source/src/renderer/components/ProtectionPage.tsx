/*
 * Mailfish – the page that explains how messages are kept away from the computer: what the sandbox
 * does, what it cannot do, how it is set at the moment, and a message full of tricks to try it on.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import '../styles/protection.css';
import { Ban, BoxSelect, Check, Code2, DoorClosed, Eraser, ExternalLink, Eye, FileLock2, FlaskConical, Inbox, KeyRound, Lock, Settings, ShieldCheck, TriangleAlert, WifiOff, X } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import type { ProtectionDemo } from '../../shared/types';
import { errorText, rpc } from '../api';
import { app, useApp } from '../store';
import { viewTheme } from '../theme';
import { cx, plural } from '../util';
import { guard } from './SettingsParts';
import { Button, Notice, Section, Segmented } from './ui';

/* ------------------------------------------------------------------ */
/* The way of a message                                                 */
/* ------------------------------------------------------------------ */

const STEPS: { icon: ReactNode; title: string; where: string; text: string }[] = [
  {
    icon: <FileLock2 size={18} />,
    title: 'It arrives and is locked away',
    where: 'Main process',
    text: 'The message comes through an encrypted, checked connection. It is written to disk only in encrypted form. At this point nothing of it has been interpreted – it is just text.',
  },
  {
    icon: <Eraser size={18} />,
    title: 'It is taken apart and written anew',
    where: 'Layer 1 · Sanitiser',
    text: 'A formatted mail is a small web page written by a stranger. Mailfish does not search it for bad parts: it reads the page and writes a new one from a short list of harmless elements – text, tables, colours, links, pictures. Whatever is not on the list does not exist any more: scripts, forms, frames, embedded objects, event handlers, external style sheets and fonts.',
  },
  {
    icon: <BoxSelect size={18} />,
    title: 'It is drawn in a cell of its own',
    where: 'Layer 2 · Sandboxed frame',
    text: 'The new page gets a random address that is used once and is shown in a frame with every permission switched off. For the browser engine it is a foreign website: it runs in its own process, scripts are disabled, and it cannot see the Mailfish window, other messages, the vault, your files or the clipboard.',
  },
  {
    icon: <WifiOff size={18} />,
    title: 'The cell has no line to the outside',
    where: 'Layer 3 · Content policy',
    text: 'The page is delivered with a policy that forbids every connection, and Mailfish cancels all requests of its window that are not its own files or a prepared message. Even if the first two layers failed, the message could not send anything to anybody.',
  },
  {
    icon: <DoorClosed size={18} />,
    title: 'Only you open a door',
    where: 'Links, pictures, attachments',
    text: 'A click on a link does not lead anywhere inside Mailfish; it is checked, shown to you when it looks wrong, and handed to your browser. Pictures from the web are fetched by Mailfish itself, and only when you allow it. Attachments stay encrypted until you ask for one.',
  },
];

/* ------------------------------------------------------------------ */
/* What it can and what it cannot                                       */
/* ------------------------------------------------------------------ */

const CAN: [string, string][] = [
  ['Run code because you opened a message', 'There is no script engine in the message view. Opening, previewing, printing and replying never run anything the sender wrote.'],
  ['Read what is yours', 'No access to the vault, other messages, contacts, files, the clipboard, the camera or the microphone. A message does not even know which program shows it.'],
  ['Tell the sender that you read it', 'As long as pictures from the web stay blocked, opening a message contacts nobody. Tracking pixels are left out even when you load the pictures, and a read receipt is only sent if you decide to.'],
  ['Ask for your password', 'Forms and input fields are removed. If a message shows something that looks like a login, it is only a picture of one.'],
  ['Open windows, download files or lead you away', 'Pop-ups, downloads and navigation are refused. Nothing happens without a click, and a click only ever leads to the checks for links.'],
  ['Reach devices in your network', 'Pictures are never fetched from addresses inside your home or office, so a message cannot use you to talk to your router or printer.'],
  ['Hide where a link leads', 'When the visible text names another website than the real target, Mailfish shows both and asks first. Addresses with hidden user names are cleaned, tracking parameters cut off.'],
  ['Start a program in disguise', 'Attachments that can run code – programs, scripts, shortcuts, disk images, Office files with macros – are marked and are never opened directly.'],
];

const CANNOT: { title: string; text: string; tip: string }[] = [
  {
    title: 'It cannot judge what a message tells you',
    text: 'A perfectly harmless page can still contain a lie: a false invoice, a “boss” who needs a transfer, a friend in trouble. The sandbox stops code, not persuasion.',
    tip: 'Ask back on another way – call the number you know, not the one in the mail.',
  },
  {
    title: 'It ends where your browser begins',
    text: 'After you open a link, the website is shown by your browser with its rules. Mailfish warns about misleading addresses, but it does not know whether the page behind a correct-looking address is honest.',
    tip: 'Open your bank from a bookmark, never from a mail.',
  },
  {
    title: 'It ends where another program begins',
    text: 'A PDF or an Office file you open is read by that program, outside the sandbox and as a decrypted copy in a temporary folder. Mailfish deletes the copy when the vault locks; what the other program did with it is out of its reach.',
    tip: 'Use “Preview” first: it stays inside the sandbox and writes nothing to disk.',
  },
  {
    title: 'It cannot hide your internet address when pictures are loaded',
    text: 'No cookies, no name of the program, no referrer – but the server that delivers a picture sees the address of your connection and the time. That is enough to know that the message was opened, and roughly where.',
    tip: 'Leave pictures blocked for senders you do not know.',
  },
  {
    title: 'It cannot help on a computer that is already infected',
    text: 'Malware that runs under your Windows account can watch the screen, record the keyboard and read the memory of running programs. While the vault is open, no mail program can prevent that. Locked, there is only encrypted data to be found.',
    tip: 'Keep Windows up to date and let Mailfish lock itself when you are away.',
  },
  {
    title: 'It is built on a browser engine, and no engine is free of errors',
    text: 'Messages are drawn by Chromium. A flaw in how it draws text or decodes pictures would act inside the sandboxed process – a flaw in the sandbox itself would come on top. That is rare, but it is the reason why updates matter. Mailfish never looks for updates by itself.',
    tip: 'Look for a new version from time to time and install it over the old one.',
  },
  {
    title: 'It does not seal your mail on the way',
    text: 'The connection to your server is encrypted, but mail lies readable on the servers it passes, and your provider sees whom you write to. Mailfish has no OpenPGP and no S/MIME.',
    tip: 'Send secrets as an encrypted file and tell the password on another way.',
  },
  {
    title: 'It cannot replace the master password',
    text: 'Everything on this computer is encrypted with keys only the master password opens. A weak one can be guessed; a forgotten one cannot be restored by anybody.',
    tip: 'Use a long sentence, and keep it in a safe place.',
  },
];

/* ------------------------------------------------------------------ */
/* Try it                                                               */
/* ------------------------------------------------------------------ */

function Demo() {
  const settings = useApp((s) => s.settings);
  const [demo, setDemo] = useState<ProtectionDemo | null>(null);
  const [error, setError] = useState('');
  const [side, setSide] = useState<'shown' | 'source' | 'cleaned'>('shown');
  const token = demo?.token;

  useEffect(() => {
    if (!token) return;
    return () => {
      void rpc('mail.closeView', token).catch(() => undefined);
    };
  }, [token]);

  const start = async () => {
    setError('');
    try {
      setDemo(await rpc('protection.demo', viewTheme(settings)));
    } catch (err) {
      setError(errorText(err));
    }
  };

  if (!demo) {
    return (
      <div className="protect-demo-start">
        <FlaskConical size={22} />
        <div>
          <b>A message full of tricks</b>
          <p>It contains a script, a login form, a frame, a forged link, a tracking pixel and pictures from the web – and takes exactly the way every message takes. The addresses in it do not exist, and nothing is fetched.</p>
          {error && <Notice tone="danger">{error}</Notice>}
        </div>
        <Button variant="primary" icon={<Eye size={15} />} onClick={() => void start()}>
          Open the test message
        </Button>
      </div>
    );
  }
  const mismatch = demo.links.filter((l) => l.mismatch).length;
  const findings: [string, string, number][] = [
    ['script removed', 'scripts removed', demo.removed.scripts],
    ['form or input field removed', 'form and input fields removed', demo.removed.forms],
    ['frame or embedded object removed', 'frames and embedded objects removed', demo.removed.embeds],
    ['external style sheet left out', 'external style sheets left out', demo.removed.styles],
    ['picture from the web held back', 'pictures from the web held back', demo.remoteImages],
    ['tracking pixel blocked', 'tracking pixels blocked', demo.trackersBlocked],
    ['link that lies about its target', 'links that lie about their target', mismatch],
  ];
  return (
    <div className="protect-demo">
      <div className="protect-demo-bar">
        <Segmented
          size="sm"
          value={side}
          onChange={setSide}
          options={[
            { value: 'shown', label: 'What you see' },
            { value: 'source', label: 'What was sent' },
            { value: 'cleaned', label: 'What was left of it' },
          ]}
        />
        <span className="toolbar-spacer" />
        <Button size="sm" icon={<X size={13} />} onClick={() => setDemo(null)}>
          Close
        </Button>
      </div>
      {side === 'shown' ? <iframe className="protect-demo-frame" sandbox="" referrerPolicy="no-referrer" title="Test message" src={demo.url} /> : <pre className="protect-demo-code">{side === 'source' ? demo.source : demo.shown}</pre>}
      <ul className="protect-findings">
        {findings
          .filter(([, , count]) => count > 0)
          .map(([one, many, count]) => (
            <li key={many}>
              <b>{count}</b> {count === 1 ? one : many}
            </li>
          ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* How it is set now                                                    */
/* ------------------------------------------------------------------ */

function StatusRow({ good, title, text, page }: { good: boolean; title: string; text: string; page: string }) {
  return (
    <div className={cx('protect-status', good ? 'is-good' : 'is-open')}>
      <span className="protect-status-icon">{good ? <Check size={14} /> : <TriangleAlert size={14} />}</span>
      <div>
        <b>{title}</b>
        <span>{text}</span>
      </div>
      <Button size="sm" variant="ghost" onClick={() => app().openSection('settings', page)}>
        Change
      </Button>
    </div>
  );
}

function CurrentState() {
  const { privacy, security, general, notifications } = useApp((s) => s.settings);
  const accounts = useApp((s) => s.data.accounts);
  const pins = useApp((s) => s.data.certPins.length);
  const plain = accounts.filter((a) => a.imap.security === 'none' || a.smtp.security === 'none').length;
  return (
    <div className="protect-states">
      <div className="protect-status is-good">
        <span className="protect-status-icon">
          <Lock size={14} />
        </span>
        <div>
          <b>Sandbox</b>
          <span>Always on. There is no setting to switch it off and no way to show a message outside of it.</span>
        </div>
      </div>
      <StatusRow
        page="privacy"
        good={privacy.remoteImages !== 'always'}
        title="Pictures from the web"
        text={privacy.remoteImages === 'always' ? 'Loaded with every message: senders can see when you read. Junk is the exception.' : privacy.remoteImages === 'ask' ? 'Left out until you allow them for a message, a sender or a domain.' : 'Always left out.'}
      />
      <StatusRow page="privacy" good={privacy.blockTrackers} title="Tracking pixels" text={privacy.blockTrackers ? 'Left out, even when you load the pictures of a message.' : 'Loaded together with the other pictures of a message.'} />
      <StatusRow
        page="privacy"
        good={privacy.confirmLinks !== 'never'}
        title="Links"
        text={`${privacy.confirmLinks === 'always' ? 'Mailfish shows every address and asks.' : privacy.confirmLinks === 'mismatch' ? 'Mailfish asks when text and target differ.' : 'Opened without a question, even misleading ones.'} Tracking parameters are ${privacy.cleanLinks ? 'cut off' : 'kept'}.`}
      />
      <StatusRow page="privacy" good={privacy.readReceipts === 'never' || privacy.readReceipts === 'ask'} title="Read receipts" text={privacy.readReceipts === 'never' ? 'Never sent; the sender is not told.' : 'Only sent when you agree, message by message.'} />
      <StatusRow
        page="security"
        good={security.autoLockMinutes > 0}
        title="Automatic lock"
        text={security.autoLockMinutes > 0 ? `After ${plural(security.autoLockMinutes, 'minute')} without use${security.lockOnSystemLock ? ', and when Windows is locked' : ''}.` : 'Off: the vault stays open until you lock it or close Mailfish.'}
      />
      <StatusRow page="security" good={security.warnRiskyAttachments} title="Dangerous attachments" text={security.warnRiskyAttachments ? 'Marked with a warning. They are never opened directly.' : 'Not marked with a warning. They are still never opened directly.'} />
      <StatusRow
        page={plain ? 'accounts' : 'security'}
        good={!plain}
        title="Connections"
        text={plain ? `${plural(plain, 'account')} may connect without encryption – a possibility of the advanced mode, meant for test servers.` : `Always encrypted, ${security.minTls === 'TLSv1.3' ? 'TLS 1.3 only' : 'TLS 1.2 or newer'}, with a checked certificate${pins ? ` (${plural(pins, 'certificate')} trusted by you)` : ''}.`}
      />
      <StatusRow page="notifications" good={!notifications.enabled || notifications.content !== 'full'} title="Notifications" text={!notifications.enabled ? 'Off.' : notifications.content === 'none' ? 'Only say that mail arrived.' : notifications.content === 'sender' ? 'Show who wrote.' : 'Show sender and subject to everybody who sees the screen.'} />
      {general.advancedMode && <StatusRow page="general" good={false} title="Advanced mode" text="On: accounts may be set up without encryption, and the protocol log shows addresses and subjects while the vault is open." />}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The page                                                             */
/* ------------------------------------------------------------------ */

export function ProtectionPage() {
  const openDocs = () => void guard(() => rpc('app.openExternal', 'https://bugfishtm.github.io/mailfish-mail-client/security/sandbox.html'));
  return (
    <div className="page protect-page">
      <header className="page-header">
        <div>
          <h1>How Mailfish protects you</h1>
          <p>Every message is opened in a sandbox: a closed cell from which nothing gets out and in which nothing can run. This page explains how that works, what it keeps away from you – and, just as important, what it cannot do.</p>
        </div>
        <div className="page-actions">
          <Button icon={<ExternalLink size={14} />} title="Opens the documentation in your browser" onClick={openDocs}>
            Read more
          </Button>
        </div>
      </header>

      <div className="protect-short">
        <div className="is-good">
          <ShieldCheck size={20} />
          <div>
            <b>In one sentence</b>
            <p>You can open any message, whoever sent it: no code in it runs, and nothing is loaded from the internet unless you allow it.</p>
          </div>
        </div>
        <div className="is-open">
          <TriangleAlert size={20} />
          <div>
            <b>And the other half</b>
            <p>What you do after reading – opening a link or a file, answering, paying – happens outside the sandbox. There your judgement counts.</p>
          </div>
        </div>
      </div>

      <Section title="The way of a message" description="Three layers stand between the message and your computer. They were built independently of each other: each one alone stops code from running.">
        <ol className="protect-steps">
          {STEPS.map((step, i) => (
            <li key={step.title} className={cx(step.where.startsWith('Layer') && 'is-layer')}>
              <span className="protect-step-icon">{step.icon}</span>
              <div>
                <span className="protect-step-where">{step.where}</span>
                <b>
                  {i + 1}. {step.title}
                </b>
                <p>{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <div className="set-note">
          The mark <b>sandboxed</b> above every open message stands for this. The plain-text version, the source of a message, the preview of an attachment and what you print take the same way.
        </div>
      </Section>

      <Section title="See for yourself">
        <Demo />
      </Section>

      <Section title="What a message can not do to you" description="The sandbox and the checks around it are built so that a message can not:">
        <ul className="protect-list is-can">
          {CAN.map(([title, text]) => (
            <li key={title}>
              <Ban size={15} />
              <div>
                <b>{title}</b>
                <p>{text}</p>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="What the sandbox can not do for you" description="No protection is complete. These are the limits, without sugar-coating, and what helps there.">
        <ul className="protect-list is-cannot">
          {CANNOT.map((item) => (
            <li key={item.title}>
              <TriangleAlert size={15} />
              <div>
                <b>{item.title}</b>
                <p>{item.text}</p>
                <p className="protect-tip">{item.tip}</p>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      <Section title="How it is set at the moment" description="The sandbox is always there. How careful Mailfish is around it is up to you.">
        <CurrentState />
        <div className="button-row set-gap">
          <Button icon={<Settings size={14} />} onClick={() => app().openSection('settings', 'privacy')}>
            Privacy settings
          </Button>
          <Button icon={<KeyRound size={14} />} onClick={() => app().openSection('settings', 'security')}>
            Security settings
          </Button>
        </div>
      </Section>

      <Section title="And everything that is stored">
        <div className="protect-short is-stacked">
          <div>
            <Inbox size={20} />
            <div>
              <b>Encrypted on this computer</b>
              <p>Accounts, passwords, every stored message and attachment, contacts, drafts and filters – including the file names – are encrypted with AES-256. The key is opened by your master password (Argon2id) and exists only while the vault is open. Who copies the folder or steals the computer finds nothing readable.</p>
            </div>
          </div>
          <div>
            <Code2 size={20} />
            <div>
              <b>Open to inspection</b>
              <p>Mailfish is free software. The sanitiser, the sandbox and the encryption can be read, checked and built by everybody. It sends no statistics, looks for no updates and has no account.</p>
            </div>
          </div>
        </div>
      </Section>
    </div>
  );
}
