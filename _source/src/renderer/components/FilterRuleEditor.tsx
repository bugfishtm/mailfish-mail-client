/*
 * Mailfish – the rule editor: nested conditions, actions and a live test against a real message.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { ArrowDown, ArrowUp, CaseSensitive, Check, CircleHelp, Download, Filter, FlaskConical, FolderOpen, Layers, Plus, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { plainSubject } from '../../shared/assistant';
import { FILTER_FIELDS, OPS_BY_KIND, OP_LABELS, VERDICTS } from '../../shared/defaults';
import type { AddressList, FilterAction, FilterCondition, FilterField, FilterGroup, FilterNode, FilterOp, FilterTraceRule, PublicAccount, Tag } from '../../shared/types';
import { currentView, idOf, parseId, pickFolder } from '../actions';
import { errorText, rpc } from '../api';
import { confirmDialog } from '../dialogs';
import { app, useApp, useMail } from '../store';
import { cx } from '../util';
import { MAX_DEPTH, cond, conditionProblem, describeActions, describeNode, draftOf, emptyRule, grp, ruleProblems, ruleWarnings, toRule, withField, withOp, actionProblem, type RuleDraft } from './FilterModel';
import { Button, Checkbox, Field, IconButton, Modal, Notice, NumberInput, Segmented, Select, Spinner, TextArea, TextInput, Toggle, showMenuAt } from './ui';

/* ------------------------------------------------------------------ */
/* Conditions                                                           */
/* ------------------------------------------------------------------ */

type Results = Map<string, { matched: boolean; actual: string }>;

interface BuilderContext {
  lists: AddressList[];
  tags: Tag[];
  results: Results | null;
  /** Problems are only pointed out once somebody tried to save, or the field was left. */
  strict: boolean;
}

const FIELD_GROUPS: { name: string; fields: FilterField[] }[] = (() => {
  const groups: { name: string; fields: FilterField[] }[] = [];
  for (const field of Object.keys(FILTER_FIELDS) as FilterField[]) {
    const name = FILTER_FIELDS[field].group;
    let entry = groups.find((g) => g.name === name);
    if (!entry) groups.push((entry = { name, fields: [] }));
    entry.fields.push(field);
  }
  return groups;
})();

const UNITS: Partial<Record<FilterField, string>> = { size: 'KB', ageDays: 'days', learned: '%', serverSpamScore: 'points' };

function placeholderFor(c: FilterCondition): string {
  if (c.op === 'matches' || c.op === 'notMatches') return 'regular expression, e.g. ^invoice\\b';
  const kind = FILTER_FIELDS[c.field].kind;
  if (kind === 'address') return c.op === 'endsWith' ? '@example.org' : c.op === 'is' || c.op === 'isNot' ? 'name@example.org' : 'name or part of the address';
  if (c.field === 'listId') return 'list.example.org';
  if (c.field === 'attachmentName') return c.op === 'endsWith' ? '.zip' : 'file name';
  if (c.field === 'attachmentType') return 'application/pdf';
  if (c.field === 'keyword') return '$label1';
  if (c.field === 'header') return 'value of the header';
  return 'text';
}

/** What a group comes to, given the results of its conditions (the same logic as the engine). */
function groupResult(group: FilterGroup, results: Results): boolean | null {
  const values: boolean[] = [];
  for (const child of group.children) {
    if (child.kind === 'group') {
      const value = groupResult(child, results);
      if (value === null) return null;
      values.push(value);
    } else {
      const value = results.get(child.id);
      if (!value) return null;
      values.push(value.matched);
    }
  }
  if (!values.length) return false;
  if (group.match === 'all') return values.every(Boolean);
  if (group.match === 'any') return values.some(Boolean);
  return !values.some(Boolean);
}

function ResultChip({ matched }: { matched: boolean }) {
  return (
    <span className={cx('filter-result', matched ? 'is-match' : 'is-miss')} title={matched ? 'Applies to the test message' : 'Does not apply to the test message'}>
      {matched ? <Check size={12} strokeWidth={3} /> : <X size={12} strokeWidth={3} />}
    </span>
  );
}

