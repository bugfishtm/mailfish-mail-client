/*
 * Mailfish – filters and spam protection: the rules, the spam score and the address lists.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import '../styles/filters.css';
import {
  ArrowDown,
  ArrowUp,
  Ban,
  Brain,
  Copy,
  Download,
  FileCode2,
  Filter,
  FolderOpen,
  GripVertical,
  ListChecks,
  ListPlus,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Users,
  Wand2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import type { AddressList, FilterRule, FilterRunResult, FilterSettings, LearningStats } from '../../shared/types';
import { pickFolder } from '../actions';
import { ASSISTANT_MODES } from './FilterAssistant';
import { errorText, rpc } from '../api';
import { askText, confirmDialog, reportError, runOperation } from '../dialogs';
import { app, folderOf, mail, useApp } from '../store';
import { cx, plural, relativeTime } from '../util';
import { ALLOW_LIST_ID, BLOCK_LIST_ID, RULE_TEMPLATES, cond, describeActions, describeNode, draftOf, entryKind, formatPoints, grp, listUsage, parseEntries, pointsOf, type RuleDraft } from './FilterModel';
import { openRuleDraft, openRuleEditor } from './FilterRuleEditor';
import { openFilterTrace } from './FilterTrace';
import { Badge, Button, EmptyState, Field, IconButton, Modal, Notice, NumberInput, Row, Section, Segmented, Select, Spinner, TextArea, TextInput, Toggle, showMenu, showMenuAt } from './ui';

export { openFilterTrace, openRuleEditor };

/* ------------------------------------------------------------------ */
/* New rule: ready-made starting points                                 */
/* ------------------------------------------------------------------ */

