import { useMemo } from 'react'
import { groupAssignablePages } from '../../lib/rolePages'

export default function RolePageChecklist({
  pages = [],
  selectedKeys = [],
  onToggle,
  onSelectAll,
  onClear,
  lockedKeys = null,
  roleName = 'role',
  disabled = false,
  compact = false,
}) {
  const groups = useMemo(() => groupAssignablePages(pages), [pages])
  const selectedSet = useMemo(() => new Set(selectedKeys || []), [selectedKeys])
  const totalCount = useMemo(
    () => groups.reduce((acc, g) => acc + g.pages.length, 0),
    [groups],
  )
  const effectiveSelectedCount = useMemo(() => {
    let count = 0
    for (const g of groups) {
      for (const p of g.pages) {
        if ((lockedKeys && lockedKeys.has(p.key)) || selectedSet.has(p.key)) {
          count += 1
        }
      }
    }
    return count
  }, [groups, lockedKeys, selectedSet])

  return (
    <div className={`role-checklist ${compact ? 'is-compact' : ''}`}>
      <div className="role-checklist-header">
        <div>
          <span className="role-checklist-title">Page access</span>
          <small className="role-checklist-count">
            {effectiveSelectedCount} of {totalCount} selected
          </small>
        </div>
        <div className="role-checklist-actions">
          <button
            type="button"
            className="text-button"
            onClick={onSelectAll}
            disabled={disabled || totalCount === 0 || effectiveSelectedCount === totalCount}
          >
            Select all
          </button>
          <button
            type="button"
            className="text-button"
            onClick={onClear}
            disabled={disabled || totalCount === 0 || effectiveSelectedCount === (lockedKeys?.size || 0)}
          >
            Clear
          </button>
        </div>
      </div>

      {groups.length === 0 ? (
        <p className="upload-help">No assignable pages are available.</p>
      ) : (
        <div className="role-checklist-groups">
          {groups.map((group) => (
            <div className="role-checklist-group" key={group.title}>
              <p className="role-checklist-group-title">{group.title}</p>
              <div className="permission-page-list">
                {group.pages.map((page) => {
                  const locked = Boolean(lockedKeys && lockedKeys.has(page.key))
                  const checked = locked || selectedSet.has(page.key)
                  return (
                    <label className="permission-page-option" key={`${roleName}-${page.key}`}>
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={disabled || locked}
                        onChange={() => onToggle(page.key)}
                        aria-label={`${page.displayName} access for ${roleName}`}
                      />
                      <span className="permission-page-copy">
                        <strong>{page.displayName}</strong>
                        {page.description ? <small>{page.description}</small> : null}
                      </span>
                      {locked ? <span className="permission-default-label">Required</span> : null}
                    </label>
                  )
                })}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
