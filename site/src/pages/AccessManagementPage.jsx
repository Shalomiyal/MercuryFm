import { useEffect, useMemo, useState } from 'react'
import Avatar from '../components/ui/Avatar'
import PageHeader from '../components/ui/PageHeader'
import StatusBadge from '../components/ui/StatusBadge'
import { useConfirm } from '../components/ui/ConfirmProvider'
import { apiDeleteAuthed, apiGetAuthed, apiPostAuthed, apiPutAuthed } from '../lib/api'

const ORG_ADMIN_LOCKED_KEYS = new Set(['staff-users', 'access-management'])

export default function AccessManagementPage() {
  const confirm = useConfirm()
  const [users, setUsers] = useState([])
  const [pages, setPages] = useState([])
  const [roles, setRoles] = useState([])
  const [selectedByUser, setSelectedByUser] = useState({})
  const [selectedPagesByRole, setSelectedPagesByRole] = useState({})
  const [newRoleName, setNewRoleName] = useState('')
  const [newRoleBase, setNewRoleBase] = useState('cleaner')
  const [creatingRole, setCreatingRole] = useState(false)
  const [renamingRole, setRenamingRole] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const [savingRoleId, setSavingRoleId] = useState(null)
  const [roleFilter, setRoleFilter] = useState('all')
  const [userFilter, setUserFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const [savingUserId, setSavingUserId] = useState(null)

  async function loadAccess() {
    setLoading(true)
    setError('')
    try {
      const [userResult, pageResult, roleResult] = await Promise.all([
        apiGetAuthed('/org/users'),
        apiGetAuthed('/pages'),
        apiGetAuthed('/org/roles').catch(() => ({ roles: [] })),
      ])
      const nextUsers = userResult.users || []
      const nextRoles = Array.isArray(roleResult?.roles) ? roleResult.roles : []
      setUsers(nextUsers)
      setPages(pageResult.pages || [])
      setRoles(nextRoles)
      setSelectedByUser(
        Object.fromEntries(nextUsers.map((user) => [user.id, user.pageIds || []])),
      )
      setSelectedPagesByRole(
        Object.fromEntries(nextRoles.map((role) => [role.id, role.pageKeys || []])),
      )
    } catch (requestError) {
      setError(requestError.message || 'Access settings could not be loaded.')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadAccess()
  }, [])

  async function createRole(event) {
    event.preventDefault()
    const trimmed = newRoleName.trim()
    if (!trimmed) {
      setError('Enter a role name.')
      return
    }
    setCreatingRole(true)
    setError('')
    setSuccess('')
    try {
      await apiPostAuthed('/org/roles', {
        name: trimmed,
        baseRole: newRoleBase,
      })
      setNewRoleName('')
      setSuccess(`Role "${trimmed}" created. Select its allowed pages below.`)
      await loadAccess()
    } catch (requestError) {
      setError(requestError.message || 'Could not create role.')
    } finally {
      setCreatingRole(false)
    }
  }

  async function submitRename(event) {
    event.preventDefault()
    if (!renamingRole) return
    const trimmed = renameValue.trim()
    if (!trimmed) {
      setError('Enter a role name.')
      return
    }
    setSavingRoleId(renamingRole.id)
    setError('')
    setSuccess('')
    try {
      await apiPutAuthed(`/org/roles/${encodeURIComponent(renamingRole.id)}`, {
        name: trimmed,
        baseRole: renamingRole.baseRole || 'cleaner',
      })
      setRenamingRole(null)
      setRenameValue('')
      setSuccess(`Role renamed to "${trimmed}".`)
      await loadAccess()
    } catch (requestError) {
      setError(requestError.message || 'Could not rename role.')
    } finally {
      setSavingRoleId(null)
    }
  }

  async function removeRole(role) {
    if (role.isBuiltin) return
    if (role.userCount > 0) {
      setError(`Cannot delete "${role.name}" because ${role.userCount} user(s) are still assigned to it. Reassign those users first.`)
      return
    }
    const accepted = await confirm(
      `Delete the "${role.name}" role? This cannot be undone.`,
      { title: 'Delete role', confirmLabel: 'Delete role', tone: 'danger' },
    )
    if (!accepted) return

    setSavingRoleId(role.id)
    setError('')
    setSuccess('')
    try {
      await apiDeleteAuthed(`/org/roles/${encodeURIComponent(role.id)}`)
      setSuccess(`Role "${role.name}" deleted.`)
      await loadAccess()
    } catch (requestError) {
      setError(requestError.message || 'Could not delete role.')
    } finally {
      setSavingRoleId(null)
    }
  }

  function toggleRolePage(role, pageKey) {
    if (role.slug === 'org_admin' && ORG_ADMIN_LOCKED_KEYS.has(pageKey)) {
      return
    }
    setSuccess('')
    setSelectedPagesByRole((current) => {
      const selected = new Set(current[role.id] || [])
      if (selected.has(pageKey)) selected.delete(pageKey)
      else selected.add(pageKey)
      return { ...current, [role.id]: [...selected] }
    })
  }

  async function saveRolePages(role) {
    const pageKeys = selectedPagesByRole[role.id] || []
    setSavingRoleId(role.id)
    setError('')
    setSuccess('')
    try {
      await apiPutAuthed(`/org/roles/${encodeURIComponent(role.id)}/pages`, { pageKeys })
      setSuccess(`Page privileges updated for role "${role.name}".`)
      await loadAccess()
    } catch (requestError) {
      setError(requestError.message || 'Could not save role pages.')
    } finally {
      setSavingRoleId(null)
    }
  }

  const roleFilteredUsers = useMemo(
    () => users.filter((user) => roleFilter === 'all' || user.role === roleFilter),
    [users, roleFilter],
  )
  const visibleUsers = useMemo(
    () => roleFilteredUsers.filter((user) => userFilter === 'all' || user.id === userFilter),
    [roleFilteredUsers, userFilter],
  )

  function togglePage(userId, pageId) {
    setSuccess('')
    setSelectedByUser((current) => {
      const selected = new Set(current[userId] || [])
      if (selected.has(pageId)) selected.delete(pageId)
      else selected.add(pageId)
      return { ...current, [userId]: [...selected] }
    })
  }

  async function saveUser(user) {
    const pageIds = selectedByUser[user.id] || []
    const accepted = await confirm(
      `Save page access for ${user.fullName}? Pages unchecked here will no longer be available to this user.`,
      { title: 'Confirm page access', confirmLabel: 'Save access', tone: 'neutral' },
    )
    if (!accepted) return

    setSavingUserId(user.id)
    setError('')
    setSuccess('')
    try {
      await apiPutAuthed(`/org/users/${encodeURIComponent(user.id)}/pages`, { pageIds })
      setSuccess(`Page access updated for ${user.fullName}.`)
      await loadAccess()
    } catch (requestError) {
      setError(requestError.message || 'Page access could not be saved.')
    } finally {
      setSavingUserId(null)
    }
  }

  return (
    <section className="content-page">
      <PageHeader
        eyebrow="Administration"
        title="Access Management"
        subtitle="Choose which organization pages each admin or cleaner can open."
      />

      <div className="permission-note">
        Role defaults are shown as selected. Other organization pages start unchecked,
        and Access Management stays org-admin-only. Changes take effect on the user's next request.
      </div>

      <div className="toolbar permission-toolbar">
        <label>
          <span>Filter by role</span>
          <select
            aria-label="Filter users by role"
            value={roleFilter}
            onChange={(event) => {
              setRoleFilter(event.target.value)
              setUserFilter('all')
            }}
          >
            <option value="all">All roles</option>
            <option value="admin">Admin</option>
            <option value="cleaner">Cleaner</option>
          </select>
        </label>
        <label>
          <span>Filter by user</span>
          <select
            aria-label="Filter by user"
            value={userFilter}
            onChange={(event) => setUserFilter(event.target.value)}
            disabled={loading || roleFilteredUsers.length === 0}
          >
            <option value="all">All users</option>
            {roleFilteredUsers.map((user) => (
              <option value={user.id} key={user.id}>
                {user.fullName} ({user.role})
              </option>
            ))}
          </select>
        </label>
        <button type="button" className="secondary-button" onClick={() => void loadAccess()} disabled={loading}>
          Refresh
        </button>
      </div>

      {success && <div className="success-banner" role="status">{success}</div>}
      {error && <div className="form-error" role="alert">{error}</div>}

      {!loading && roles.length > 0 && (
        <section style={{ marginBottom: 28 }}>
          <div className="panel-heading" style={{ marginBottom: 12 }}>
            <div>
              <p className="eyebrow">Custom & built-in roles</p>
              <h2>Roles</h2>
            </div>
          </div>

          <form
            onSubmit={createRole}
            className="toolbar permission-toolbar"
            style={{ marginBottom: 16, alignItems: 'flex-end' }}
          >
            <label>
              <span>New role name</span>
              <input
                type="text"
                placeholder="e.g. Supervisor, Front Desk"
                value={newRoleName}
                onChange={(e) => setNewRoleName(e.target.value)}
                maxLength={60}
              />
            </label>
            <label>
              <span>Base type</span>
              <select
                aria-label="New role base type"
                value={newRoleBase}
                onChange={(e) => setNewRoleBase(e.target.value)}
              >
                <option value="cleaner">Staff / Cleaner</option>
                <option value="admin">Operations / Admin</option>
              </select>
            </label>
            <button type="submit" className="primary-button" disabled={creatingRole}>
              {creatingRole ? 'Creating...' : '+ Create role'}
            </button>
          </form>

          <div className="permission-user-list">
            {roles.map((role) => {
              const selectedKeys = new Set(selectedPagesByRole[role.id] || [])
              const originalKeys = new Set(role.pageKeys || [])
              const changed =
                selectedKeys.size !== originalKeys.size ||
                [...originalKeys].some((k) => !selectedKeys.has(k))
              const busy = savingRoleId === role.id

              return (
                <article className="permission-user-card" key={role.id}>
                  <header className="permission-user-heading">
                    <div>
                      <h3>{role.name}</h3>
                      <p>
                        {role.isBuiltin ? 'Built-in role' : 'Custom role'} · {role.userCount}{' '}
                        {role.userCount === 1 ? 'user' : 'users'}
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                      <StatusBadge
                        status={role.baseRole === 'admin' ? 'check_in' : 'active'}
                        label={role.isBuiltin ? 'Built-in' : 'Custom'}
                        showDot={false}
                      />
                      {!role.isBuiltin && (
                        <>
                          <button
                            type="button"
                            className="secondary-button small-button"
                            disabled={busy}
                            onClick={() => {
                              setRenamingRole(role)
                              setRenameValue(role.name)
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            className="secondary-button small-button danger-button"
                            disabled={busy}
                            title={
                              role.userCount > 0
                                ? `Reassign ${role.userCount} user(s) before deleting`
                                : 'Delete role'
                            }
                            onClick={() => void removeRole(role)}
                          >
                            Delete
                          </button>
                        </>
                      )}
                    </div>
                  </header>

                  <div className="permission-page-list">
                    {pages.map((page) => {
                      const locked = role.slug === 'org_admin' && ORG_ADMIN_LOCKED_KEYS.has(page.key)
                      const checked = locked || selectedKeys.has(page.key)
                      return (
                        <label className="permission-page-option" key={`${role.id}-${page.key}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={locked}
                            onChange={() => toggleRolePage(role, page.key)}
                            aria-label={`${page.name} access for role ${role.name}`}
                          />
                          <span className="permission-page-copy">
                            <strong>{page.name}</strong>
                            <small>{page.description}</small>
                          </span>
                          {locked && <span className="permission-default-label">Required</span>}
                        </label>
                      )
                    })}
                  </div>

                  <footer className="permission-user-actions">
                    <span>{selectedKeys.size} page{selectedKeys.size === 1 ? '' : 's'} allowed</span>
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => void saveRolePages(role)}
                      disabled={!changed || busy}
                    >
                      {busy ? 'Saving...' : 'Save role pages'}
                    </button>
                  </footer>
                </article>
              )
            })}
          </div>
        </section>
      )}

      {renamingRole && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setRenamingRole(null)}>
          <section
            className="modal-sheet confirm-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="rename-role-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">Roles</p>
                <h2 id="rename-role-title">Rename role</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setRenamingRole(null)}>×</button>
            </div>
            <form className="status-form" onSubmit={submitRename}>
              <label htmlFor="rename-role-input">Role name</label>
              <input
                id="rename-role-input"
                value={renameValue}
                onChange={(e) => setRenameValue(e.target.value)}
                maxLength={60}
                required
              />
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setRenamingRole(null)}>Cancel</button>
                <button type="submit" className="primary-button" disabled={savingRoleId === renamingRole.id}>
                  {savingRoleId === renamingRole.id ? 'Saving...' : 'Save name'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {loading ? (
        <div className="page-state-inline">Loading access settings...</div>
      ) : error ? null : visibleUsers.length === 0 ? (
        <div className="empty-state">
          <p>
            {users.length
              ? 'No users match the selected filters.'
              : 'There are no admins or cleaners in this organization yet.'}
          </p>
        </div>
      ) : (
        <div className="permission-user-list">
          {visibleUsers.map((user) => {
            const selected = new Set(selectedByUser[user.id] || [])
            const availablePages = pages.filter(
              (page) =>
                page.assignableRoles.includes(user.role) &&
                user.pages.some((userPage) => userPage.id === page.id),
            )
            const changed = selected.size !== user.pageIds.length ||
              user.pageIds.some((pageId) => !selected.has(pageId))

            return (
              <article className="permission-user-card" key={user.id}>
                <header className="permission-user-heading">
                  <div className="permission-user-identity">
                    <Avatar name={user.fullName} size="md" />
                    <div>
                      <h3>{user.fullName}</h3>
                      <p>Page access for this account</p>
                    </div>
                  </div>
                  <StatusBadge
                    status={user.role === 'admin' ? 'check_in' : 'active'}
                    label={user.role}
                    showDot={false}
                  />
                </header>

                <div className="permission-page-list">
                  {availablePages.map((page) => {
                    const checked = selected.has(page.id)
                    const defaultPage = user.pages.find((userPage) => userPage.id === page.id)?.isDefault
                    return (
                      <label className="permission-page-option" key={page.id}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => togglePage(user.id, page.id)}
                          aria-label={`${page.name} access for ${user.fullName}`}
                        />
                        <span className="permission-page-copy">
                          <strong>{page.name}</strong>
                          <small>{page.description}</small>
                        </span>
                        {defaultPage && <span className="permission-default-label">Role default</span>}
                      </label>
                    )
                  })}
                </div>

                <footer className="permission-user-actions">
                  <span>{selected.size} page{selected.size === 1 ? '' : 's'} selected</span>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => void saveUser(user)}
                    disabled={!changed || savingUserId === user.id}
                  >
                    {savingUserId === user.id ? 'Saving...' : 'Save access'}
                  </button>
                </footer>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}
