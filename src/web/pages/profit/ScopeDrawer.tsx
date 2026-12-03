import { useEffect, useMemo, useRef, useState } from 'react';
import { tr } from '../../i18n.js';
import { money } from './profitModel.js';

export type ScopeOption = {
  id: number;
  label: string;
  /** Secondary text, e.g. the group's platform or the user's email. */
  meta?: string;
  /** Spend in this option, so selection can be driven by money, not by name. */
  amount?: number | null;
};

type Props = {
  title: string;
  triggerLabel: string;
  options: ScopeOption[];
  selected: number[];
  onConfirm: (next: number[]) => void;
  emptyText: string;
  searchPlaceholder: string;
  isMobile: boolean;
  /** Shown on the trigger when nothing is selected. */
  placeholder?: string;
};

type SortKey = 'amount' | 'name';

/**
 * Group / user picker.
 *
 * A dropdown cannot hold a few hundred users, and the decision here is "does this
 * group belong to me", which people make by looking at money. So the picker is a
 * drawer with a sortable, searchable list, a running total of the selection, and
 * explicit cancel/confirm: nothing is written until 确定, so a mis-click can be
 * undone before it becomes the scope.
 */
export default function ScopeDrawer({
  title,
  triggerLabel,
  options,
  selected,
  onConfirm,
  emptyText,
  searchPlaceholder,
  isMobile,
  placeholder,
}: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<number[]>(selected);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('amount');
  const panelRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    // Start from the committed scope each time the drawer opens.
    setDraft(selected);
    setSearch('');
  }, [open, selected]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); event.stopPropagation(); }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    const filtered = needle
      ? options.filter((option) => (
        option.label.toLowerCase().includes(needle) || (option.meta || '').toLowerCase().includes(needle)
          || String(option.id).includes(needle)
      ))
      : options;
    return [...filtered].sort((left, right) => {
      if (sort === 'name') return left.label.localeCompare(right.label);
      const leftAmount = left.amount ?? -1;
      const rightAmount = right.amount ?? -1;
      if (rightAmount !== leftAmount) return rightAmount - leftAmount;
      return left.label.localeCompare(right.label);
    });
  }, [options, search, sort]);

  const draftSet = useMemo(() => new Set(draft), [draft]);
  const total = useMemo(() => {
    let sum = 0;
    for (const option of options) {
      if (draftSet.has(option.id) && typeof option.amount === 'number') sum += option.amount;
    }
    return sum;
  }, [options, draftSet]);

  const toggle = (id: number) => {
    setDraft((current) => (current.includes(id)
      ? current.filter((item) => item !== id)
      : [...current, id].sort((left, right) => left - right)));
  };

  const close = () => setOpen(false);
  const confirm = () => { onConfirm(draft); setOpen(false); };

  return (
    <>
      <button
        type="button"
        className={`profit-scope-trigger${selected.length > 0 ? ' has-selection' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span>{triggerLabel}</span>
        <span className="profit-scope-trigger-value">
          {selected.length > 0 ? `${selected.length} ${tr('已选')}` : (placeholder ?? tr('全部'))}
        </span>
      </button>

      {open && (
        <div className="profit-drawer-backdrop" onMouseDown={(event) => { if (event.target === event.currentTarget) close(); }}>
          <aside
            ref={panelRef}
            className="profit-drawer"
            role="dialog"
            aria-modal="true"
            aria-label={title}
            data-mobile={isMobile ? 'true' : undefined}
          >
            <header className="profit-drawer-head">
              <h3>{title}</h3>
              <button type="button" className="profit-drawer-close" aria-label={tr('关闭')} onClick={close}>×</button>
            </header>

            <div className="profit-drawer-toolbar">
              <input
                className="profit-drawer-search"
                value={search}
                placeholder={searchPlaceholder}
                aria-label={searchPlaceholder}
                autoFocus
                onChange={(event) => setSearch(event.target.value)}
              />
              <label className="profit-drawer-sort">
                <span>{tr('排序')}</span>
                <select value={sort} onChange={(event) => setSort(event.target.value as SortKey)}>
                  <option value="amount">{tr('金额从高到低')}</option>
                  <option value="name">{tr('名称')}</option>
                </select>
              </label>
            </div>

            <div className="profit-drawer-bulk">
              <button type="button" onClick={() => setDraft((current) => [...new Set([...current, ...visible.map((option) => option.id)])].sort((a, b) => a - b))}>
                {tr('全选当前结果')}
              </button>
              <button type="button" onClick={() => setDraft([])}>{tr('清空')}</button>
              <span>{visible.length} / {options.length}</span>
            </div>

            <div className="profit-drawer-list">
              {options.length === 0 && <div className="profit-drawer-empty">{emptyText}</div>}
              {options.length > 0 && visible.length === 0 && <div className="profit-drawer-empty">{tr('没有匹配项')}</div>}
              {visible.map((option) => (
                <label key={option.id} className={`profit-drawer-row${draftSet.has(option.id) ? ' is-selected' : ''}`}>
                  <input
                    type="checkbox"
                    checked={draftSet.has(option.id)}
                    aria-label={`${option.label} ${title}`}
                    onChange={() => toggle(option.id)}
                  />
                  <span className="profit-drawer-label">
                    {option.label}
                    {option.meta && <small>{option.meta}</small>}
                  </span>
                  <span className="profit-drawer-amount">{money(option.amount ?? null)}</span>
                </label>
              ))}
            </div>

            <footer className="profit-drawer-foot">
              <span className="profit-drawer-summary">
                {tr('已选')} {draft.length} · {tr('合计')} {money(total)}
              </span>
              <div className="profit-drawer-actions">
                <button type="button" className="btn btn-ghost" onClick={close}>{tr('取消')}</button>
                <button type="button" className="btn btn-primary" onClick={confirm}>{tr('确定')}</button>
              </div>
            </footer>
          </aside>
        </div>
      )}
    </>
  );
}