function TemplateGallery({ onClose }: { onClose: () => void }) {
  const sections = useMemo(() => {
    const map = new Map<string, typeof RULE_TEMPLATES>();
    for (const template of RULE_TEMPLATES) map.set(template.section, [...(map.get(template.section) ?? []), template]);
    return [...map.entries()];
  }, []);
  const start = (id: string) => {
    const template = RULE_TEMPLATES.find((t) => t.id === id);
    if (!template) return;
    const data = app().data;
    const draft = template.build({ email: data.accounts[0]?.email ?? 'me@example.org' });
    // A tag the starting point refers to may have been removed; take one that exists.
    draft.actions = draft.actions.map((a) => (a.type === 'tag' && !data.tags.some((t) => t.keyword === a.keyword) ? { ...a, keyword: data.tags[0]?.keyword ?? '' } : a));
    onClose();
    openRuleDraft(draft);
  };
  return (
    <Modal title="New rule" icon={<Filter size={17} />} width={860} onClose={onClose} footer={<Button onClick={onClose}>Cancel</Button>}>
      <p className="section-intro">Pick a starting point. It opens in the editor, where every condition and action can be changed before anything is saved.</p>
      {sections.map(([name, templates]) => (
        <div key={name} className="template-section">
          <h3 className="filter-heading">{name}</h3>
          <div className="template-grid">
            {templates.map((template) => (
              <button key={template.id} type="button" className="template-card" onClick={() => start(template.id)}>
                <span className="template-icon">{template.icon}</span>
                <span className="template-text">
                  <span className="template-title">{template.title}</span>
                  <span className="template-description">{template.text}</span>
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </Modal>
  );
}

function openTemplateGallery(): void {
  app().openModal((close) => <TemplateGallery onClose={close} />);
}

/* ------------------------------------------------------------------ */
/* Running the rules on a folder                                        */
/* ------------------------------------------------------------------ */

function RunDialog({ ruleIds, ruleName, onClose }: { ruleIds: string[] | null; ruleName?: string; onClose: () => void }) {
  const accounts = useApp((s) => s.data.accounts);
  const folders = useApp((s) => s.folders);
  const [accountId, setAccountId] = useState(() => {
    const view = mail().view;
    return view.kind === 'folder' && accounts.some((a) => a.id === view.accountId) ? view.accountId : (accounts.find((a) => a.enabled)?.id ?? accounts[0]?.id ?? '');
  });
  const [folder, setFolder] = useState(() => {
    const view = mail().view;
    return view.kind === 'folder' && view.accountId === accountId ? view.folder : (folderOf(accountId, 'inbox')?.path ?? '');
  });
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<FilterRunResult | null>(null);
  const [error, setError] = useState('');
  const info = folders[accountId]?.find((f) => f.path === folder);

  const run = async () => {
    setRunning(true);
    setError('');
    setResult(null);
    try {
      setResult(await runOperation('Running the filters', (opId) => rpc('filters.run', accountId, folder, ruleIds, opId)));
    } catch (err) {
      setError(errorText(err));
    }
    setRunning(false);
  };

  return (
    <Modal
      title={ruleIds ? `Run "${ruleName ?? 'rule'}" on a folder` : 'Run the rules on a folder'}
      icon={<Play size={16} />}
      width={520}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>{result ? 'Close' : 'Cancel'}</Button>
          <Button variant="primary" icon={<Play size={14} />} loading={running} disabled={!accountId || !folder} onClick={() => void run()}>
            {result ? 'Run again' : 'Run now'}
          </Button>
        </>
      }
    >
      {!accounts.length ? (
        <Notice tone="info">Add a mail account first.</Notice>
      ) : (
        <>
          <p className="section-intro">
            {ruleIds
              ? 'Only this rule is applied to every message in the folder. Its actions run; spam points are not counted, because the junk decision needs all rules together.'
              : 'Every rule that is switched on is applied to every message in the folder – as if the messages had just arrived. Messages may be moved, tagged, marked as junk or deleted.'}
          </p>
          <div className="form-grid">
            <Field label="Account">
              <Select
                value={accountId}
                onChange={(e) => {
                  setAccountId(e.target.value);
                  setFolder(folderOf(e.target.value, 'inbox')?.path ?? '');
                  setResult(null);
                }}
              >
                {accounts.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name || account.email}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Folder" hint={info ? plural(info.cached, 'message') + ' known locally' : undefined}>
              <div className="filter-run-folder">
                <TextInput mono readOnly value={folder} placeholder="No folder chosen" />
                <Button
                  icon={<FolderOpen size={14} />}
                  onClick={async () => {
                    const picked = await pickFolder(accountId, 'Run the rules on');
                    if (picked) {
                      setFolder(picked);
                      setResult(null);
                    }
                  }}
                >
                  Choose…
                </Button>
              </div>
            </Field>
          </div>
          {error && <Notice tone="danger">{error}</Notice>}
          {result && (
            <div className="filter-run-result">
              <div className="filter-run-numbers">
                <div>
                  <b>{result.examined}</b>
                  <span>examined</span>
                </div>
                <div>
                  <b>{result.matched}</b>
                  <span>matched a rule</span>
                </div>
                <div>
                  <b>{result.moved}</b>
                  <span>moved</span>
                </div>
                <div>
                  <b>{result.junk}</b>
                  <span>judged junk</span>
                </div>
              </div>
              {result.errors.length > 0 && (
                <Notice tone="warn" title={`${plural(result.errors.length, 'problem')} on the way`}>
                  {result.errors.slice(0, 5).map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                  {result.errors.length > 5 && <div>… and {result.errors.length - 5} more.</div>}
                </Notice>
              )}
              {!result.examined && !result.errors.length && <Notice tone="info">Nothing was checked: the folder is empty, or no rule is switched on.</Notice>}
            </div>
          )}
        </>
      )}
    </Modal>
  );
}

function openRunDialog(ruleIds: string[] | null, ruleName?: string): void {
  app().openModal((close) => <RunDialog ruleIds={ruleIds} ruleName={ruleName} onClose={close} />);
}

/* ------------------------------------------------------------------ */
/* Sieve export                                                         */
/* ------------------------------------------------------------------ */

function SieveDialog({ script, single, onClose }: { script: string; single: boolean; onClose: () => void }) {
  const skipped = useMemo(
    () =>
      script
        .split('\n')
        .map((line) => /^# Not exported: "(.*)" – Sieve cannot express (.*)\.$/.exec(line))
        .filter((m): m is RegExpExecArray => !!m)
        .map((m) => ({ name: m[1], reason: m[2] })),
    [script],
  );
  const exported = Number(/^# (\d+) rules? exported/m.exec(script)?.[1] ?? 0);
  const save = async () => {
    try {
      const file = await rpc('dialog.save', { title: 'Save the Sieve script', defaultPath: 'mailfish-rules.sieve', filters: [{ name: 'Sieve script', extensions: ['sieve', 'txt'] }] });
      if (!file) return;
      await rpc('dialog.writeTextFile', file, script);
      app().toast('success', 'Sieve script saved.');
    } catch (err) {
      reportError(err);
    }
  };
  return (
    <Modal
      title="Export as Sieve"
      icon={<FileCode2 size={17} />}
      width={760}
      onClose={onClose}
      footer={
        <>
          <Button icon={<Copy size={14} />} onClick={() => void rpc('clipboard.write', script, false).then(() => app().toast('success', 'Copied to the clipboard.'), reportError)}>
            Copy
          </Button>
          <Button icon={<Save size={14} />} onClick={() => void save()}>
            Save as…
          </Button>
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <p className="section-intro">
        Sieve is the filter language of mail servers. Put this script on your mail server – in the settings of its webmail or with a ManageSieve tool – and the rules also work while Mailfish is closed. Mailfish does not upload it for you.
        {single ? '' : ' Only rules that are switched on are exported.'}
      </p>
      <Notice tone={exported ? (skipped.length ? 'warn' : 'success') : 'warn'} title={`${plural(exported, 'rule')} exported${skipped.length ? `, ${skipped.length} left out` : ''}`}>
        {skipped.length ? (
          <>
            <div>Sieve runs on the server and knows nothing about your contacts, the learning filter, spam points or the links and pictures inside a message. These rules stay in Mailfish only:</div>
            <ul className="sieve-skipped">
              {skipped.map((item) => (
                <li key={item.name}>
                  <b>{item.name}</b> – Sieve cannot express {item.reason}
                </li>
              ))}
            </ul>
          </>
        ) : exported ? (
          'Every chosen rule could be expressed in Sieve.'
        ) : (
          'No rule could be exported. Rules must be switched on, and they must do something a mail server can do.'
        )}
      </Notice>
      <TextArea className="sieve-script" readOnly mono rows={16} value={script} onFocus={(e) => e.target.select()} />
    </Modal>
  );
}

async function exportSieve(ruleIds: string[] | null): Promise<void> {
  try {
    const script = await rpc('filters.exportSieve', ruleIds);
    app().openModal((close) => <SieveDialog script={script} single={!!ruleIds} onClose={close} />);
  } catch (err) {
    reportError(err);
  }
}

/* ------------------------------------------------------------------ */
/* Rules                                                                */
/* ------------------------------------------------------------------ */

const DRAG_RULE = 'application/x-mailfish-rule';

function saveRule(rule: FilterRule, change: Partial<RuleDraft>): void {
  void rpc('filters.save', { ...draftOf(rule), ...change }).catch(reportError);
}

function RuleCard({
  rule,
  index,
  count,
  movable,
  drop,
  onMove,
  onDragState,
  onDropOn,
}: {
  rule: FilterRule;
  index: number;
  count: number;
  movable: boolean;
  drop: 'before' | 'after' | null;
  onMove: (delta: number) => void;
  onDragState: (target: { id: string; side: 'before' | 'after' } | null) => void;
  onDropOn: (draggedId: string, side: 'before' | 'after') => void;
}) {
  const lists = useApp((s) => s.data.lists);
  const tags = useApp((s) => s.data.tags);
  const accounts = useApp((s) => s.data.accounts);
  const points = pointsOf(rule);
  const types = new Set(rule.actions.map((a) => a.type));
  const scope = rule.accountIds.map((id) => accounts.find((a) => a.id === id)).filter((a) => !!a);
  const edit = () => openRuleEditor({ ruleId: rule.id });

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Delete "${rule.name}"?`,
      message: rule.builtin ? 'The rule is removed. It is one of the rules Mailfish recommends and can be brought back with "Restore recommended rules".' : 'The rule is removed. Messages it already handled stay as they are.',
      confirmLabel: 'Delete rule',
      danger: true,
    });
    if (ok) await rpc('filters.delete', rule.id).catch(reportError);
  };

  const duplicate = async () => {
    try {
      const copy = draftOf(rule, true);
      copy.name = `${rule.name} (copy)`;
      const saved = await rpc('filters.save', copy);
      const ids = app()
        .data.filters.map((f) => f.id)
        .filter((id) => id !== saved.id);
      ids.splice(ids.indexOf(rule.id) + 1, 0, saved.id);
      await rpc('filters.reorder', ids);
      openRuleDraft(draftOf(saved));
    } catch (err) {
      reportError(err);
    }
  };

  return (
    <div
      className={cx('filter-rule', !rule.enabled && 'is-off', drop && `drop-${drop}`)}
      draggable={movable}
      onDragStart={(event) => {
        event.dataTransfer.setData(DRAG_RULE, rule.id);
        event.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(event) => {
        if (!movable || !event.dataTransfer.types.includes(DRAG_RULE)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
        const rect = event.currentTarget.getBoundingClientRect();
        onDragState({ id: rule.id, side: event.clientY < rect.top + rect.height / 2 ? 'before' : 'after' });
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) onDragState(null);
      }}
      onDragEnd={() => onDragState(null)}
      onDrop={(event) => {
        const id = event.dataTransfer.getData(DRAG_RULE);
        if (!id || !drop) return;
        event.preventDefault();
        onDropOn(id, drop);
      }}
      onContextMenu={(event) =>
        showMenu(event, [
          { label: 'Edit…', icon: <Pencil size={14} />, onClick: edit },
          { label: 'Duplicate', icon: <Copy size={14} />, onClick: () => void duplicate() },
          { label: 'Run on a folder…', icon: <Play size={14} />, disabled: !rule.enabled, onClick: () => openRunDialog([rule.id], rule.name) },
          { label: 'Export as Sieve', icon: <FileCode2 size={14} />, disabled: !rule.enabled, onClick: () => void exportSieve([rule.id]) },
          { separator: true },
          { label: 'Delete…', icon: <Trash2 size={14} />, danger: true, onClick: () => void remove() },
        ])
      }
    >
      {movable ? (
        <span className="filter-rule-grip" title="Drag to change the order">
          <GripVertical size={15} />
        </span>
      ) : (
        <span className="filter-rule-grip is-hidden" />
      )}
      <span className="filter-rule-number">{index + 1}</span>
      <Toggle checked={rule.enabled} onChange={(enabled) => saveRule(rule, { enabled })} label={rule.enabled ? 'Switch the rule off' : 'Switch the rule on'} />
      <div className="filter-rule-main" onClick={edit}>
        <div className="filter-rule-title">
          <span className="filter-rule-name">{rule.name}</span>
          {points !== 0 && <Badge tone={points > 0 ? 'warn' : 'success'}>{formatPoints(points)} points</Badge>}
          {types.has('junk') && <Badge tone="danger">junk</Badge>}
          {types.has('notJunk') && <Badge tone="success">never junk</Badge>}
          {types.has('stop') && <Badge>stops</Badge>}
          {rule.builtin && <Badge tone="accent">recommended</Badge>}
          {scope.map((account) => (
            <Badge key={account.id}>
              <span className="filter-account-dot" style={{ background: account.color }} />
              {account.name || account.email}
            </Badge>
          ))}
        </div>
        <div className="filter-rule-summary">
          <b>If</b> {describeNode(rule.root, lists)} <b>→</b> {describeActions(rule.actions, tags)}
        </div>
        <div className="filter-rule-meta">
          {rule.matchCount > 0 ? `Applied ${rule.matchCount === 1 ? 'once' : `${rule.matchCount} times`}${rule.lastMatchedAt ? ` · last ${relativeTime(rule.lastMatchedAt)}` : ''}` : 'Has not applied to a message yet'}
          {rule.notes ? ` · ${rule.notes}` : ''}
        </div>
      </div>
      <div className="key-actions">
        {movable && (
          <>
            <IconButton size="sm" icon={<ArrowUp size={14} />} label="Check earlier" disabled={index === 0} onClick={() => onMove(-1)} />
            <IconButton size="sm" icon={<ArrowDown size={14} />} label="Check later" disabled={index === count - 1} onClick={() => onMove(1)} />
          </>
        )}
        <IconButton icon={<Pencil size={15} />} label="Edit" onClick={edit} />
        <IconButton
          icon={<MoreHorizontal size={15} />}
          label="More"
          onClick={(event) =>
            showMenuAt(event.currentTarget, [
              { label: 'Duplicate', icon: <Copy size={14} />, onClick: () => void duplicate() },
              { label: 'Run on a folder…', icon: <Play size={14} />, disabled: !rule.enabled, onClick: () => openRunDialog([rule.id], rule.name) },
              { label: 'Export as Sieve', icon: <FileCode2 size={14} />, disabled: !rule.enabled, onClick: () => void exportSieve([rule.id]) },
              { separator: true },
              { label: 'Delete…', icon: <Trash2 size={14} />, danger: true, onClick: () => void remove() },
            ])
          }
        />
      </div>
    </div>
  );
}

function RulesView() {
  const rules = useApp((s) => s.data.filters);
  const lists = useApp((s) => s.data.lists);
  const tags = useApp((s) => s.data.tags);
  const settings = useApp((s) => s.data.filterSettings);
  const [search, setSearch] = useState('');
  const [order, setOrder] = useState<string[] | null>(null);
  const [drop, setDrop] = useState<{ id: string; side: 'before' | 'after' } | null>(null);

  // The order shown while the new one is on its way to the vault.
  useEffect(() => setOrder(null), [rules]);

  const ordered = useMemo(() => {
    if (!order) return rules;
    const position = new Map(order.map((id, i) => [id, i]));
    return [...rules].sort((a, b) => (position.get(a.id) ?? 1e9) - (position.get(b.id) ?? 1e9));
  }, [rules, order]);

  const query = search.trim().toLowerCase();
  const shown = useMemo(() => {
    if (!query) return ordered;
    return ordered.filter((rule) => `${rule.name}\n${rule.notes}\n${describeNode(rule.root, lists)}\n${describeActions(rule.actions, tags)}`.toLowerCase().includes(query));
  }, [ordered, query, lists, tags]);

  const reorder = (ids: string[]) => {
    setOrder(ids);
    void rpc('filters.reorder', ids).catch((err) => {
      setOrder(null);
      reportError(err);
    });
  };

  const moveBy = (id: string, delta: number) => {
    const ids = ordered.map((r) => r.id);
    const from = ids.indexOf(id);
    const to = from + delta;
    if (from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(to, 0, id);
    reorder(ids);
  };

  const dropOn = (draggedId: string, targetId: string, side: 'before' | 'after') => {
    setDrop(null);
    if (draggedId === targetId) return;
    const ids = ordered.map((r) => r.id).filter((id) => id !== draggedId);
    const at = ids.indexOf(targetId);
    if (at < 0) return;
    ids.splice(side === 'before' ? at : at + 1, 0, draggedId);
    reorder(ids);
  };

  const restore = async () => {
    try {
      const added = await rpc('filters.restoreBuiltin');
      app().toast(added ? 'success' : 'info', added ? `${plural(added, 'recommended rule')} brought back.` : 'All recommended rules are already there. Rules you changed were left as they are.');
    } catch (err) {
      reportError(err);
    }
  };

  const active = rules.filter((r) => r.enabled).length;

  return (
    <>
      {!settings.enabled && (
        <Notice tone="warn" title="Filtering is switched off">
          New mail is not checked by the rules at the moment.{' '}
          <button type="button" className="filter-link" onClick={() => void rpc('filters.settings', { ...settings, enabled: true }).catch(reportError)}>
            Switch it on
          </button>
        </Notice>
      )}
      <div className="filter-toolbar">
        <TextInput className="filter-search" leading={<Search size={15} />} placeholder="Find a rule" value={search} onChange={(e) => setSearch(e.target.value)} trailing={search ? <button type="button" className="input-action" title="Clear" onClick={() => setSearch('')}><X size={14} /></button> : undefined} />
        <span className="filter-count">
          {plural(rules.length, 'rule')}, {active} switched on
        </span>
        <span className="toolbar-spacer" />
        <Button icon={<Play size={14} />} disabled={!active} onClick={() => openRunDialog(null)}>
          Run on a folder now…
        </Button>
        <IconButton
          icon={<MoreHorizontal size={16} />}
          label="More"
          onClick={(event) =>
            showMenuAt(event.currentTarget, [
              { label: 'Export as Sieve…', icon: <FileCode2 size={14} />, disabled: !active, onClick: () => void exportSieve(null) },
              { label: 'Restore recommended rules', icon: <RotateCcw size={14} />, onClick: () => void restore() },
            ])
          }
        />
        <Button variant="primary" icon={<Plus size={15} />} onClick={openTemplateGallery}>
          New rule
        </Button>
      </div>
      {rules.length > 0 && !query && <p className="filter-order-note">Rules are checked from top to bottom. Drag a rule or use the arrows to change the order – it matters when a rule says “stop”.</p>}
      <div className="filter-rules">
        {shown.map((rule) => (
          <RuleCard
            key={rule.id}
            rule={rule}
            index={ordered.indexOf(rule)}
            count={ordered.length}
            movable={!query}
            drop={drop?.id === rule.id ? drop.side : null}
            onMove={(delta) => moveBy(rule.id, delta)}
            onDragState={setDrop}
            onDropOn={(draggedId, side) => dropOn(draggedId, rule.id, side)}
          />
        ))}
      </div>
      {!rules.length && (
        <EmptyState
          icon={<Filter size={30} />}
          title="No rules yet"
          action={
            <div className="filter-empty-actions">
              <Button variant="primary" icon={<Plus size={15} />} onClick={openTemplateGallery}>
                New rule
              </Button>
              <Button icon={<RotateCcw size={14} />} onClick={() => void restore()}>
                Restore recommended rules
              </Button>
            </div>
          }
        >
          Rules sort, tag and protect: they decide what happens to a message the moment it arrives. The recommended rules recognise forged senders, phishing links and dangerous attachments.
        </EmptyState>
      )}
      {rules.length > 0 && !shown.length && <div className="filter-group-empty">No rule matches “{search}”.</div>}
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Spam protection                                                      */
/* ------------------------------------------------------------------ */

function QuickList() {
  const [text, setText] = useState('');
  const { entries, rejected } = parseEntries(text);
  const add = async (kind: 'block' | 'allow') => {
    if (!entries.length) return;
    try {
      for (const entry of entries) await rpc('lists.addEntry', kind, entry);
      app().toast('success', kind === 'block' ? `${plural(entries.length, 'sender')} blocked. Their mail goes to junk from now on.` : `${plural(entries.length, 'sender')} on the allow list. Their mail is never treated as junk.`);
      setText('');
    } catch (err) {
      reportError(err);
    }
  };
  return (
    <Row title="Block or trust a sender" description="An address (name@example.org) or a whole domain (@example.org). The same is done by “Mark as junk” and “Not junk” for single messages – this is the short way for senders you already know." stacked>
      <div className="filter-quick">
        <TextInput
          value={text}
          placeholder="name@example.org or @example.org"
          invalid={!!text.trim() && rejected.length > 0}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && entries.length && !rejected.length) void add('block');
          }}
        />
        <Button icon={<Ban size={14} />} disabled={!entries.length || rejected.length > 0} onClick={() => void add('block')}>
          Block
        </Button>
        <Button icon={<ShieldCheck size={14} />} disabled={!entries.length || rejected.length > 0} onClick={() => void add('allow')}>
          Always trust
        </Button>
      </div>
    </Row>
  );
}

function PointsTable() {
  const rules = useApp((s) => s.data.filters);
  const scoring = rules.filter((r) => r.actions.some((a) => a.type === 'score' || a.type === 'junk' || a.type === 'notJunk'));
  if (!scoring.length) {
    return <Notice tone="warn">No rule hands out spam points or decides about junk. Create one with “New rule”, or bring the recommended rules back on the “Rules” page.</Notice>;
  }
  return (
    <div className="table points-table">
      <div className="table-row table-head">
        <span>Sign</span>
        <span>Effect</span>
        <span>On</span>
      </div>
      {scoring.map((rule) => {
        const scores = rule.actions.filter((a) => a.type === 'score');
        const types = new Set(rule.actions.map((a) => a.type));
        return (
          <div key={rule.id} className={cx('table-row', !rule.enabled && 'is-off')}>
            <button type="button" className="points-name" title="Edit this rule" onClick={() => openRuleEditor({ ruleId: rule.id })}>
              {rule.name}
            </button>
            <span className="points-effect">
              {types.has('junk') && <Badge tone="danger">always junk</Badge>}
              {types.has('notJunk') && <Badge tone="success">never junk</Badge>}
              {scores.length === 1 ? (
                <NumberInput
                  value={Number(scores[0].points) || 0}
                  min={-100}
                  max={100}
                  step={0.5}
                  suffix="points"
                  aria-label={`Points for "${rule.name}"`}
                  onChange={(points) => saveRule(rule, { actions: rule.actions.map((a) => (a.type === 'score' ? { ...a, points } : a)) })}
                />
              ) : scores.length > 1 ? (
                <Badge tone="warn">{formatPoints(pointsOf(rule))} points</Badge>
              ) : null}
            </span>
            <Toggle checked={rule.enabled} onChange={(enabled) => saveRule(rule, { enabled })} label={rule.enabled ? 'Switch the rule off' : 'Switch the rule on'} />
          </div>
        );
      })}
    </div>
  );
}

function SpamView() {
  const settings = useApp((s) => s.data.filterSettings);
  const [stats, setStats] = useState<LearningStats | null>(null);
  const [loading, setLoading] = useState(false);
  const save = (change: Partial<FilterSettings>) => void rpc('filters.settings', { ...settings, ...change }).catch(reportError);

  const loadStats = () => {
    setLoading(true);
    rpc('filters.learningStats')
      .then(setStats)
      .catch(() => undefined)
      .finally(() => setLoading(false));
  };
  useEffect(loadStats, []);

  const forget = async () => {
    const ok = await confirmDialog({
      title: 'Forget everything learned?',
      message: 'The learning filter starts from zero. It has to see junk and good mail again before it has an opinion. Your rules and lists are not touched.',
      confirmLabel: 'Forget everything',
      danger: true,
    });
    if (!ok) return;
    try {
      await rpc('filters.resetLearning');
      loadStats();
      app().toast('success', 'The learning filter starts from zero.');
    } catch (err) {
      reportError(err);
    }
  };

  const need = (have: number) => Math.max(0, 10 - have);

  return (
    <>
      <Section title="How Mailfish recognises junk" description="No black box: every decision can be traced back to rules you can read and change.">
        <div className="spam-steps">
          <div className="spam-step">
            <span className="spam-step-number">1</span>
            <div>
              <b>Rules look for signs.</b> A forged sender, a link that lies about its target, a program in the attachment, the verdict of your mail server – each sign is a rule that hands out <b>spam points</b>.
            </div>
          </div>
          <div className="spam-step">
            <span className="spam-step-number">2</span>
            <div>
              <b>The points are added up.</b> One weak sign alone does nothing. Several signs together, or one sure sign, reach the limit of <b>{settings.spamThreshold} points</b>.
            </div>
          </div>
          <div className="spam-step">
            <span className="spam-step-number">3</span>
            <div>
              <b>At the limit the message is junk.</b> Rules that say “always junk” or “never junk” – such as the block list and the allow list – decide at once, whatever the points say.
            </div>
          </div>
        </div>
        <p className="section-intro">To see how a particular message was judged, open it and choose “Why was this message treated like that?” from its menu.</p>
      </Section>

      <Section title="Settings">
        <Row title="Check new mail with the rules" description="The master switch for all rules: sorting, tagging and spam protection. Switched off, nothing happens to new mail.">
          <Toggle checked={settings.enabled} onChange={(enabled) => save({ enabled })} label="Check new mail with the rules" />
        </Row>
        <Row title="Limit for junk" description="A message whose spam points reach this value is treated as junk. Lower is stricter and catches more – with a higher risk for good mail.">
          <Segmented
            size="sm"
            value={settings.spamThreshold === 3 ? 'strict' : settings.spamThreshold === 5 ? 'balanced' : settings.spamThreshold === 8 ? 'relaxed' : 'custom'}
            onChange={(v) => v !== 'custom' && save({ spamThreshold: v === 'strict' ? 3 : v === 'balanced' ? 5 : 8 })}
            options={[
              { value: 'strict', label: 'Strict', title: '3 points' },
              { value: 'balanced', label: 'Balanced', title: '5 points' },
              { value: 'relaxed', label: 'Relaxed', title: '8 points' },
              ...(settings.spamThreshold === 3 || settings.spamThreshold === 5 || settings.spamThreshold === 8 ? [] : [{ value: 'custom' as const, label: 'Own' }]),
            ]}
          />
          <NumberInput value={settings.spamThreshold} min={0.5} max={100} step={0.5} suffix="points" onChange={(spamThreshold) => save({ spamThreshold })} />
        </Row>
        <Row title="When a message is junk" description="Junk that is moved does not notify you. Messages in the junk folder never load pictures.">
          <Select value={settings.spamAction} onChange={(e) => save({ spamAction: e.target.value as FilterSettings['spamAction'] })}>
            <option value="junk">Move it to the junk folder</option>
            <option value="tag">Mark it as junk, leave it where it is</option>
            <option value="none">Do nothing – only show the points</option>
          </Select>
        </Row>
        <Row title="Trust my contacts" description="Spam points never turn mail from people in your address books into junk. A rule that says “always junk”, such as the block list, still applies to them.">
          <Toggle checked={settings.trustContacts} onChange={(trustContacts) => save({ trustContacts })} label="Trust my contacts" />
        </Row>
        <QuickList />
      </Section>

      <Section title="What gives points" description="Every sign is an ordinary rule. Change the points here, or click a name to see and change exactly what the rule looks at.">
        <PointsTable />
      </Section>

      <Section
        title="Learning filter"
        description="Learns from your own mail what junk looks like: every “Mark as junk” and “Not junk” teaches it, and messages you open and keep count as good mail. Everything it knows stays on this computer, encrypted like the rest."
        actions={<IconButton icon={loading ? <Spinner size={14} /> : <RefreshCw size={14} />} label="Refresh the numbers" onClick={loadStats} />}
      >
        <Row title="Use the learning filter" description="Its opinion becomes spam points through the two “learning filter” rules, which you can tune like every other rule.">
          <Toggle checked={settings.learning} onChange={(learning) => save({ learning })} label="Use the learning filter" />
        </Row>
        <div className="learning-stats">
          <div className="learning-stat">
            <b>{stats ? stats.spamMessages : '–'}</b>
            <span>junk messages learned</span>
          </div>
          <div className="learning-stat">
            <b>{stats ? stats.hamMessages : '–'}</b>
            <span>good messages learned</span>
          </div>
          <div className="learning-stat">
            <b>{stats ? stats.tokens.toLocaleString() : '–'}</b>
            <span>words and signs known</span>
          </div>
          <div className={cx('learning-stat', stats?.ready && 'is-ready')}>
            <b>
              <Brain size={18} />
            </b>
            <span>
              {!stats
                ? 'reading…'
                : stats.ready
                  ? 'has learned enough to judge'
                  : `still learning: needs ${[need(stats.spamMessages) ? `${need(stats.spamMessages)} more junk` : '', need(stats.hamMessages) ? `${need(stats.hamMessages)} more good` : ''].filter(Boolean).join(' and ')} ${need(stats.spamMessages) + need(stats.hamMessages) === 1 ? 'message' : 'messages'}`}
            </span>
          </div>
        </div>
        <Row title="Forget everything learned" description="Useful when it was taught wrongly, for example after marking many good messages as junk by accident.">
          <Button variant="danger" icon={<RotateCcw size={14} />} disabled={!stats || (!stats.spamMessages && !stats.hamMessages)} onClick={() => void forget()}>
            Forget…
          </Button>
        </Row>
      </Section>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Address lists                                                        */
/* ------------------------------------------------------------------ */

function BulkDialog({ list, onAdd, onClose }: { list: AddressList; onAdd: (entries: string[]) => Promise<void>; onClose: () => void }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const { entries, rejected } = useMemo(() => parseEntries(text), [text]);
  const fresh = entries.filter((e) => !list.entries.includes(e));
  return (
    <Modal
      title={`Add many entries to "${list.name}"`}
      icon={<ListPlus size={17} />}
      width={560}
      onClose={onClose}
      footer={
        <>
          <span className="footer-left filter-side-note">
            {text.trim() ? `${plural(fresh.length, 'new entry', 'new entries')}${entries.length - fresh.length ? `, ${entries.length - fresh.length} already on the list` : ''}${rejected.length ? `, ${rejected.length} not understood` : ''}` : ''}
          </span>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!fresh.length}
            onClick={async () => {
              setBusy(true);
              await onAdd(fresh);
              onClose();
            }}
          >
            Add {fresh.length || ''}
          </Button>
        </>
      }
    >
      <p className="section-intro">Paste addresses and domains in any form – one per line, separated by commas, or copied from a recipient line like “Ada Lovelace &lt;ada@example.org&gt;”.</p>
      <TextArea data-autofocus mono rows={10} value={text} placeholder={'name@example.org\n@example.org\n*@*.example.net'} onChange={(e) => setText(e.target.value)} />
      {rejected.length > 0 && (
        <Notice tone="warn" title="Not understood and left out">
          {rejected.slice(0, 8).join(', ')}
          {rejected.length > 8 ? ` … and ${rejected.length - 8} more` : ''}
        </Notice>
      )}
    </Modal>
  );
}

const LIST_TEXT: Record<AddressList['kind'], string> = {
  block: 'Mail from these senders goes straight to junk.',
  allow: 'Mail from these senders is never treated as junk, whatever the other rules say.',
  custom: 'A list of your own. Use it in any rule with “is in the list” or “is not in the list”.',
};

const SHOWN_ENTRIES = 400;

function ListEditor({ list }: { list: AddressList }) {
  const rules = useApp((s) => s.data.filters);
  const [text, setText] = useState('');
  const [filter, setFilter] = useState('');
  const usedBy = useMemo(() => listUsage(list.id, rules), [list.id, rules]);
  const working = usedBy.filter((r) => r.enabled);
  const parsed = parseEntries(text);
  const sorted = useMemo(() => [...list.entries].sort((a, b) => a.localeCompare(b)), [list.entries]);
  const q = filter.trim().toLowerCase();
  const shown = q ? sorted.filter((e) => e.includes(q)) : sorted;

  const store = async (entries: string[]): Promise<void> => {
    await rpc('lists.save', { id: list.id, name: list.name, kind: list.kind, entries }).catch(reportError);
  };
  const add = async (entries: string[]) => {
    const fresh = entries.filter((e) => !list.entries.includes(e));
    if (fresh.length) await store([...list.entries, ...fresh]);
    return fresh.length;
  };

  const addTyped = async () => {
    if (!parsed.entries.length || parsed.rejected.length) return;
    const added = await add(parsed.entries);
    if (!added) app().toast('info', parsed.entries.length === 1 ? 'This entry is already on the list.' : 'These entries are already on the list.');
    setText('');
  };

  const importFile = async () => {
    try {
      const files = await rpc('dialog.open', { title: `Import into "${list.name}"`, filters: [{ name: 'Text', extensions: ['txt', 'csv', 'list', 'text'] }] });
      if (!files?.length) return;
      const content = await rpc('dialog.readTextFile', files[0]);
      const result = parseEntries(content.replace(/^\s*#.*$/gm, ''));
      const added = await add(result.entries);
      app().toast(added ? 'success' : 'info', `${plural(added, 'entry', 'entries')} added${result.entries.length - added ? `, ${result.entries.length - added} were already there` : ''}${result.rejected.length ? `, ${result.rejected.length} not understood` : ''}.`);
    } catch (err) {
      reportError(err);
    }
  };

  const exportFile = async () => {
    try {
      const file = await rpc('dialog.save', { title: `Export "${list.name}"`, defaultPath: `${list.name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'list'}.txt`, filters: [{ name: 'Text', extensions: ['txt'] }] });
      if (!file) return;
      await rpc('dialog.writeTextFile', file, `${sorted.join('\r\n')}\r\n`);
      app().toast('success', `${plural(sorted.length, 'entry', 'entries')} exported.`);
    } catch (err) {
      reportError(err);
    }
  };

  const rename = async () => {
    const name = await askText({ title: 'Rename list', label: 'Name', initial: list.name, confirmLabel: 'Rename', validate: (v) => (v.trim() ? null : 'Enter a name.') });
    if (name && name.trim() !== list.name) await rpc('lists.save', { id: list.id, name: name.trim(), kind: list.kind, entries: list.entries }).catch(reportError);
  };

  const remove = async () => {
    const ok = await confirmDialog({
      title: `Delete "${list.name}"?`,
      message: usedBy.length ? `The list and its ${plural(list.entries.length, 'entry', 'entries')} are removed. ${plural(usedBy.length, 'rule')} that ${usedBy.length === 1 ? 'uses' : 'use'} it will no longer find anything in it.` : `The list and its ${plural(list.entries.length, 'entry', 'entries')} are removed.`,
      detail: usedBy.length ? usedBy.map((r) => r.name).join('\n') : undefined,
      confirmLabel: 'Delete list',
      danger: true,
    });
    if (ok) await rpc('lists.delete', list.id).catch(reportError);
  };

  const makeRule = () => {
    openRuleDraft({
      name: list.kind === 'block' ? 'Block list: always junk' : list.kind === 'allow' ? 'Allow list: never junk' : `Senders on "${list.name}"`,
      enabled: true,
      accountIds: [],
      root: grp('all', [cond('from', 'inList', list.id)]),
      actions: list.kind === 'block' ? [{ type: 'junk' }, { type: 'stop' }] : list.kind === 'allow' ? [{ type: 'notJunk' }] : [],
      notes: '',
    });
  };

  return (
    <div className="list-editor">
      <div className="list-editor-head">
        <div>
          <h3>
            {list.name} <Badge>{plural(list.entries.length, 'entry', 'entries')}</Badge>
          </h3>
          <p>{LIST_TEXT[list.kind]}</p>
        </div>
        <div className="key-actions">
          <Button size="sm" icon={<Upload size={13} />} onClick={() => void importFile()}>
            Import…
          </Button>
          <Button size="sm" icon={<Download size={13} />} disabled={!list.entries.length} onClick={() => void exportFile()}>
            Export…
          </Button>
          {list.kind === 'custom' && (
            <>
              <IconButton size="sm" icon={<Pencil size={14} />} label="Rename" onClick={() => void rename()} />
              <IconButton size="sm" icon={<Trash2 size={14} />} label="Delete list" danger onClick={() => void remove()} />
            </>
          )}
        </div>
      </div>

      {working.length > 0 ? (
        <div className="list-usage">
          Used by:{' '}
          {usedBy.map((rule) => (
            <button key={rule.id} type="button" className={cx('filter-chip', !rule.enabled && 'is-off')} title={rule.enabled ? 'Edit this rule' : 'This rule is switched off'} onClick={() => openRuleEditor({ ruleId: rule.id })}>
              {rule.name}
            </button>
          ))}
        </div>
      ) : (
        <Notice tone="warn" title={usedBy.length ? 'The rule that uses this list is switched off' : 'No rule uses this list'}>
          A list does nothing by itself: a rule has to look into it with “Sender is in the list”.{' '}
          {usedBy.length ? (
            <button type="button" className="filter-link" onClick={() => openRuleEditor({ ruleId: usedBy[0].id })}>
              Open the rule
            </button>
          ) : (
            <button type="button" className="filter-link" onClick={makeRule}>
              Create the rule
            </button>
          )}
        </Notice>
      )}

      <div className="list-add">
        <TextInput
          value={text}
          placeholder="name@example.org, @example.org or *@*.example.org"
          invalid={!!text.trim() && parsed.rejected.length > 0}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void addTyped();
          }}
        />
        <Button variant="primary" icon={<Plus size={14} />} disabled={!parsed.entries.length || parsed.rejected.length > 0} onClick={() => void addTyped()}>
          Add
        </Button>
        <Button
          icon={<ListPlus size={14} />}
          onClick={() =>
            app().openModal((close) => (
              <BulkDialog
                list={list}
                onClose={close}
                onAdd={async (entries) => {
                  await add(entries);
                }}
              />
            ))
          }
        >
          Add many…
        </Button>
      </div>
      <div className="list-formats">
        <span>
          <code>name@example.org</code> one address
        </span>
        <span>
          <code>@example.org</code> everybody at that domain
        </span>
        <span>
          <code>*@*.example.org</code> a pattern: <code>*</code> stands for anything, <code>?</code> for one character
        </span>
      </div>

      {list.entries.length > 8 && <TextInput className="list-filter" leading={<Search size={14} />} placeholder="Find an entry" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <div className="list-entries">
        {shown.slice(0, SHOWN_ENTRIES).map((entry) => (
          <div key={entry} className="list-entry">
            <span className="list-entry-value mono">{entry}</span>
            <span className="list-entry-kind">{entryKind(entry)}</span>
            <IconButton size="sm" icon={<X size={14} />} label={`Remove ${entry}`} onClick={() => void store(list.entries.filter((e) => e !== entry))} />
          </div>
        ))}
        {shown.length > SHOWN_ENTRIES && (
          <div className="filter-group-empty">
            Showing {SHOWN_ENTRIES} of {shown.length} entries – use the search to find the others.
          </div>
        )}
        {!list.entries.length && <div className="filter-group-empty">The list is empty.</div>}
        {list.entries.length > 0 && !shown.length && <div className="filter-group-empty">No entry contains “{filter}”.</div>}
      </div>
    </div>
  );
}

function ListsView() {
  const lists = useApp((s) => s.data.lists);
  const [selected, setSelected] = useState(BLOCK_LIST_ID);
  const order = (l: AddressList) => (l.id === BLOCK_LIST_ID ? 0 : l.id === ALLOW_LIST_ID ? 1 : 2);
  const sorted = useMemo(() => [...lists].sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name)), [lists]);
  const current = sorted.find((l) => l.id === selected) ?? sorted[0];

  const create = async () => {
    const name = await askText({
      title: 'New address list',
      label: 'Name',
      placeholder: 'e.g. Customers, Newsletters I read, Family',
      confirmLabel: 'Create',
      validate: (v) => (!v.trim() ? 'Enter a name.' : lists.some((l) => l.name.toLowerCase() === v.trim().toLowerCase()) ? 'A list with this name exists already.' : null),
    });
    if (!name) return;
    try {
      const list = await rpc('lists.save', { name: name.trim(), kind: 'custom', entries: [] });
      setSelected(list.id);
    } catch (err) {
      reportError(err);
    }
  };

  return (
    <div className="lists-view">
      <div className="lists-nav">
        {sorted.map((list) => (
          <button key={list.id} type="button" className={cx('side-tab', current?.id === list.id && 'is-active')} onClick={() => setSelected(list.id)}>
            {list.kind === 'block' ? <Ban size={15} /> : list.kind === 'allow' ? <ShieldCheck size={15} /> : <Users size={15} />}
            <span className="cell-ellipsis">{list.name}</span>
            <span className="toolbar-spacer" />
            <span className="side-tab-count">{list.entries.length}</span>
          </button>
        ))}
        <Button size="sm" variant="ghost" icon={<Plus size={13} />} onClick={() => void create()}>
          New list
        </Button>
        <p className="filter-side-note">Lists keep senders that belong together in one place. Rules look into them with “is in the list”, so one rule can cover hundreds of senders.</p>
      </div>
      {current ? <ListEditor key={current.id} list={current} /> : <div className="filter-group-empty">No lists.</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The page                                                             */
/* ------------------------------------------------------------------ */

type FilterTab = 'rules' | 'spam' | 'lists';

export function FiltersPage() {
  const [tab, setTab] = useState<FilterTab>('rules');
  const assistant = useApp((s) => s.settings.general.filterAssistant);
  const rules = useApp((s) => s.data.filters.length);
  const entries = useApp((s) => s.data.lists.reduce((n, l) => n + l.entries.length, 0));
  return (
    <div className="page filters-page">
      <header className="page-header">
        <div>
          <h1>Filters and spam protection</h1>
          <p>Rules decide what happens to a message the moment it arrives: sort it, tag it, or recognise it as junk. Everything runs on this computer, and every decision can be looked up.</p>
        </div>
        <label className="filter-assistant" title="After you move messages into a folder by hand, the filter assistant suggests a rule that does it from then on">
          <span>
            <Wand2 size={14} /> Filter assistant after moving a message
          </span>
          <Select value={assistant} onChange={(e) => app().updateSettings({ general: { filterAssistant: e.target.value as typeof assistant } })}>
            {ASSISTANT_MODES.map((mode) => (
              <option key={mode.value} value={mode.value}>
                {mode.label}
              </option>
            ))}
          </Select>
        </label>
      </header>
      <div className="filter-tabs">
        <Segmented
          value={tab}
          onChange={setTab}
          options={[
            {
              value: 'rules',
              label: (
                <>
                  <ListChecks size={14} /> Rules <span className="filter-tab-count">{rules}</span>
                </>
              ),
            },
            {
              value: 'spam',
              label: (
                <>
                  <ShieldCheck size={14} /> Spam protection
                </>
              ),
            },
            {
              value: 'lists',
              label: (
                <>
                  <Users size={14} /> Address lists <span className="filter-tab-count">{entries}</span>
                </>
              ),
            },
          ]}
        />
      </div>
      <div className="page-body">
        {tab === 'rules' && <RulesView />}
        {tab === 'spam' && <SpamView />}
        {tab === 'lists' && <ListsView />}
      </div>
    </div>
  );
}