function ConditionRow({ node, joiner, ctx, onChange, onRemove }: { node: FilterCondition; joiner: string; ctx: BuilderContext; onChange: (next: FilterCondition) => void; onRemove: () => void }) {
  const [touched, setTouched] = useState(false);
  const info = FILTER_FIELDS[node.field];
  const ops = OPS_BY_KIND[info.kind];
  const problem = conditionProblem(node, ctx.lists);
  const result = ctx.results?.get(node.id);
  const isList = node.op === 'inList' || node.op === 'notInList';
  const noValue = info.kind === 'flag' || node.op === 'exists' || node.op === 'notExists';
  const regex = node.op === 'matches' || node.op === 'notMatches';
  // A broken regular expression is pointed out while it is typed; everything else once the field was left.
  const showProblem = !!problem && (ctx.strict || touched || (regex && !!node.value));
  const textual = (info.kind === 'text' || info.kind === 'address') && !isList && !noValue;
  const listId = `tags-${node.id}`;

  let value: ReactNode = null;
  if (noValue) value = null;
  else if (isList) {
    value = (
      <Select className="filter-value" value={ctx.lists.some((l) => l.id === node.value) ? node.value : ''} onChange={(e) => onChange({ ...node, value: e.target.value })}>
        <option value="" disabled>
          Choose a list…
        </option>
        {ctx.lists.map((list) => (
          <option key={list.id} value={list.id}>
            {list.name} ({list.entries.length})
          </option>
        ))}
      </Select>
    );
  } else if (info.kind === 'verdict') {
    value = (
      <Select className="filter-value filter-value-short" value={VERDICTS.includes(node.value) ? node.value : ''} onChange={(e) => onChange({ ...node, value: e.target.value })}>
        <option value="" disabled>
          Choose…
        </option>
        {VERDICTS.map((verdict) => (
          <option key={verdict} value={verdict}>
            {verdict}
          </option>
        ))}
      </Select>
    );
  } else if (info.kind === 'number') {
    value = (
      <TextInput
        className="filter-value filter-value-short"
        inputMode="decimal"
        value={node.value}
        invalid={showProblem}
        placeholder="0"
        trailing={UNITS[node.field] ? <span className="input-suffix">{UNITS[node.field]}</span> : undefined}
        onChange={(e) => onChange({ ...node, value: e.target.value })}
        onBlur={() => setTouched(true)}
      />
    );
  } else {
    value = (
      <>
        <TextInput
          className="filter-value"
          mono={regex}
          value={node.value}
          invalid={showProblem && !(node.field === 'header' && !(node.header ?? '').trim() && !!node.value)}
          placeholder={placeholderFor(node)}
          list={node.field === 'keyword' ? listId : undefined}
          onChange={(e) => onChange({ ...node, value: e.target.value })}
          onBlur={() => setTouched(true)}
        />
        {node.field === 'keyword' && (
          <datalist id={listId}>
            {ctx.tags.map((tag) => (
              <option key={tag.keyword} value={tag.keyword} label={tag.name} />
            ))}
          </datalist>
        )}
      </>
    );
  }

  const hint = [info.hint, info.needsBody ? 'Needs the content of the message, which is downloaded for the check.' : ''].filter(Boolean).join(' ');

  return (
    <div className={cx('filter-condition', result && (result.matched ? 'is-match' : 'is-miss'))}>
      <div className="filter-condition-line">
        <span className="filter-joiner">{joiner}</span>
        <Select className="filter-field" value={node.field} onChange={(e) => onChange(withField(node, e.target.value as FilterField))} title={hint || undefined}>
          {FIELD_GROUPS.map((group) => (
            <optgroup key={group.name} label={group.name}>
              {group.fields.map((field) => (
                <option key={field} value={field}>
                  {FILTER_FIELDS[field].label}
                </option>
              ))}
            </optgroup>
          ))}
        </Select>
        {node.field === 'header' && (
          <TextInput className="filter-header" mono value={node.header ?? ''} placeholder="Header name" invalid={(ctx.strict || touched) && !(node.header ?? '').trim()} onChange={(e) => onChange({ ...node, header: e.target.value.replace(/[:\s]/g, '') })} onBlur={() => setTouched(true)} />
        )}
        <Select className="filter-op" value={node.op} onChange={(e) => onChange(withOp(node, e.target.value as FilterOp))}>
          {ops.map((op) => (
            <option key={op} value={op}>
              {OP_LABELS[op]}
            </option>
          ))}
        </Select>
        {value}
        {textual && (
          <IconButton
            size="sm"
            icon={<CaseSensitive size={16} />}
            label={node.caseSensitive ? 'Upper and lower case must match – click to ignore case' : 'Upper and lower case are ignored – click to make them matter'}
            active={!!node.caseSensitive}
            onClick={() => onChange({ ...node, caseSensitive: !node.caseSensitive })}
          />
        )}
        <span className="toolbar-spacer" />
        {result && <ResultChip matched={result.matched} />}
        <IconButton size="sm" icon={<Trash2 size={14} />} label="Remove this condition" onClick={onRemove} />
      </div>
      {(showProblem || result || hint) && (
        <div className="filter-condition-note">
          {showProblem ? <span className="text-danger">{problem}</span> : result ? <span className="filter-actual">Looked at: {result.actual || '(nothing)'}</span> : <span>{hint}</span>}
        </div>
      )}
    </div>
  );
}

