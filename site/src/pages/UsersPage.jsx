import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { apiDeleteAuthed, apiGetAuthed, apiPostAuthed } from '../lib/api'
import { useAuth } from '../contexts/AuthContext'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { useConfirm } from '../components/ui/ConfirmProvider'
import { useToast } from '../components/ui/ToastProvider'
import Avatar from '../components/ui/Avatar'
import PageHeader from '../components/ui/PageHeader'
import PasswordInput from '../components/ui/PasswordInput'
import StatCard from '../components/ui/StatCard'
import StatusBadge from '../components/ui/StatusBadge'
import RoleEditorModal from '../components/roles/RoleEditorModal'
import { sidebarLabelForPage } from '../lib/rolePages'
import { friendlyError } from '../lib/format'

function generateClientTempPassword() {
  const bytes = new Uint8Array(12)
  crypto.getRandomValues(bytes)
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%'
  return Array.from(bytes, (b) => chars[b % chars.length]).join('') + 'A1!'
}

function emptyDraft(defaultRoleId = '') {
  return {
    fullName: '',
    email: '',
    nic: '',
    phone: '',
    temporaryPassword: '',
    role: 'cleaner',
    roleId: defaultRoleId,
  }
}

export default function UsersPage() {
  const { profile, schemaName, refreshPageAccess } = useAuth()
  const { revision, triggerRefresh } = useDataRefresh()
  const confirm = useConfirm()
  const { toast } = useToast()
  const [users, setUsers] = useState([])
  const [roles, setRoles] = useState([])
  const [assignablePages, setAssignablePages] = useState([])
  const [pagesLoading, setPagesLoading] = useState(false)
  const [activeTab, setActiveTab] = useState('users')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [draft, setDraft] = useState(null)
  const [roleModal, setRoleModal] = useState({ open: false, mode: 'create', role: null })
  const [busyRoleId, setBusyRoleId] = useState(null)
  const [editingUser, setEditingUser] = useState(null)
  const [editRoleId, setEditRoleId] = useState('')
  const [resetTarget, setResetTarget] = useState(null)
  const [resetPasswordInput, setResetPasswordInput] = useState('')
  const [resetResultPassword, setResetResultPassword] = useState('')
  const [copied, setCopied] = useState(false)
  const [saving, setSaving] = useState(false)
  const [busyUserId, setBusyUserId] = useState(null)
  const [formError, setFormError] = useState('')
  const [success, setSuccess] = useState('')
  const [tempPassword, setTempPassword] = useState('')
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState('all')

  const isOrgManager = ['org_admin', 'admin'].includes(profile?.role)
  const assignableRoles = useMemo(
    () => roles.filter((r) => r.slug !== 'org_admin'),
    [roles],
  )
  const customRoles = useMemo(
    () => roles.filter((r) => !r.isBuiltin),
    [roles],
  )
  const pageLabelByKey = useMemo(
    () => new Map(assignablePages.map((p) => [p.key, sidebarLabelForPage(p)])),
    [assignablePages],
  )

  const visibleUsers = useMemo(() => {
    const term = search.trim().toLowerCase()
    return users.filter((u) => {
      if (roleFilter !== 'all') {
        const matchesRole = u.role_id === roleFilter || u.role === roleFilter
        if (!matchesRole) return false
      }
      if (term) {
        const hay = `${u.full_name || ''} ${u.email || ''} ${u.phone || ''} ${u.role_name || u.role || ''}`.toLowerCase()
        if (!hay.includes(term)) return false
      }
      return true
    })
  }, [users, search, roleFilter])

  async function loadUsers() {
    if (!schemaName) {
      setUsers([])
      setLoading(false)
      return
    }
    setLoading(true)
    setPagesLoading(true)
    setError('')
    const [{ data, error: loadError }, roleRes, pageRes] = await Promise.all([
      supabase.rpc('tenant_users', { p_schema: schemaName }),
      apiGetAuthed('/org/roles').catch(() => ({ roles: [] })),
      apiGetAuthed('/pages').catch(() => ({ pages: [] })),
    ])
    if (loadError) setError(friendlyError(loadError))
    else setUsers(data || [])
    setRoles(Array.isArray(roleRes?.roles) ? roleRes.roles : [])
    setAssignablePages(Array.isArray(pageRes?.pages) ? pageRes.pages : [])
    setPagesLoading(false)
    setLoading(false)
  }

  useEffect(() => {
    if (schemaName) void loadUsers()
  }, [schemaName, revision])

  function openCreate() {
    const cleanerRole = assignableRoles.find((r) => r.slug === 'cleaner') || assignableRoles[0]
    setDraft(emptyDraft(cleanerRole?.id || ''))
    setFormError('')
    setSuccess('')
    setActionError('')
    setTempPassword('')
  }

  function openCreateRole() {
    setActionError('')
    setSuccess('')
    setRoleModal({ open: true, mode: 'create', role: null })
  }

  function openEditRoleModal(role) {
    setActionError('')
    setSuccess('')
    setRoleModal({ open: true, mode: 'edit', role })
  }

  async function handleRoleSaved({ mode, role }) {
    const label = role?.name || 'Custom role'
    const message =
      mode === 'edit'
        ? `Role "${label}" updated.`
        : `Role "${label}" created.`
    toast(message, { tone: 'success' })
    setSuccess(message)
    await loadUsers()
    await refreshPageAccess?.().catch(() => {})
    triggerRefresh?.()
  }

  async function handleDeleteRole(role) {
    if (role.isBuiltin) return
    setActionError('')
    setSuccess('')
    if (role.userCount > 0) {
      const msg = `Cannot delete "${role.name}" because ${role.userCount} user${role.userCount === 1 ? ' is' : 's are'} still assigned to it. Reassign ${role.userCount === 1 ? 'that user' : 'those users'} first.`
      setActionError(msg)
      toast(msg, { tone: 'error' })
      return
    }
    const accepted = await confirm(
      `Delete the "${role.name}" role? This cannot be undone.`,
      { title: 'Delete role', confirmLabel: 'Delete role', tone: 'danger' },
    )
    if (!accepted) return

    setBusyRoleId(role.id)
    try {
      await apiDeleteAuthed(`/org/roles/${encodeURIComponent(role.id)}`)
      const msg = `Role "${role.name}" deleted.`
      setSuccess(msg)
      toast(msg, { tone: 'success' })
      await loadUsers()
      triggerRefresh?.()
    } catch (requestError) {
      const msg = requestError.message || 'Could not delete role.'
      setActionError(msg)
      toast(msg, { tone: 'error' })
    } finally {
      setBusyRoleId(null)
    }
  }

  function openEdit(user) {
    setEditingUser(user)
    setEditRoleId(user.role_id || assignableRoles.find((r) => r.slug === user.role)?.id || '')
    setFormError('')
    setSuccess('')
    setActionError('')
  }

  function openResetDialog(user) {
    setResetTarget(user)
    setResetPasswordInput('')
    setResetResultPassword('')
    setCopied(false)
    setFormError('')
    setActionError('')
    setSuccess('')
  }

  async function copyPassword(value) {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      /* ignore */
    }
  }

  async function createUser(event) {
    event.preventDefault()
    setFormError('')
    setSuccess('')
    if (!draft.fullName.trim() || !draft.email.trim()) {
      setFormError('Complete the name and email fields.')
      return
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(draft.email.trim())) {
      setFormError('Enter a valid email address.')
      return
    }
    const normalizedNic = draft.nic.trim().toUpperCase()
    if (normalizedNic && !/^(?:\d{9}[VX]|\d{12})$/.test(normalizedNic)) {
      setFormError('NIC must be 9 digits followed by V/X, or 12 digits.')
      return
    }
    if (draft.temporaryPassword && draft.temporaryPassword.length < 8) {
      setFormError('Temporary password must be at least 8 characters.')
      return
    }

    const pickedRole = assignableRoles.find((r) => r.id === draft.roleId)
    setSaving(true)
    try {
      const body = await apiPostAuthed('/create-user', {
        fullName: draft.fullName.trim(),
        email: draft.email.trim(),
        nic: normalizedNic || undefined,
        phone: draft.phone.trim() || undefined,
        temporaryPassword: draft.temporaryPassword || undefined,
        role: pickedRole?.baseRole || draft.role || 'cleaner',
        roleId: pickedRole?.id || undefined,
      })
      setDraft(null)
      setSuccess(`Account created for ${draft.email.trim()}.`)
      setTempPassword(body?.tempPassword || '')
      setCopied(false)
      await loadUsers()
      if (body?.message) setSuccess(body.message)
    } catch (requestError) {
      setFormError(requestError.message || 'Could not create user.')
    } finally {
      setSaving(false)
    }
  }

  async function saveRole(event) {
    event.preventDefault()
    setFormError('')
    if (!editingUser || !editRoleId) return
    const picked = assignableRoles.find((r) => r.id === editRoleId)
    const payload = picked
      ? { userId: editingUser.id, roleId: picked.id, role: picked.baseRole }
      : { userId: editingUser.id, role: editRoleId }
    const changed = await runAction('update_role', payload)
    if (changed) setEditingUser(null)
  }

  async function submitResetPassword(event) {
    event.preventDefault()
    if (!resetTarget) return
    setFormError('')
    if (resetPasswordInput && resetPasswordInput.length < 8) {
      setFormError('Temporary password must be at least 8 characters.')
      return
    }
    setBusyUserId(resetTarget.id)
    try {
      const body = await apiPostAuthed('/manage-user', {
        action: 'reset_password',
        userId: resetTarget.id,
        temporaryPassword: resetPasswordInput || undefined,
      })
      setResetResultPassword(body.tempPassword || '')
      setSuccess(body.message || `Password reset for ${resetTarget.full_name}.`)
      await loadUsers()
    } catch (requestError) {
      setFormError(requestError.message || 'Could not reset password.')
    } finally {
      setBusyUserId(null)
    }
  }

  async function runAction(action, payload, confirmationMessage) {
    setActionError('')
    setSuccess('')
    if (confirmationMessage) {
      const accepted = await confirm(confirmationMessage, {
        title: 'Confirm user change',
        confirmLabel: 'Continue',
      })
      if (!accepted) return false
    }

    setBusyUserId(payload.userId || null)
    try {
      const body = await apiPostAuthed('/manage-user', { action, ...payload })
      setSuccess(body.message || 'User updated.')
      setTempPassword(body.tempPassword || '')
      await loadUsers()
      return true
    } catch (requestError) {
      setActionError(requestError.message || 'Could not update user.')
      return false
    } finally {
      setBusyUserId(null)
    }
  }

  return (
    <section className="content-page">
      <PageHeader
        eyebrow="Administration"
        title="Staff & Users"
        subtitle="Manage staff accounts, custom roles, and password resets."
        actions={
          isOrgManager ? (
            <div className="users-header-actions">
              <button
                type="button"
                className="secondary-button maroon-outline-button page-button"
                onClick={openCreateRole}
              >
                + Create role
              </button>
              <button type="button" className="primary-button page-button" onClick={openCreate}>
                + New user
              </button>
            </div>
          ) : null
        }
      />

      <div className="wt-kpi-grid cols-3">
        <StatCard label="Total Accounts" value={users.length} sublabel="In organization" tone="primary" />
        <StatCard label="Cleaning Staff" value={users.filter((u) => u.role === 'cleaner').length} sublabel="Field team" tone="accent" />
        <StatCard label="Admins" value={users.filter((u) => u.role === 'admin' || u.role === 'org_admin').length} sublabel="Operations & Org" tone="info" />
      </div>

      {isOrgManager && (
        <div className="users-tabs-bar">
          <div className="segmented-tabs" role="tablist" aria-label="Staff and roles views">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'users'}
              className={`segmented-tab ${activeTab === 'users' ? 'active' : ''}`}
              onClick={() => {
                setActionError('')
                setActiveTab('users')
              }}
            >
              Staff ({users.length})
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'roles'}
              className={`segmented-tab ${activeTab === 'roles' ? 'active' : ''}`}
              onClick={() => {
                setActionError('')
                setActiveTab('roles')
              }}
            >
              Manage roles ({customRoles.length})
            </button>
          </div>
        </div>
      )}

      {success && <div className="success-banner" role="status">{success}</div>}
      {tempPassword && (
        <div className="success-banner" role="status" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <span>
            Temporary password: <strong>{tempPassword}</strong>. Copy it now — it will not be shown again.
          </span>
          <button type="button" className="secondary-button small-button" onClick={() => void copyPassword(tempPassword)}>
            {copied ? 'Copied' : 'Copy'}
          </button>
        </div>
      )}
      {actionError && <p className="form-error" role="alert">{actionError}</p>}

      {activeTab === 'roles' && isOrgManager ? (
        <section className="roles-panel" aria-label="Custom roles">
          {loading ? (
            <div className="page-state-inline">Loading roles...</div>
          ) : customRoles.length === 0 ? (
            <div className="empty-state">
              <p>No custom roles created yet. Create a role like &ldquo;Supervisor&rdquo; to limit staff to specific pages.</p>
              <button
                type="button"
                className="secondary-button maroon-outline-button"
                onClick={openCreateRole}
              >
                + Create role
              </button>
            </div>
          ) : (
            <div className="template-grid">
              {customRoles.map((role) => {
                const busy = busyRoleId === role.id
                const grantedKeys = Array.isArray(role.pageKeys) ? role.pageKeys : []
                return (
                  <article className="template-card" key={role.id}>
                    <div className="template-card-heading">
                      <div style={{ minWidth: 0 }}>
                        <h3>{role.name}</h3>
                        <p>
                          {role.userCount} {role.userCount === 1 ? 'user' : 'users'} assigned
                        </p>
                        {role.description ? <p className="role-card-desc">{role.description}</p> : null}
                      </div>
                      <StatusBadge status="check_in" label="Custom" showDot={false} />
                    </div>

                    <div className="role-card-pages">
                      {grantedKeys.length === 0 ? (
                        <span className="role-card-empty-pages">No pages granted yet</span>
                      ) : (
                        grantedKeys.map((key) => (
                          <span className="role-page-chip" key={key}>
                            {pageLabelByKey.get(key) || key}
                          </span>
                        ))
                      )}
                    </div>

                    <div className="user-actions">
                      <button
                        type="button"
                        className="secondary-button small-button"
                        onClick={() => openEditRoleModal(role)}
                        disabled={busy}
                      >
                        Edit
                      </button>
                      <button
                        type="button"
                        className="secondary-button small-button danger-button"
                        onClick={() => void handleDeleteRole(role)}
                        disabled={busy}
                        title={
                          role.userCount > 0
                            ? `Reassign ${role.userCount} user(s) first`
                            : 'Delete role'
                        }
                      >
                        {busy ? 'Deleting...' : 'Delete'}
                      </button>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      ) : (
        <>
          {users.length > 0 && (
            <div className="toolbar" style={{ marginBottom: 16 }}>
              <label className="search-field">
                <span className="sr-only">Search users</span>
                <input
                  type="search"
                  placeholder="Search name, email, or role..."
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                />
              </label>
              <select aria-label="Role filter" value={roleFilter} onChange={(event) => setRoleFilter(event.target.value)}>
                <option value="all">All Roles</option>
                {roles.length > 0 ? (
                  roles.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))
                ) : (
                  <>
                    <option value="org_admin">Org Admin</option>
                    <option value="admin">Admin</option>
                    <option value="cleaner">Cleaner</option>
                  </>
                )}
              </select>
              {isOrgManager && (
                <button
                  type="button"
                  className="text-button"
                  onClick={() => setActiveTab('roles')}
                >
                  Manage roles ({customRoles.length})
                </button>
              )}
            </div>
          )}

          {loading ? (
            <div className="page-state-inline">Loading users...</div>
          ) : error ? (
            <div className="empty-state error" role="alert">
              <p>{error}</p>
              <button type="button" className="secondary-button" onClick={loadUsers}>Retry</button>
            </div>
          ) : users.length === 0 ? (
            <div className="empty-state">
              <p>No users in this organization yet.</p>
              {isOrgManager && (
                <button type="button" className="secondary-button" onClick={openCreate}>Create user</button>
              )}
            </div>
          ) : visibleUsers.length === 0 ? (
            <div className="empty-state">
              <p>No users match your search or filter.</p>
            </div>
          ) : (
            <div className="template-grid">
              {visibleUsers.map((user) => {
                const canManage =
                  isOrgManager &&
                  user.id !== profile?.id &&
                  ['admin', 'cleaner'].includes(user.role)
                const busy = busyUserId === user.id
                const roleLabel = user.role_name || user.role

                return (
                  <article className="template-card" key={user.id}>
                    <div className="template-card-heading">
                      <div style={{ display: 'flex', alignItems: 'center', gap: 12, minWidth: 0 }}>
                        <Avatar name={user.full_name} size="md" />
                        <div style={{ minWidth: 0 }}>
                          <h3>{user.full_name}</h3>
                          <p>{user.email || user.id}</p>
                          {user.nic && <p>NIC: {user.nic}</p>}
                          {user.phone && <p>Phone: {user.phone}</p>}
                        </div>
                      </div>
                      <StatusBadge status={user.role === 'cleaner' ? 'active' : 'check_in'} label={roleLabel} showDot={false} />
                    </div>

                    {canManage && (
                      <div className="user-actions">
                        <button
                          type="button"
                          className="secondary-button small-button"
                          onClick={() => openEdit(user)}
                          disabled={busy}
                        >
                          Edit role
                        </button>
                        <button
                          type="button"
                          className="secondary-button small-button"
                          onClick={() => openResetDialog(user)}
                          disabled={busy}
                        >
                          Reset password
                        </button>
                        <button
                          type="button"
                          className="secondary-button small-button danger-button"
                          onClick={() => runAction(
                            'delete',
                            { userId: user.id },
                            `Delete ${user.full_name}? This cannot be undone.`,
                          )}
                          disabled={busy}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          )}
        </>
      )}

      <RoleEditorModal
        open={roleModal.open}
        mode={roleModal.mode}
        role={roleModal.role}
        existingRoles={roles}
        pages={assignablePages}
        pagesLoading={pagesLoading}
        onClose={() => setRoleModal({ open: false, mode: 'create', role: null })}
        onSaved={handleRoleSaved}
      />

      {draft && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setDraft(null)}>
          <section className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="user-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-heading">
              <div><p className="eyebrow">Organization account</p><h2 id="user-title">Create user</h2></div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setDraft(null)}>×</button>
            </div>
            <form className="status-form" onSubmit={createUser} noValidate>
              <div className="form-row-two">
                <div className="form-field">
                  <label htmlFor="user-full-name">Full name</label>
                  <input id="user-full-name" placeholder="e.g. Kasun Perera" value={draft.fullName} onChange={(event) => setDraft((current) => ({ ...current, fullName: event.target.value }))} />
                </div>
                <div className="form-field">
                  <label htmlFor="user-email">Email</label>
                  <input id="user-email" type="email" placeholder="name@company.com" value={draft.email} onChange={(event) => setDraft((current) => ({ ...current, email: event.target.value }))} />
                </div>
              </div>
              <div className="form-row-two">
                <div className="form-field">
                  <label htmlFor="user-nic">NIC (optional)</label>
                  <input
                    id="user-nic"
                    value={draft.nic}
                    onChange={(event) =>
                      setDraft((current) => ({
                        ...current,
                        nic: event.target.value.toUpperCase().replace(/[^0-9VX]/g, '').slice(0, 12),
                      }))
                    }
                    placeholder="9 digits + V/X, or 12 digits"
                  />
                </div>
                <div className="form-field">
                  <label htmlFor="user-phone">Phone (optional)</label>
                  <input id="user-phone" placeholder="07XXXXXXXX" value={draft.phone} onChange={(event) => setDraft((current) => ({ ...current, phone: event.target.value }))} />
                </div>
              </div>
              <div className="password-generate-row">
                <div className="password-generate-input">
                  <PasswordInput
                    id="user-temp-password"
                    label="Temporary password (optional)"
                    value={draft.temporaryPassword}
                    onChange={(event) =>
                      setDraft((current) => ({ ...current, temporaryPassword: event.target.value }))
                    }
                    placeholder="Leave blank to auto-generate"
                    autoComplete="new-password"
                  />
                </div>
                <button
                  type="button"
                  className="secondary-button"
                  onClick={() =>
                    setDraft((current) => ({
                      ...current,
                      temporaryPassword: generateClientTempPassword(),
                    }))
                  }
                >
                  Generate
                </button>
              </div>
              <p className="upload-help">The user will be required to set a new password on their first login.</p>
              <label htmlFor="user-role">Role</label>
              <select
                id="user-role"
                value={draft.roleId || draft.role}
                onChange={(event) => {
                  const val = event.target.value
                  const matched = assignableRoles.find((r) => r.id === val)
                  setDraft((current) => ({
                    ...current,
                    roleId: matched ? matched.id : '',
                    role: matched ? matched.baseRole : val,
                  }))
                }}
              >
                {assignableRoles.length > 0 ? (
                  assignableRoles.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))
                ) : (
                  <>
                    <option value="cleaner">Cleaner</option>
                    <option value="admin">Admin</option>
                  </>
                )}
              </select>
              {formError && <p className="form-error" role="alert">{formError}</p>}
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setDraft(null)}>Cancel</button>
                <button type="submit" className="primary-button" disabled={saving}>
                  {saving ? 'Creating...' : 'Create user'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {editingUser && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setEditingUser(null)}>
          <section className="modal-sheet confirm-sheet" role="dialog" aria-modal="true" aria-labelledby="edit-role-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-heading">
              <div><p className="eyebrow">Organization account</p><h2 id="edit-role-title">Edit role</h2></div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setEditingUser(null)}>×</button>
            </div>
            <form className="status-form" onSubmit={saveRole}>
              <p className="confirm-body">Choose a new role for {editingUser.full_name}.</p>
              <label htmlFor="edit-user-role">Role</label>
              <select id="edit-user-role" value={editRoleId} onChange={(event) => setEditRoleId(event.target.value)}>
                {assignableRoles.length > 0 ? (
                  assignableRoles.map((r) => (
                    <option key={r.id} value={r.id}>{r.name}</option>
                  ))
                ) : (
                  <>
                    <option value="cleaner">Cleaner</option>
                    <option value="admin">Admin</option>
                  </>
                )}
              </select>
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setEditingUser(null)}>Cancel</button>
                <button type="submit" className="primary-button" disabled={busyUserId === editingUser.id}>
                  {busyUserId === editingUser.id ? 'Saving...' : 'Save role'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {resetTarget && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setResetTarget(null)}>
          <section className="modal-sheet confirm-sheet" role="dialog" aria-modal="true" aria-labelledby="reset-pw-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <p className="eyebrow">Password reset</p>
                <h2 id="reset-pw-title">Reset password for {resetTarget.full_name}</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setResetTarget(null)}>×</button>
            </div>

            {resetResultPassword ? (
              <div className="status-form">
                <div className="success-banner" role="status">
                  Temporary password: <strong>{resetResultPassword}</strong>
                </div>
                <p className="upload-help">
                  Copy this password now and share it securely. It will not be shown again, and the user will be forced to set a new password on next login.
                </p>
                <div className="modal-actions">
                  <button type="button" className="secondary-button" onClick={() => void copyPassword(resetResultPassword)}>
                    {copied ? 'Copied' : 'Copy password'}
                  </button>
                  <button type="button" className="primary-button" onClick={() => setResetTarget(null)}>
                    Done
                  </button>
                </div>
              </div>
            ) : (
              <form className="status-form" onSubmit={submitResetPassword} noValidate>
                <p className="confirm-body">
                  The current password for <strong>{resetTarget.email || resetTarget.full_name}</strong> will stop working immediately, and they will be required to choose a new password on next login.
                </p>
                <div className="password-generate-row">
                  <div className="password-generate-input">
                    <PasswordInput
                      id="reset-temp-password"
                      label="Temporary password (optional)"
                      value={resetPasswordInput}
                      onChange={(event) => setResetPasswordInput(event.target.value)}
                      placeholder="Leave blank to auto-generate"
                      autoComplete="new-password"
                    />
                  </div>
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setResetPasswordInput(generateClientTempPassword())}
                  >
                    Generate
                  </button>
                </div>
                {formError && <p className="form-error" role="alert">{formError}</p>}
                <div className="modal-actions">
                  <button type="button" className="secondary-button" onClick={() => setResetTarget(null)}>Cancel</button>
                  <button type="submit" className="primary-button" disabled={busyUserId === resetTarget.id}>
                    {busyUserId === resetTarget.id ? 'Resetting...' : 'Reset password'}
                  </button>
                </div>
              </form>
            )}
          </section>
        </div>
      )}
    </section>
  )
}
