import { useEffect, useState } from 'react'
import { apiPostAuthed, apiPutAuthed } from '../../lib/api'
import { deriveBaseRoleFromPages, validateRoleName } from '../../lib/rolePages'
import RolePageChecklist from './RolePageChecklist'

export default function RoleEditorModal({
  open,
  mode = 'create',
  role = null,
  existingRoles = [],
  pages = [],
  pagesLoading = false,
  onClose,
  onSaved,
}) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [pageKeys, setPageKeys] = useState([])
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open) return
    if (mode === 'edit' && role) {
      setName(role.name || '')
      setDescription(role.description || '')
      setPageKeys(Array.isArray(role.pageKeys) ? role.pageKeys : [])
    } else {
      setName('')
      setDescription('')
      setPageKeys([])
    }
    setError('')
    setSaving(false)
  }, [open, mode, role])

  if (!open) return null

  const isEdit = mode === 'edit' && Boolean(role)

  function toggleKey(pageKey) {
    setError('')
    setPageKeys((current) =>
      current.includes(pageKey)
        ? current.filter((k) => k !== pageKey)
        : [...current, pageKey],
    )
  }

  function selectAll() {
    setError('')
    setPageKeys((pages || []).map((p) => p.key))
  }

  function clearAll() {
    setError('')
    setPageKeys([])
  }

  async function handleSubmit(event) {
    event.preventDefault()
    if (saving) return
    setError('')

    const nameCheck = validateRoleName(name, existingRoles, isEdit ? role.id : null)
    if (!nameCheck.valid) {
      setError(nameCheck.error)
      return
    }

    const trimmedDesc = description.trim()
    if (trimmedDesc.length > 200) {
      setError('Description must be 200 characters or fewer.')
      return
    }

    const baseRole = deriveBaseRoleFromPages(pageKeys)
    setSaving(true)
    try {
      if (isEdit) {
        const result = await apiPutAuthed(`/org/roles/${encodeURIComponent(role.id)}`, {
          name: nameCheck.value,
          description: trimmedDesc,
          baseRole,
          pageKeys,
        })
        await onSaved?.({
          mode: 'edit',
          role: { ...role, ...result, name: nameCheck.value, description: trimmedDesc, pageKeys },
        })
      } else {
        const result = await apiPostAuthed('/org/roles', {
          name: nameCheck.value,
          description: trimmedDesc,
          baseRole,
          pageKeys,
        })
        await onSaved?.({
          mode: 'create',
          role: { ...result, name: nameCheck.value, description: trimmedDesc, pageKeys },
        })
      }
      onClose?.()
    } catch (requestError) {
      const msg = requestError?.message || ''
      if (/failed to fetch|network/i.test(msg)) {
        setError('Network error while saving the role. Please check your connection and try again.')
      } else {
        setError(msg || 'Could not save role.')
      }
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={() => {
        if (!saving) onClose?.()
      }}
    >
      <section
        className="modal-sheet role-editor-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="role-editor-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <p className="eyebrow">{isEdit ? 'Edit custom role' : 'Custom role'}</p>
            <h2 id="role-editor-title">{isEdit ? 'Edit role' : 'Create role'}</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            disabled={saving}
            onClick={() => onClose?.()}
          >
            ×
          </button>
        </div>

        <form className="status-form role-editor-form" onSubmit={handleSubmit} noValidate>
          <div className="role-editor-fields">
            <div className="role-editor-field">
              <label htmlFor="role-editor-name">Role name</label>
              <input
                id="role-editor-name"
                placeholder="e.g. Supervisor, Front Desk"
                value={name}
                onChange={(event) => {
                  setError('')
                  setName(event.target.value)
                }}
                minLength={2}
                maxLength={30}
                disabled={saving}
                required
              />
            </div>

            <div className="role-editor-field">
              <label htmlFor="role-editor-description">Short description (optional)</label>
              <input
                id="role-editor-description"
                placeholder="e.g. Monitors live task progress and work feed"
                value={description}
                onChange={(event) => {
                  setError('')
                  setDescription(event.target.value)
                }}
                maxLength={200}
                disabled={saving}
              />
            </div>
          </div>

          {pagesLoading ? (
            <div className="page-state-inline">Loading available pages...</div>
          ) : (
            <RolePageChecklist
              pages={pages}
              selectedKeys={pageKeys}
              onToggle={toggleKey}
              onSelectAll={selectAll}
              onClear={clearAll}
              roleName={name.trim() || 'new role'}
              disabled={saving}
              compact
            />
          )}

          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : null}

          <div className="modal-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={saving}
              onClick={() => onClose?.()}
            >
              Cancel
            </button>
            <button type="submit" className="primary-button" disabled={saving || pagesLoading}>
              {saving ? 'Saving...' : 'Save role'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}
