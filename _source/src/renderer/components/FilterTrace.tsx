/*
 * Mailfish – "why was this message treated like that?": the decision of the filters, rule by rule.
 * Copyright (C) 2026 Jan-Maurice Dahlmanns (Bugfish) – GPL-3.0-only.
 */
import { Brain, Check, ChevronDown, ChevronRight, Pencil, Plus, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { FilterTrace, FilterTraceRule, MessageRef } from '../../shared/types';
import { currentView, idOf } from '../actions';
import { errorText, rpc } from '../api';
import { app, mail, useApp } from '../store';
import { clamp, cx } from '../util';
import { openRuleEditor } from './FilterRuleEditor';
import { Badge, Button, Modal, Notice, Segmented, Spinner } from './ui';

function messageInfo(ref: MessageRef): { sender: string; subject: string; listId: string } {
  const view = currentView();
  if (view && idOf(view.ref) === idOf(ref)) return { sender: view.meta.from[0]?.address ?? '', subject: view.meta.subject, listId: view.meta.listId };
  const id = idOf(ref);
  const row = mail().rows.find((r) => r.id === id || r.threadIds?.includes(id));
  if (row && row.id === id && row.role !== 'sent' && row.role !== 'drafts') return { sender: row.whoAddress, subject: row.subject, listId: '' };
  return { sender: '', subject: row?.subject ?? '', listId: '' };
}

function Mark({ matched }: { matched: boolean }) {
  return <span className={cx('filter-result', matched ? 'is-match' : 'is-miss')}>{matched ? <Check size={12} strokeWidth={3} /> : <X size={12} strokeWidth={3} />}</span>;
}

function TraceRule({ rule, initiallyOpen, exists, onEdit }: { rule: FilterTraceRule; initiallyOpen: boolean; exists: boolean; onEdit: () => void }) {
  const [open, setOpen] = useState(initiallyOpen);
  return (
    <div className={cx('trace-rule', rule.matched ? 'is-match' : 'is-miss')}>
      <div className="trace-rule-head" onClick={() => setOpen((v) => !v)}>
        <span className="trace-chevron">{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</span>
        <Mark matched={rule.matched} />
        <span className="trace-rule-name">{rule.name}</span>
        <span className="trace-rule-actions">
          {rule.actions.map((label, i) => (
            <Badge key={i} tone={/junk|spam point/i.test(label) ? (/Subtract|Never/.test(label) ? 'success' : 'warn') : 'accent'}>
              {label}
            </Badge>
          ))}
        </span>
        {exists && (
          <Button
            size="sm"
            variant="ghost"
            icon={<Pencil size={12} />}
            onClick={(event) => {
              event.stopPropagation();
              onEdit();
            }}
          >
            Edit
          </Button>
        )}
      </div>
      {open && (
        <div className="trace-conditions">
          {rule.conditions.map((condition) => (
            <div key={condition.id} className="trace-condition">
              <Mark matched={condition.matched} />
              <div>
                <div>{condition.label}</div>
                <div className="filter-actual">Looked at: {condition.actual || '(nothing)'}</div>
              </div>
            </div>
          ))}
          {!rule.conditions.length && <div className="filter-actual">This rule has no conditions and therefore never applies.</div>}
        </div>
      )}
    </div>
  );
}

function TraceModal({ target, onClose }: { target: MessageRef; onClose: () => void }) {
  const rules = useApp((s) => s.data.filters);
  const settings = useApp((s) => s.data.filterSettings);
  const [trace, setTrace] = useState<FilterTrace | null>(null);
  const [error, setError] = useState('');
  const [show, setShow] = useState<'matched' | 'all'>('matched');
  const info = messageInfo(target);

  useEffect(() => {
    let alive = true;
    rpc('filters.test', target, null)
      .then((result) => {
        if (!alive) return;
        setTrace(result);
        if (!result.rules.some((r) => r.matched)) setShow('all');
      })
      .catch((err) => alive && setError(errorText(err)));
    return () => {
      alive = false;
    };
    // The check runs once for the message the dialog was opened for.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const matched = trace?.rules.filter((r) => r.matched) ?? [];
  const shown = trace ? (show === 'matched' ? matched : trace.rules) : [];
  const scale = trace ? Math.max(trace.threshold * 1.6, trace.score * 1.1, 1) : 1;

  return (
    <Modal
      title="Why was this message treated like that?"
      icon={<ShieldCheck size={17} />}
      width={760}
      onClose={onClose}
      footer={
        <>
          <Button
            className="footer-left"
            icon={<Plus size={14} />}
            onClick={() => {
              onClose();
              openRuleEditor({ from: info });
            }}
          >
            Create a rule from this message
          </Button>
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      {error && <Notice tone="danger">{error}</Notice>}
      {!trace && !error && (
        <div className="trace-loading">
          <Spinner /> Checking the message against your rules…
        </div>
      )}
      {trace && (
        <>
          {info.subject && <div className="trace-subject">{info.subject}</div>}
          <div className={cx('trace-verdict', trace.junk ? 'is-junk' : 'is-good')}>
            <span className="trace-verdict-icon">{trace.junk ? <ShieldAlert size={22} /> : <ShieldCheck size={22} />}</span>
            <div className="trace-verdict-text">
              <div className="trace-verdict-title">{trace.junk ? 'Junk' : 'Not junk'}</div>
              <ul>
                {trace.outcome.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </div>
          </div>
          <div className="trace-meters">
            <div className="trace-meter">
              <div className="trace-meter-label">
                <span>Spam points</span>
                <b>
                  {trace.score} of {trace.threshold}
                </b>
              </div>
              <div className="trace-bar">
                <span className={cx('trace-bar-fill', trace.score >= trace.threshold && 'is-over')} style={{ width: `${clamp((Math.max(0, trace.score) / scale) * 100, 0, 100)}%` }} />
                <span className="trace-bar-limit" style={{ left: `${clamp((trace.threshold / scale) * 100, 0, 100)}%` }} title={`Limit: ${trace.threshold} points`} />
              </div>
            </div>
            <div className="trace-meter">
              <div className="trace-meter-label">
                <span>
                  <Brain size={13} /> Learning filter
                </span>
                <b>{!settings.learning ? 'switched off' : trace.learned < 0 ? 'has not learned enough yet' : `${Math.round(trace.learned)} % junk`}</b>
              </div>
              <div className="trace-bar">{settings.learning && trace.learned >= 0 && <span className={cx('trace-bar-fill', trace.learned >= 50 && 'is-over')} style={{ width: `${clamp(trace.learned, 0, 100)}%` }} />}</div>
            </div>
          </div>

          <div className="trace-list-head">
            <Segmented
              size="sm"
              value={show}
              onChange={setShow}
              options={[
                { value: 'matched', label: `Rules that applied (${matched.length})` },
                { value: 'all', label: `All rules checked (${trace.rules.length})` },
              ]}
            />
          </div>
          <div className="trace-rules">
            {shown.map((rule) => (
              <TraceRule
                key={rule.ruleId}
                rule={rule}
                initiallyOpen={rule.matched}
                exists={rules.some((r) => r.id === rule.ruleId)}
                onEdit={() => {
                  onClose();
                  openRuleEditor({ ruleId: rule.ruleId });
                }}
              />
            ))}
            {!shown.length && <div className="filter-group-empty">{trace.rules.length ? 'No rule applied to this message.' : 'There are no rules that are switched on for this account.'}</div>}
          </div>
          <p className="filter-side-note">
            Rules are checked from top to bottom. Rules that are switched off or meant for other accounts are not listed, and nothing after a rule that says “stop”. This is how the rules judge the message now – it may have arrived under
            different rules.{!settings.enabled && ' Filtering of new mail is switched off at the moment.'}
          </p>
        </>
      )}
    </Modal>
  );
}

export function openFilterTrace(ref: MessageRef): void {
  app().openModal((close) => <TraceModal target={ref} onClose={close} />);
}
