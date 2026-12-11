export const BUILTIN_ROLE_NAMES = new Set([
  'org_admin',
  'org admin',
  'admin',
  'cleaner',
  'platform_admin',
  'platform admin',
])

export const LOCKED_ADMIN_PAGE_KEYS = new Set(['staff-users', 'access-management'])

const ADMIN_BASE_PAGE_KEYS = new Set([
  'dashboard',
  'room-tasks',
  'bookings',
  'task-management',
  'room-setup',
  'staff-users',
  'access-management',
])

const PAGE_GROUP_CONFIG = [
  {
    title: 'Main',
    items: [
      { key: 'dashboard', label: 'Dashboard' },
      { key: 'room-tasks', label: 'Room Tasks' },
      { key: 'bookings', label: 'Bookings' },
      { key: 'task-management', label: 'Task Management' },
      { key: 'task-tracking', label: 'Task Tracking' },
      { key: 'attendance', label: 'Attendance' },
      { key: 'task-feed', label: 'Task Chat' },
    ],
  },
  {
    title: 'Administration',
    items: [
      { key: 'room-setup', label: 'Room & Branch Setup' },
      { key: 'staff-users', label: 'Staff & Users' },
      { key: 'access-management', label: 'Access Management' },
    ],
  },
  {
    title: 'Staff pages',
    items: [
      { key: 'cleaner-tasks', label: 'Cleaner Tasks' },
      { key: 'cleaner-history', label: 'Cleaner History' },
    ],
  },
]

const PAGE_LABEL_BY_KEY = new Map(
  PAGE_GROUP_CONFIG.flatMap((group) => group.items.map((item) => [item.key, item.label])),
)

export function sidebarLabelForPage(page) {
  return PAGE_LABEL_BY_KEY.get(page?.key) || page?.name || page?.key || ''
}

export function groupAssignablePages(pages = []) {
  const byKey = new Map((pages || []).map((page) => [page.key, page]))
  const used = new Set()
  const groups = []

  for (const group of PAGE_GROUP_CONFIG) {
    const items = []
    for (const def of group.items) {
      const page = byKey.get(def.key)
      if (page) {
        items.push({ ...page, displayName: def.label || page.name })
        used.add(page.key)
      }
    }
    if (items.length > 0) {
      groups.push({ title: group.title, pages: items })
    }
  }

  const remaining = (pages || [])
    .filter((page) => !used.has(page.key))
    .map((page) => ({ ...page, displayName: page.name || page.key }))
  if (remaining.length > 0) {
    groups.push({ title: 'Other', pages: remaining })
  }

  return groups
}

export function validateRoleName(rawName, existingRoles = [], editingRoleId = null) {
  const trimmed = String(rawName || '').trim()
  if (trimmed.length < 2 || trimmed.length > 30) {
    return { valid: false, value: trimmed, error: 'Role name must be 2 to 30 characters.' }
  }
  if (BUILTIN_ROLE_NAMES.has(trimmed.toLowerCase())) {
    return {
      valid: false,
      value: trimmed,
      error: 'Role name cannot match a built-in role (org_admin, admin, or cleaner).',
    }
  }
  const duplicate = (existingRoles || []).find(
    (role) => role.id !== editingRoleId && String(role.name || '').trim().toLowerCase() === trimmed.toLowerCase(),
  )
  if (duplicate) {
    return {
      valid: false,
      value: trimmed,
      error: `A role named "${duplicate.name}" already exists in this organization.`,
    }
  }
  return { valid: true, value: trimmed, error: '' }
}

export function deriveBaseRoleFromPages(pageKeys = []) {
  return (pageKeys || []).some((key) => ADMIN_BASE_PAGE_KEYS.has(key)) ? 'admin' : 'cleaner'
}

export async function fetchCleanerEligibleMembers(orgDb, { activeOnly = true } = {}) {
  let query = orgDb
    .from('members')
    .select('id, full_name, role, role_id, is_active')
    .order('full_name')
  if (activeOnly) query = query.eq('is_active', true)

  const [membersRes, rolePagesRes] = await Promise.all([
    query,
    orgDb.from('role_pages').select('role_id, page_key').eq('page_key', 'cleaner-tasks'),
  ])

  if (membersRes.error) {
    // Fallback for schemas before role_id existed
    let fallbackQuery = orgDb
      .from('members')
      .select('id, full_name, role, is_active')
      .eq('role', 'cleaner')
      .order('full_name')
    if (activeOnly) fallbackQuery = fallbackQuery.eq('is_active', true)
    return fallbackQuery
  }

  const cleanerRoleIds = new Set(
    !rolePagesRes.error && Array.isArray(rolePagesRes.data)
      ? rolePagesRes.data.map((row) => row.role_id)
      : [],
  )

  const filtered = (membersRes.data || []).filter(
    (member) => member.role === 'cleaner' || (member.role_id && cleanerRoleIds.has(member.role_id)),
  )
  return { data: filtered, error: null }
}
