import { useMemo, useState } from 'react';
import { tr } from '../../i18n.js';

export type MultiSelectOption = {
  id: number;
  label: string;
  hint?: string;
};

type Props = {
  label: string;
  options: MultiSelectOption[];
  selected: number[];
  onChange: (next: number[]) => void;
  /** Shown when there is nothing to pick (e.g. the site has no database yet). */
  emptyText: string;
  searchable?: boolean;
  searchPlaceholder?: string;
};

/**
 * Checkbox dropdown used by the profit filter bar.
 *
 * Deliberately not a shared primitive yet: the profit workspace is the only
 * consumer, and a half-generic select would be harder to remove than to add.
 */
export default function MultiSelect({
  label,
  options,
  selected,
  onChange,
  emptyText,
  searchable = false,
  searchPlaceholder,
}: Props) {
  const [search, setSearch] = useState('');
  const visible = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return options;
    return options.filter((option) => (
      option.label.toLowerCase().includes(needle) || (option.hint || '').toLowerCase().includes(needle)
    ));
  }, [options, search]);

  const selectedSet = new Set(selected);

  return (
    <details className="profit-multiselect">
      <summary>
        <span>{label}</span>
        {selected.length > 0 && <span className="profit-multiselect-count">{selected.length}</span>}
      </summary>
      <div className="profit-multiselect-panel">
        {searchable && (
          <input
            className="profit-multiselect-search"
            value={search}
            placeholder={searchPlaceholder || tr('搜索')}
            aria-label={searchPlaceholder || tr('搜索')}
            onChange={(event) => setSearch(event.target.value)}
          />
        )}
        {options.length === 0 ? (
          <div className="profit-multiselect-empty">{emptyText}</div>
        ) : (
          <>
            <div className="profit-multiselect-actions">
              <button type="button" onClick={() => onChange(visible.map((option) => option.id))}>{tr('全选')}</button>
              <button type="button" onClick={() => onChange([])}>{tr('清空')}</button>
            </div>
            <div className="profit-multiselect-list">
              {visible.map((option) => (
                <label key={option.id} className="profit-multiselect-item">
                  <input
                    type="checkbox"
                    checked={selectedSet.has(option.id)}
                    onChange={() => {
                      const next = selectedSet.has(option.id)
                        ? selected.filter((id) => id !== option.id)
                        : [...selected, option.id].sort((left, right) => left - right);
                      onChange(next);
                    }}
                  />
                  <span>{option.label}</span>
                  {option.hint && <small>{option.hint}</small>}
                </label>
              ))}
              {visible.length === 0 && <div className="profit-multiselect-empty">{tr('没有匹配项')}</div>}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