const MATCH_WORDS: Record<FilterGroup['match'], { label: string; joiner: string; first: string }> = {
  all: { label: 'all', joiner: 'and', first: 'if' },
  any: { label: 'at least one', joiner: 'or', first: 'if' },
  none: { label: 'none', joiner: 'nor', first: 'not' },
};

function GroupBox({ node, depth, ctx, joiner, onChange, onRemove }: { node: FilterGroup; depth: number; ctx: BuilderContext; joiner?: string; onChange: (next: FilterGroup) => void; onRemove?: () => void }) {
  const words = MATCH_WORDS[node.match];
  const result = ctx.results ? groupResult(node, ctx.results) : null;
  const replace = (index: number, next: FilterNode | null) => {
    const children = [...node.children];
    if (next) children[index] = next;
    else children.splice(index, 1);
    onChange({ ...node, children });
  };
  return (
    <div className={cx('filter-group', `depth-${depth % 4}`, depth === 0 && 'is-root')}>
      <div className="filter-group-head">
        {joiner && <span className="filter-joiner">{joiner}</span>}
        <span>{depth === 0 ? 'The rule applies when' : 'Group: applies when'}</span>
        <Segmented
          size="sm"
          value={node.match}
          onChange={(match) => onChange({ ...node, match })}
          options={[
            { value: 'all', label: 'all', title: 'Every condition below must apply' },
            { value: 'any', label: 'at least one', title: 'One matching condition is enough' },
            { value: 'none', label: 'none', title: 'No condition below may apply' },
          ]}
        />
        <span>of these apply</span>
        <span className="toolbar-spacer" />
        {result !== null && <ResultChip matched={result} />}
        {onRemove && <IconButton size="sm" icon={<Trash2 size={14} />} label="Remove this group with everything in it" onClick={onRemove} />}
      </div>
      <div className="filter-group-body">
        {node.children.map((child, index) =>
          child.kind === 'group' ? (
            <GroupBox key={child.id} node={child} depth={depth + 1} ctx={ctx} joiner={index === 0 ? words.first : words.joiner} onChange={(next) => replace(index, next)} onRemove={() => replace(index, null)} />
          ) : (
            <ConditionRow key={child.id} node={child} ctx={ctx} joiner={index === 0 ? words.first : words.joiner} onChange={(next) => replace(index, next)} onRemove={() => replace(index, null)} />
          ),
        )}
        {!node.children.length && <div className="filter-group-empty">{depth === 0 ? 'No conditions yet. A rule without conditions never applies.' : 'This group is empty. An empty group never applies.'}</div>}
      </div>
      <div className="filter-group-foot">
        <Button size="sm" icon={<Plus size={13} />} onClick={() => onChange({ ...node, children: [...node.children, cond('from', 'contains')] })}>
          Add condition
        </Button>
        <Button
          size="sm"
          variant="ghost"
          icon={<Layers size={13} />}
          disabled={depth >= MAX_DEPTH}
          title={depth >= MAX_DEPTH ? 'Groups cannot be nested any deeper.' : 'A group combines several conditions with its own "all / at least one / none"'}
          onClick={() => onChange({ ...node, children: [...node.children, grp(node.match === 'all' ? 'any' : 'all', [cond('from', 'contains')])] })}
        >
          Add group
        </Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Actions                                                              */
/* ------------------------------------------------------------------ */

type ActionType = FilterAction['type'];

const ACTION_INFO: Record<ActionType, { label: string; hint: string; once: boolean; make: (tags: Tag[]) => FilterAction }> = {
  move: { label: 'Move to a folder', hint: 'The message leaves the folder it arrived in.', once: true, make: () => ({ type: 'move', folder: '' }) },
  copy: { label: 'Copy to a folder', hint: 'A copy is put into the folder; the message itself stays.', once: false, make: () => ({ type: 'copy', folder: '' }) },
  archive: { label: 'Archive', hint: 'Moves it to the archive folder of the account.', once: true, make: () => ({ type: 'archive' }) },
  markRead: { label: 'Mark as read', hint: '', once: true, make: () => ({ type: 'markRead' }) },
  flag: { label: 'Flag', hint: 'Puts the star on it.', once: true, make: () => ({ type: 'flag' }) },
  tag: { label: 'Add a tag', hint: 'Tags are stored on the server as keywords and show up in every folder.', once: false, make: (tags) => ({ type: 'tag', keyword: tags[0]?.keyword ?? '' }) },
  score: { label: 'Add or subtract spam points', hint: 'The points of all matching rules are added up. At the limit set under "Spam protection" the message is junk. Negative points speak for the message.', once: true, make: () => ({ type: 'score', points: 2 }) },
  junk: { label: 'Treat as junk', hint: 'Junk right away, whatever the points say.', once: true, make: () => ({ type: 'junk' }) },
  notJunk: { label: 'Never treat as junk', hint: 'Protects the message: no points and no other rule can make it junk.', once: true, make: () => ({ type: 'notJunk' }) },
  trash: { label: 'Move to trash', hint: '', once: true, make: () => ({ type: 'trash' }) },
  delete: { label: 'Delete permanently', hint: 'Removed from the server at once. This cannot be undone.', once: true, make: () => ({ type: 'delete' }) },
  silent: { label: 'Do not notify', hint: 'No notification for this message.', once: true, make: () => ({ type: 'silent' }) },
  stop: { label: 'Stop checking further rules', hint: 'Rules further down the list are not looked at for this message.', once: true, make: () => ({ type: 'stop' }) },
};

const ACTION_ORDER: ActionType[] = ['move', 'copy', 'archive', 'tag', 'flag', 'markRead', 'score', 'junk', 'notJunk', 'trash', 'delete', 'silent', 'stop'];
const QUICK_ACTIONS: ActionType[] = ['move', 'tag', 'score', 'junk'];

function ActionRow({
  action,
  index,
  count,
  accounts,
  tags,
  strict,
  onChange,
  onRemove,
  onMove,
}: {
  action: FilterAction;
  index: number;
  count: number;
  accounts: PublicAccount[];
  tags: Tag[];
  strict: boolean;
  onChange: (next: FilterAction) => void;
  onRemove: () => void;
  onMove: (delta: number) => void;
}) {
  const info = ACTION_INFO[action.type];
  const problem = actionProblem(action, tags);

  const choose = (button: HTMLElement) => {
    if (action.type !== 'move' && action.type !== 'copy') return;
    const pick = async (accountId: string) => {
      const folder = await pickFolder(accountId, action.type === 'move' ? 'Move matching messages to' : 'Copy matching messages to');
      if (folder) onChange({ ...action, folder });
    };
    if (accounts.length === 1) void pick(accounts[0].id);
    else showMenuAt(button, accounts.map((account) => ({ label: `Folders of ${account.name || account.email}`, onClick: () => void pick(account.id) })));
  };

  let control: ReactNode = null;
  if (action.type === 'move' || action.type === 'copy') {
    control = (
      <>
        <TextInput className="filter-action-folder" mono value={action.folder} placeholder="Folder" invalid={strict && !action.folder.trim()} onChange={(e) => onChange({ ...action, folder: e.target.value })} />
        <Button size="sm" icon={<FolderOpen size={13} />} disabled={!accounts.length} title={accounts.length ? 'Pick the folder from the folder list' : 'Add a mail account first'} onClick={(e) => choose(e.currentTarget)}>
          Choose…
        </Button>
      </>
    );
  } else if (action.type === 'tag') {
    control = (
      <Select className="filter-action-tag" value={tags.some((t) => t.keyword === action.keyword) ? action.keyword : ''} onChange={(e) => onChange({ ...action, keyword: e.target.value })}>
        <option value="" disabled>
          {tags.length ? 'Choose a tag…' : 'No tags yet – create them in the settings'}
        </option>
        {tags.map((tag) => (
          <option key={tag.keyword} value={tag.keyword}>
            {tag.name}
          </option>
        ))}
      </Select>
    );
  } else if (action.type === 'score') {
    control = <NumberInput value={Number(action.points) || 0} min={-100} max={100} step={0.5} suffix={Math.abs(Number(action.points)) === 1 ? 'point' : 'points'} onChange={(points) => onChange({ ...action, points })} />;
  }

  const note =
    (action.type === 'move' || action.type === 'copy') && accounts.length > 1
      ? `${info.hint} The rule covers several accounts: a folder with exactly this path must exist in each of them, otherwise the message stays where it is.`
      : info.hint;

  return (
    <div className={cx('filter-action', action.type === 'delete' && 'is-danger')}>
      <div className="filter-action-line">
        <span className="filter-action-index">{index + 1}</span>
        <span className="filter-action-label">{info.label}</span>
        {control}
        <span className="toolbar-spacer" />
        <IconButton size="sm" icon={<ArrowUp size={14} />} label="Earlier" disabled={index === 0} onClick={() => onMove(-1)} />
        <IconButton size="sm" icon={<ArrowDown size={14} />} label="Later" disabled={index === count - 1} onClick={() => onMove(1)} />
        <IconButton size="sm" icon={<Trash2 size={14} />} label="Remove this action" onClick={onRemove} />
      </div>
      {(note || (strict && problem)) && <div className="filter-condition-note">{strict && problem ? <span className="text-danger">{problem}</span> : note}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Trying the rule on a real message                                    */
/* ------------------------------------------------------------------ */

interface TestState {
  running: boolean;
  error: string;
  /** null = the rule is not meant for the account of the message. */
  rule: FilterTraceRule | null;
  done: boolean;
}

function useCandidates(): { id: string; label: string }[] {
  const rows = useMail((s) => s.rows);
  const openId = useMail((s) => s.openId);
  const [view] = useState(() => currentView());
  return useMemo(() => {
    const list: { id: string; label: string }[] = [];
    const seen = new Set<string>();
    const add = (id: string, who: string, subject: string, mark: string) => {
      if (seen.has(id)) return;
      seen.add(id);
      const text = `${who || 'unknown sender'} — ${subject || '(no subject)'}`;
      list.push({ id, label: `${mark}${text.length > 90 ? `${text.slice(0, 90)}…` : text}` });
    };
    if (view) add(idOf(view.ref), view.meta.from[0]?.name || view.meta.from[0]?.address || '', view.meta.subject, 'Open message: ');
    const open = openId ? rows.find((r) => r.id === openId) : undefined;
    if (open) add(open.id, open.who, open.subject, 'Open message: ');
    for (const row of rows.slice(0, 60)) add(row.id, row.who, row.subject, '');
    return list;
  }, [rows, openId, view]);
}

/* ------------------------------------------------------------------ */
/* The editor                                                           */
/* ------------------------------------------------------------------ */

function RuleEditor({ initial, suggestions, onClose }: { initial: RuleDraft; suggestions: FilterCondition[]; onClose: () => void }) {
  const accounts = useApp((s) => s.data.accounts);
  const lists = useApp((s) => s.data.lists);
  const tags = useApp((s) => s.data.tags);
  const [draft, setDraft] = useState<RuleDraft>(initial);
  const [offered, setOffered] = useState(suggestions);
  const [strict, setStrict] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const original = useRef(JSON.stringify(initial));

  const candidates = useCandidates();
  const [targetId, setTargetId] = useState<string | null>(null);
  const [testOn, setTestOn] = useState(false);
  const [test, setTest] = useState<TestState>({ running: false, error: '', rule: null, done: false });
  const ticket = useRef(0);
  const target = targetId && candidates.some((c) => c.id === targetId) ? targetId : (candidates[0]?.id ?? null);

  const patch = (change: Partial<RuleDraft>) => {
    setDraft((d) => ({ ...d, ...change }));
    setError('');
  };

  const scoped = draft.accountIds.length ? accounts.filter((a) => draft.accountIds.includes(a.id)) : accounts;
  const problems = ruleProblems(draft, lists, tags);
  const warnings = ruleWarnings(draft);
  const dirty = JSON.stringify(draft) !== original.current;

  // While the test is switched on, every change is tried against the message a moment later.
  const testKey = JSON.stringify([draft.root, draft.actions, draft.accountIds]);
  useEffect(() => {
    if (!testOn || !target) return undefined;
    const mine = ++ticket.current;
    const timer = window.setTimeout(() => {
      setTest((t) => ({ ...t, running: true, error: '' }));
      rpc('filters.test', parseId(target), toRule(draft))
        .then((trace) => {
          if (mine === ticket.current) setTest({ running: false, error: '', rule: trace.rules[0] ?? null, done: true });
        })
        .catch((err) => {
          if (mine === ticket.current) setTest({ running: false, error: errorText(err), rule: null, done: true });
        });
    }, 450);
    return () => window.clearTimeout(timer);
    // The draft is represented by testKey.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [testOn, target, testKey]);

  const results = useMemo<Results | null>(() => {
    if (!testOn || !test.rule) return null;
    return new Map(test.rule.conditions.map((c) => [c.id, { matched: c.matched, actual: c.actual }]));
  }, [testOn, test.rule]);

  const requestClose = async () => {
    if (dirty && !(await confirmDialog({ title: 'Discard the changes?', message: 'The rule has changes that are not saved yet.', confirmLabel: 'Discard', danger: true }))) return;
    onClose();
  };

  const save = async () => {
    setStrict(true);
    if (problems.length) {
      setError(problems[0]);
      return;
    }
    setSaving(true);
    try {
      await rpc('filters.save', { ...draft, name: draft.name.trim() });
      app().toast('success', draft.id ? 'Rule saved.' : 'Rule created. It applies to mail that arrives from now on.');
      onClose();
    } catch (err) {
      setError(errorText(err));
      setSaving(false);
    }
  };

  const setActions = (actions: FilterAction[]) => patch({ actions });
  const addAction = (type: ActionType) => setActions([...draft.actions, ACTION_INFO[type].make(tags)]);
  const used = new Set(draft.actions.map((a) => a.type));
  const ctx: BuilderContext = { lists, tags, results, strict };

  return (
    <Modal
      title={draft.id ? `Edit rule${draft.builtin ? ' (recommended by Mailfish)' : ''}` : 'New rule'}
      icon={<Filter size={17} />}
      large
      bodyClassName="filter-editor"
      onClose={() => void requestClose()}
      footer={
        <>
          <div className="footer-left filter-editor-status">
            {error ? <span className="text-danger">{error}</span> : strict && problems.length ? <span className="text-danger">{problems[0]}</span> : warnings.length ? <span className="text-warn">{warnings[0]}</span> : null}
          </div>
          <Button onClick={() => void requestClose()}>Cancel</Button>
          <Button variant="primary" loading={saving} onClick={() => void save()}>
            {draft.id ? 'Save rule' : 'Create rule'}
          </Button>
        </>
      }
    >
      <div className="filter-editor-main">
        <div className="filter-editor-name">
          <Field label="Name" className="filter-editor-name-field">
            <TextInput data-autofocus={draft.name ? undefined : true} value={draft.name} placeholder="What this rule is for" invalid={strict && !draft.name.trim()} maxLength={200} onChange={(e) => patch({ name: e.target.value })} />
          </Field>
          <label className="filter-editor-enabled">
            <Toggle checked={draft.enabled} onChange={(enabled) => patch({ enabled })} label="Rule is switched on" />
            <span>{draft.enabled ? 'Switched on' : 'Switched off'}</span>
          </label>
        </div>

        <h3 className="filter-heading">When a message arrives</h3>
        {offered.length > 0 && (
          <div className="filter-suggestions">
            <span>From this message:</span>
            {offered.map((node) => (
              <button
                key={node.id}
                type="button"
                className="filter-chip"
                onClick={() => {
                  patch({ root: { ...draft.root, children: [...draft.root.children, node] } });
                  setOffered((list) => list.filter((n) => n.id !== node.id));
                }}
              >
                <Plus size={12} /> {describeNode(node, lists)}
              </button>
            ))}
          </div>
        )}
        <GroupBox node={draft.root} depth={0} ctx={ctx} onChange={(root) => patch({ root })} />

        <h3 className="filter-heading">Do this</h3>
        <div className="filter-actions">
          {draft.actions.map((action, index) => (
            <ActionRow
              key={`${action.type}-${index}`}
              action={action}
              index={index}
              count={draft.actions.length}
              accounts={scoped}
              tags={tags}
              strict={strict}
              onChange={(next) => setActions(draft.actions.map((a, i) => (i === index ? next : a)))}
              onRemove={() => setActions(draft.actions.filter((_, i) => i !== index))}
              onMove={(delta) => {
                const next = [...draft.actions];
                const [moved] = next.splice(index, 1);
                next.splice(index + delta, 0, moved);
                setActions(next);
              }}
            />
          ))}
          {!draft.actions.length && <div className={cx('filter-group-empty', strict && 'text-danger')}>Nothing happens yet. Choose what Mailfish does with a matching message:</div>}
          <div className="filter-group-foot">
            {!draft.actions.length &&
              QUICK_ACTIONS.map((type) => (
                <Button key={type} size="sm" icon={<Plus size={13} />} onClick={() => addAction(type)}>
                  {ACTION_INFO[type].label}
                </Button>
              ))}
            <Button
              size="sm"
              variant={draft.actions.length ? 'default' : 'ghost'}
              icon={<Plus size={13} />}
              onClick={(e) =>
                showMenuAt(
                  e.currentTarget,
                  ACTION_ORDER.map((type) => ({ label: ACTION_INFO[type].label, disabled: ACTION_INFO[type].once && used.has(type), danger: type === 'delete', onClick: () => addAction(type) })),
                )
              }
            >
              {draft.actions.length ? 'Add action' : 'More…'}
            </Button>
          </div>
          {warnings.map((warning) => (
            <Notice key={warning} tone="warn">
              {warning}
            </Notice>
          ))}
        </div>

        <div className="filter-sentence">
          <span className="filter-sentence-label">In words</span>
          <span>
            If {describeNode(draft.root, lists)} → {draft.actions.length ? describeActions(draft.actions, tags) : 'nothing yet'}.
          </span>
        </div>
      </div>

      <aside className="filter-editor-side">
        {accounts.length > 1 && (
          <div className="filter-side-block">
            <div className="field-label">Applies to</div>
            <Segmented
              size="sm"
              value={draft.accountIds.length ? 'some' : 'all'}
              onChange={(v) => patch({ accountIds: v === 'all' ? [] : draft.accountIds.length ? draft.accountIds : [accounts[0].id] })}
              options={[
                { value: 'all', label: 'All accounts' },
                { value: 'some', label: 'Chosen accounts' },
              ]}
            />
            {draft.accountIds.length > 0 && (
              <div className="filter-accounts">
                {accounts.map((account) => (
                  <Checkbox
                    key={account.id}
                    checked={draft.accountIds.includes(account.id)}
                    onChange={(on) => {
                      const next = on ? [...draft.accountIds, account.id] : draft.accountIds.filter((id) => id !== account.id);
                      if (next.length) patch({ accountIds: next });
                    }}
                  >
                    <span className="filter-account-dot" style={{ background: account.color }} /> {account.name || account.email}
                  </Checkbox>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="filter-side-block">
          <div className="field-label">
            <FlaskConical size={13} /> Try it on a real message
          </div>
          {candidates.length ? (
            <>
              <Select className="filter-test-select" value={target ?? ''} onChange={(e) => setTargetId(e.target.value)}>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </Select>
              <label className="filter-test-toggle">
                <Toggle checked={testOn} onChange={setTestOn} label="Test while editing" />
                <span>Test while I edit</span>
                {test.running && testOn && <Spinner size={13} />}
              </label>
              {testOn && test.error && <Notice tone="danger">{test.error}</Notice>}
              {testOn && test.done && !test.error && !test.rule && <Notice tone="info">The rule is not meant for the account this message belongs to.</Notice>}
              {testOn && test.rule && (
                <div className={cx('filter-test-result', test.rule.matched ? 'is-match' : 'is-miss')}>
                  <div className="filter-test-verdict">
                    <ResultChip matched={test.rule.matched} />
                    <span>{test.rule.matched ? 'The rule applies to this message.' : 'The rule does not apply to this message.'}</span>
                  </div>
                  {test.rule.matched && test.rule.actions.length > 0 && (
                    <ul>
                      {test.rule.actions.map((label, i) => (
                        <li key={i}>{label}</li>
                      ))}
                    </ul>
                  )}
                  <p>The marks next to the conditions show what each of them found. Nothing is changed by the test.</p>
                </div>
              )}
              {!testOn && <p className="filter-side-note">Shows for every condition whether it applies and what it looked at – without touching the message.</p>}
            </>
          ) : (
            <p className="filter-side-note">Open a folder in the mail view first. The rule can then be tried on any message of that list while you build it.</p>
          )}
        </div>

        <div className="filter-side-block">
          <Field label="Notes">
            <TextArea rows={4} value={draft.notes} placeholder="Why this rule exists, where the idea came from …" maxLength={2000} spellCheck onChange={(e) => patch({ notes: e.target.value })} />
          </Field>
        </div>

        <div className="filter-side-block filter-help">
          <div className="field-label">
            <CircleHelp size={13} /> Good to know
          </div>
          <ul>
            <li>Rules are checked from top to bottom of the list; every rule that applies runs its actions.</li>
            <li>
              <b>Spam points</b> of all matching rules are added up. A single weak sign should give few points, a sure sign many.
            </li>
            <li>A message that turns out to be junk goes to the junk folder, whatever folder another rule chose for it.</li>
            <li>
              <Download size={11} /> Conditions on the text, links, pictures or attachments download the message for the check.
            </li>
          </ul>
        </div>
      </aside>
    </Modal>
  );
}

/** Opens the editor for a rule that exists only in memory so far (or for an edited copy of a stored one). */
export function openRuleDraft(draft: RuleDraft, suggestions: FilterCondition[] = []): void {
  app().openModal((close) => <RuleEditor initial={draft} suggestions={suggestions} onClose={close} />);
}

function listIdOf(value: string): string {
  const inside = /<([^<>]+)>/.exec(value);
  return (inside ? inside[1] : value).trim();
}

export function openRuleEditor(options: { ruleId?: string; from?: { sender?: string; subject?: string; listId?: string } }): void {
  const data = app().data;
  if (options.ruleId) {
    const existing = data.filters.find((f) => f.id === options.ruleId);
    if (!existing) {
      app().toast('warn', 'This rule does not exist any more.');
      return;
    }
    openRuleDraft(draftOf(existing));
    return;
  }
  if (!options.from) {
    openRuleDraft(emptyRule());
    return;
  }
  const sender = (options.from.sender ?? '').trim().toLowerCase();
  const subject = plainSubject(options.from.subject ?? '');
  const listId = listIdOf(options.from.listId ?? '');
  const domain = sender.includes('@') ? sender.slice(sender.lastIndexOf('@')) : '';
  const bySender = sender ? cond('from', 'is', sender) : null;
  const byDomain = domain ? cond('from', 'endsWith', domain) : null;
  const byList = listId ? cond('listId', 'contains', listId) : null;
  const bySubject = subject ? cond('subject', 'contains', subject) : null;
  const primary = byList ?? bySender ?? bySubject ?? cond('from', 'contains');
  const others = [bySender, byDomain, byList, bySubject].filter((c): c is FilterCondition => !!c && c !== primary);
  const name = byList ? `Mailing list ${listId}` : bySender ? `Mail from ${sender}` : bySubject ? `Subject "${subject.slice(0, 50)}"` : '';
  openRuleDraft({ name, enabled: true, accountIds: [], root: grp('all', [primary]), actions: [], notes: '' }, others);
}
