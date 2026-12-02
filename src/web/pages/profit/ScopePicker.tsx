import { useEffect, useMemo, useRef, useState } from 'react';
import { tr } from '../../i18n.js';
import { money } from './profitModel.js';

export type ScopeOption = {
  id: number;
  label: string;
  /** Secondary text, e.g. the group's platform or the user's email. */
  meta?: string;
  /** Spend in this option, shown so selection can be driven by money. */
  amount?: number | null;
};

type Props = {
  label: string;
  options: ScopeOption[];
  selected: number[];
  onChange: (next: number[]) => void;
  emptyText: string;
  searchPlaceholder: string;
  /** Shown in the trigger when nothing is selected. */
  placeholder?: string;
};

/**
 * The group / user picker.
 *
 * Replaces a bare `<details>` dropdown: that never closed on an outside click,
 * hid the current selection, and showed only names — so picking "my groups" meant
 * guessing by name instead of choosing by how much money each one carries.
 *
 * Behaviour: closes on outside click, Escape and the done button; search filters
 * by label or meta; each row shows its spend; the trigger always shows the count.
 */
export default function ScopePicker({
  label,
  options,
  selected,
  onChange,
  emptyText,
  searchPlaceholder,
  placeholder,
}: Props) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setOpen(false); event.stopPropagation(); }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setSearch('');
  }, [open]);

  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => (
      option.label.toLowerCase().includes(needle) || (option.meta || '').toLowerCase().includes(needle)
    ));
  }, [options, search]);

  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const toggle = (id: number) => {
    onChange(selectedSet.has(id)
      ? selected.filter((item) => item !== id)
      : [...selected, id].sort((left, right) => left - right));
  };

  return (
    <div className="profit-scope-picker" ref={containerRef}>
      <button
        type="button"
        className={`profit-scope-trigger${selected.length > 0 ? ' has-selection' : ''}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span>{label}</span>
        <span className="profit-scope-trigger-value">
          {selected.length > 0 ? `${selected.length} ${tr('已选')}` : (placeholder ?? tr('全部'))}
        </span>
        <span className="profit-scope-chevron" aria-hidden="true">{open ? '▴' : '▾'}</span>
      </button>

      {open && (
        <div className="profit-scope-panel" role="dialog" aria-label={label}>
          <input
            className="profit-scope-search"
            value={search}
            placeholder={searchPlaceholder}
            aria-label={searchPlaceholder}
            autoFocus
            onChange={(event) => setSearch(event.target.value)}
          />

          {options.length === 0 ? (
            <div className="profit-scope-empty">{emptyText}</div>
          ) : (
            <>
              <div className="profit-scope-actions">
                <button type="button" onClick={() => onChange(visible.map((option) => option.id))}>
                  {tr('全选')}
                </button>
                <button type="button" onClick={() => onChange([])}>{tr('清空')}</button>
                <span>{selected.length} {tr('已选')}</span>
              </div>

              <div className="profit-scope-list">
                {visible.map((option) => (
                  <label key={option.id} className={`profit-scope-item${selectedSet.has(option.id) ? ' is-selected' : ''}`}>
                    <input
                      type="checkbox"
                      checked={selectedSet.has(option.id)}
                      aria-label={`${option.label} ${label}`}
                      onChange={() => toggle(option.id)}
                    />
                    <span className="profit-scope-label">
                      {option.label}
                      {option.meta && <small>{option.meta}</small>}
                    </span>
                    {option.amount !== undefined && (
                      <span className="profit-scope-amount">{money(option.amount)}</span>
                    )}
                  </label>
                ))}
                {visible.length === 0 && <div className="profit-scope-empty">{tr('没有匹配项')}</div>}
              </div>

              <div className="profit-scope-footer">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(false)}>
                  {tr('完成')}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
