import { useEffect, useMemo, useState } from 'react'
import Avatar from '../components/ui/Avatar'
import PageHeader from '../components/ui/PageHeader'
import StatusBadge from '../components/ui/StatusBadge'
import { useConfirm } from '../components/ui/ConfirmProvider'
import { apiGetAuthed, apiPutAuthed } from '../lib/api'

export default function AccessManagementPage() {
  const confirm = useConfirm()
  const [users, setUsers] = useState([])
  const [pages, setPages] = useState([])
  const [selectedByUser, setSelectedByUser] = useState({})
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
      const [userResult, pageResult] = await Promise.all([
        apiGetAuthed('/org/users'),
        apiGetAuthed('/pages'),
      ])
      const nextUsers = userResult.users || []
      setUsers(nextUsers)
      setPages(pageResult.pages || [])
      setSelectedByUser(
        Object.fromEntries(nextUsers.map((user) => [user.id, user.pageIds || []])),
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
