/*
 * Mailfish – the filter assistant: after messages were moved by hand it suggests a rule that does it next time.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { AtSign, Globe, Inbox, Newspaper, SlidersHorizontal, Type, Wand2 } from 'lucide-react';
import { useMemo, useState, type ReactNode } from 'react';
import { assistantChoices, conditionsOf, nameOf, preferredChoice, ruleForFolder, ruleThatCovers, withAlternatives, type AssistantChoice, type AssistantKind } from '../../shared/assistant';
import { group } from '../../shared/defaults';
import type { FilterAction, FilterRule, MessageFacts, MessageRef, Settings } from '../../shared/types';
import { errorText, rpc } from '../api';
import { runOperation } from '../dialogs';
import { accountOf, app, folderInfo, folderLabel, useApp } from '../store';
import { plural } from '../util';
import { describeNode, draftOf, type RuleDraft } from './FilterModel';
import { openRuleDraft, openRuleEditor } from './FilterRuleEditor';
import { Button, Checkbox, Modal, Notice, Select, TextInput } from './ui';

type Mode = Settings['general']['filterAssistant'];

export const ASSISTANT_MODES: { value: Mode; label: string }[] = [
  { value: 'open', label: 'Open the assistant' },
  { value: 'offer', label: 'Offer it in a note' },
  { value: 'off', label: 'Do nothing' },
];

const ICONS: Record<AssistantKind, ReactNode> = {
  sender: <AtSign size={15} />,
  domain: <Globe size={15} />,
  list: <Newspaper size={15} />,
  recipient: <Inbox size={15} />,
  subject: <Type size={15} />,
};

function ownAddresses(accountId: string): string[] {
  const account = accountOf(accountId);
  return account ? [account.email, ...account.identities.map((i) => i.email)] : [];
}

/** Reads what the assistant goes by. Null when it has nothing to say about these messages. */
export async function assistantFacts(refs: MessageRef[], always = false): Promise<MessageFacts[] | null> {
  if (!always && app().settings.general.filterAssistant === 'off') return null;
  try {
    return await rpc('mail.facts', refs);
  } catch {
    return null;
  }
}

/** Called after messages were moved by hand: suggests a rule, in the way the settings say. */
export function offerFilter(facts: MessageFacts[] | null, target: { accountId: string; folder: string }, force = false): void {
  const mode = force ? 'open' : app().settings.general.filterAssistant;
  if (!facts?.length || mode === 'off') return;
  const role = folderInfo(target.accountId, target.folder)?.role;
  // Taking something out of the junk, or putting a draft away, is no habit worth a rule.
  const usable = facts.filter((f) => f.role !== 'sent' && f.role !== 'drafts');
  const choices = assistantChoices(usable, ownAddresses(target.accountId));
  const quiet = role === 'inbox' || role === 'junk' || role === 'trash' || role === 'sent' || role === 'drafts';
  if (!choices.length || quiet) {
    if (force) app().toast('info', choices.length ? 'The assistant makes rules for folders of your own. For junk use “Mark as junk”, which trains the learning filter.' : 'There is nothing in this message a rule could go by.');
    return;
  }
  const rules = app().data.filters;
  const known = choices.some((choice) => ruleThatCovers(rules, target.accountId, choice)?.folder === target.folder);
  if (known && !force) return;
  const open = () => app().openModal((close) => <Assistant facts={usable} choices={choices} target={target} onClose={close} />);
  if (mode === 'open') {
    open();
    return;
  }
  const folder = folderInfo(target.accountId, target.folder);
  app().toast('success', `${plural(facts.length, 'message')} moved to “${folder ? folderLabel(folder) : target.folder}”.`, { label: 'Always move mail like this…', run: open });
}

function headline(choice: AssistantChoice): string {
  const many = choice.values.length > 1;
  return {
    sender: many ? `From one of these ${choice.values.length} addresses` : 'From this address',
    domain: many ? `From anybody at these ${choice.values.length} domains` : 'From anybody at this domain',
    list: 'From this mailing list',
    recipient: 'Sent to this address',
    subject: 'With these words in the subject',
  }[choice.kind];
}

