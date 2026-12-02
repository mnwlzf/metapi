import type { ReactNode } from 'react';
import type { IntelligenceTarget } from '../../../server/contracts/intelligenceProbe.js';
import { tr } from '../../i18n.js';
import { parseServerUtcDateTime } from '../helpers/checkinLogTime.js';

/** Quality codes in display order; labels are resolved through tr() at render. */
export const QUALITY_CODES = ['normal', 'degraded', 'unknown', 'error', 'running'] as const;

/** Human labels for the quality vocabulary shared by keys and records. */
export function qualityLabel(quality: string | null): string {
  switch (quality) {
    case 'normal': return tr('正常');
    case 'degraded': return tr('疑似降智');
    case 'unknown': return tr('无法判定');
    case 'error': return tr('检测异常');
    case 'running': return tr('检测中');
    case null:
    case '': return tr('尚未检测');
    default: return quality;
  }
}

type Tone = 'ok' | 'danger' | 'warn' | 'info' | 'muted';

function qualityTone(quality: string | null): Tone {
  if (quality === 'normal') return 'ok';
  if (quality === 'degraded') return 'danger';
  if (quality === 'running') return 'info';
  return quality ? 'warn' : 'muted';
}

/** Verdict chip: dot + label, so the colour is never the only signal. */
export function QualityChip({ quality, label }: { quality: string | null; label?: string }) {
  const text = label ?? qualityLabel(quality);
  return (
    <span className={`iq-chip iq-chip--${qualityTone(quality)}`}>
      <span className="iq-chip-dot" aria-hidden="true" />
      {text}
    </span>
  );
}

export function StatusChip({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span className={`iq-chip iq-chip--${tone}`}>
      <span className="iq-chip-dot" aria-hidden="true" />
      {children}
    </span>
  );
}

/** Enforcement state of one key, independent of its latest verdict. */
export function keyStateOf(target: IntelligenceTarget): { tone: Tone; label: string } {
  if (target.manualDisabled) return { tone: 'muted', label: tr('手动禁用') };
  if (target.blocked) return { tone: 'danger', label: tr('降智禁用') };
  if (target.running) return { tone: 'info', label: tr('检测中') };
  if (target.queued) return { tone: 'info', label: tr('排队中') };
  return { tone: 'ok', label: tr('未被禁用') };
}

export function KeyStateChip({ target }: { target: IntelligenceTarget }) {
  const state = keyStateOf(target);
  return <StatusChip tone={state.tone}>{state.label}</StatusChip>;
}

export function rateLabel(rate: number | null): string {
  return rate === null ? tr('倍率未知') : `${rate}×`;
}

/** Relative label for plan timing: no mental arithmetic required. */
export function relativeTime(value: string | null): string | null {
  const date = parseServerUtcDateTime(value);
  if (!date) return null;
  const diffMinutes = Math.round((Date.now() - date.getTime()) / 60_000);
  if (diffMinutes < 0) return null;
  if (diffMinutes < 1) return tr('刚刚');
  if (diffMinutes < 60) return tr('{n} 分钟前').replace('{n}', String(diffMinutes));
  const hours = Math.floor(diffMinutes / 60);
  if (hours < 24) return tr('{n} 小时前').replace('{n}', String(hours));
  const days = Math.floor(hours / 24);
  return days < 30 ? tr('{n} 天前').replace('{n}', String(days)) : null;
}

/** Split a timestamp into a compact date + clock pair for timeline rows. */
export function splitClock(value: string | null): { date: string; time: string } {
  const date = parseServerUtcDateTime(value);
  if (!date) return { date: value || '-', time: '' };
  return {
    date: new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' }).format(date),
    time: new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date),
  };
}

/** "12-03 16:53" — a timestamp that fits inside a one-line fact strip. */
export function compactDateTime(value: string | null): string | null {
  const date = parseServerUtcDateTime(value);
  if (!date) return null;
  const day = new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' }).format(date);
  const clock = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date);
  return `${day} ${clock}`;
}

/** "12/09" — expiry dates only need month and day inside a 7-day window. */
export function shortDate(value: string | null): string | null {
  const date = parseServerUtcDateTime(value);
  if (!date) return null;
  return new Intl.DateTimeFormat('zh-CN', { month: '2-digit', day: '2-digit' }).format(date);
}

export function EmptyState({ title, description, action }: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="iq-empty">
      <span className="iq-empty-icon" aria-hidden="true">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
          <path d="M9 3a3 3 0 0 0-3 3v1a4 4 0 0 0-2 7 4 4 0 0 0 5 6m6-17a3 3 0 0 1 3 3v1a4 4 0 0 1 2 7 4 4 0 0 1-5 6M9 3v18m6-18v18M9 9h6m-6 6h6" />
        </svg>
      </span>
      <p className="iq-empty-title">{title}</p>
      {description ? <p className="iq-empty-text">{description}</p> : null}
      {action ? <div className="iq-empty-action">{action}</div> : null}
    </div>
  );
}

export function SearchIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.2-3.2" />
    </svg>
  );
}

export function FilterIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 5h18M6 12h12M10 19h4" />
    </svg>
  );
}

export function EyeIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M2 12s3.6-6.5 10-6.5S22 12 22 12s-3.6 6.5-10 6.5S2 12 2 12Z" />
      <circle cx="12" cy="12" r="2.6" />
    </svg>
  );
}

export function ShieldIcon() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 3l7 3v5c0 4.4-2.9 8-7 10-4.1-2-7-5.6-7-10V6l7-3Z" />
      <path d="m9 12 2 2 4-4" />
    </svg>
  );
}

export function ClockIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5.2l3.2 1.9" />
    </svg>
  );
}

export function AlertIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M12 8v5" />
      <circle cx="12" cy="16.5" r=".6" fill="currentColor" stroke="none" />
      <path d="M10.3 3.9 2.6 17.2A2 2 0 0 0 4.3 20h15.4a2 2 0 0 0 1.7-2.8L13.7 3.9a2 2 0 0 0-3.4 0Z" />
    </svg>
  );
}