function Assistant({ facts, choices, target, onClose }: { facts: MessageFacts[]; choices: AssistantChoice[]; target: { accountId: string; folder: string }; onClose: () => void }) {
  const data = useApp((s) => s.data);
  const mode = useApp((s) => s.settings.general.filterAssistant);
  const updateSettings = useApp((s) => s.updateSettings);
  const [kind, setKind] = useState<AssistantKind>(() => preferredChoice(choices) ?? choices[0].kind);
  const [words, setWords] = useState(() => choices.find((c) => c.kind === 'subject')?.values[0] ?? '');
  const [markRead, setMarkRead] = useState(false);
  const [join, setJoin] = useState(true);
  const sources = useMemo(() => [...new Set(facts.filter((f) => f.accountId === target.accountId && f.folder !== target.folder).map((f) => f.folder))], [facts, target]);
  const [runNow, setRunNow] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const picked = choices.find((c) => c.kind === kind) ?? choices[0];
  const choice: AssistantChoice = picked.kind === 'subject' ? { ...picked, values: [words.trim()] } : picked;
  const folder = folderInfo(target.accountId, target.folder);
  const folderName = folder ? folderLabel(folder) : target.folder;
  const conditions = conditionsOf(choice);
  const covering = ruleThatCovers(data.filters, target.accountId, choice);
  const same = covering?.folder === target.folder;
  const existing = ruleForFolder(data.filters, target.accountId, target.folder, data.accounts.length === 1);
  const source = sources.length === 1 ? folderInfo(target.accountId, sources[0]) : undefined;

  const draft = (): RuleDraft => {
    if (existing && join) return draftOf({ ...existing, root: withAlternatives(existing.root, conditions) });
    const actions: FilterAction[] = [{ type: 'move', folder: target.folder }];
    if (markRead) actions.unshift({ type: 'markRead' });
    return draftOf({ name: nameOf(choice, folderName), enabled: true, accountIds: [target.accountId], root: group(conditions.length > 1 ? 'any' : 'all', conditions), actions, notes: 'Made with the filter assistant.' });
  };

  const save = async () => {
    if (busy || !conditions.length || same) return;
    setBusy(true);
    setError('');
    try {
      const rule: FilterRule = await rpc('filters.save', draft());
      await app().refreshData();
      let moved = 0;
      if (runNow && source) moved = (await runOperation('Moving older messages', (opId) => rpc('filters.run', target.accountId, source.path, [rule.id], opId))).moved;
      onClose();
      app().toast('success', `${existing && join ? `The rule “${rule.name}” was extended.` : `The rule “${rule.name}” was created.`}${moved ? ` ${plural(moved, 'older message')} moved.` : ''}`, { label: 'Show the rule', run: () => openRuleEditor({ ruleId: rule.id }) });
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      title={`Always move mail like this to “${folderName}”?`}
      icon={<Wand2 size={17} />}
      width={560}
      onClose={onClose}
      onSubmit={() => void save()}
      footer={
        <>
          <Button
            icon={<SlidersHorizontal size={14} />}
            disabled={!conditions.length}
            title="Opens the rule editor with these settings"
            onClick={() => {
              onClose();
              openRuleDraft(draft());
            }}
          >
            More options…
          </Button>
          <span className="toolbar-spacer" />
          <Button onClick={onClose}>Not now</Button>
          <Button variant="primary" loading={busy} disabled={!conditions.length || same} onClick={() => void save()}>
            {existing && join && !same ? 'Add to the rule' : 'Create rule'}
          </Button>
        </>
      }
    >
      <div className="section-intro">New mail that arrives in the inbox{data.accounts.length > 1 ? ` of ${accountOf(target.accountId)?.name ?? 'this account'}` : ''} is moved there by itself when it is:</div>
      <div className="choice-list assistant-list" role="radiogroup">
        {choices.map((c) => (
          <label key={c.kind} className="choice">
            <input type="radio" name="assistant" checked={c.kind === kind} onChange={() => setKind(c.kind)} />
            <span className="choice-body">
              <span className="choice-title">
                {ICONS[c.kind]} {headline(c)}
              </span>
              {c.kind === 'subject' ? (
                <TextInput
                  value={words}
                  maxLength={200}
                  placeholder="Words from the subject"
                  onFocus={() => setKind('subject')}
                  onChange={(e) => {
                    setWords(e.target.value);
                    setKind('subject');
                  }}
                />
              ) : (
                <span className="choice-text assistant-values">{c.values.map((v) => (c.kind === 'domain' ? v.slice(1) : v)).join(', ')}</span>
              )}
              {c.kind === 'domain' && c.shared && c.kind === kind && <span className="choice-text text-warn">This is a mail provider: everybody with an address there would be moved, not just this sender.</span>}
            </span>
          </label>
        ))}
      </div>
      {same && covering ? (
        <Notice tone="success" title="This happens already">
          The rule “{covering.rule.name}” moves such mail to “{folderName}”.
        </Notice>
      ) : covering ? (
        <Notice tone="warn" title="Another rule files such mail elsewhere">
          “{covering.rule.name}” moves it to “{covering.folder}”. {covering.rule.actions.some((a) => a.type === 'stop') ? 'It also ends the checking, so a new rule would never have its turn.' : 'The new rule stands further down in the list and has the last word.'} Change or switch off the old one under Filters if it is not wanted any more.
        </Notice>
      ) : null}
      {!same && (
        <div className="assistant-options">
          {existing && (
            <Checkbox checked={join} onChange={setJoin}>
              Add it to the rule “{existing.name}”, which files into this folder already
              <span className="assistant-note">{describeNode(existing.root, data.lists)}</span>
            </Checkbox>
          )}
          {!(existing && join) && (
            <Checkbox checked={markRead} onChange={setMarkRead}>
              Also mark it as read
            </Checkbox>
          )}
          {source && (
            <Checkbox checked={runNow} onChange={setRunNow}>
              Also move the messages like this that are in “{folderLabel(source)}” now
            </Checkbox>
          )}
        </div>
      )}
      {!data.filterSettings.enabled && !same && <Notice tone="warn">The filters are switched off at the moment. The rule is kept, but it does nothing until you switch them on under Filters.</Notice>}
      {error && <Notice tone="danger">{error}</Notice>}
      <label className="assistant-mode">
        <span>After I move messages:</span>
        <Select value={mode} onChange={(e) => updateSettings({ general: { filterAssistant: e.target.value as Mode } })}>
          {ASSISTANT_MODES.map((m) => (
            <option key={m.value} value={m.value}>
              {m.label}
            </option>
          ))}
        </Select>
      </label>
    </Modal>
  );
}
