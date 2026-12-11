import { consumeRateLimit, sendRateLimited } from '../lib/rateLimit.js'
import { requireAnyPageAccess, requirePageAccess, verifyPageCaller } from '../lib/pageAccess.js'
import { contextClient } from '../lib/serverSupabase.js'

const NON_ORG_PAGE_KEYS = new Set([
  'platform-organizations',
  'platform-users',
  'login',
  'signup',
  'forgot-password',
  'auth-callback',
  'platform-login',
  'reset-password',
  'verify-email',
  'change-password',
])

const BUILTIN_ROLE_NAMES = new Set([
  'org_admin',
  'org admin',
  'admin',
  'cleaner',
  'platform_admin',
  'platform admin',
])

const ADMIN_BASE_PAGE_KEYS = new Set([
  'dashboard',
  'room-tasks',
  'bookings',
  'task-management',
  'room-setup',
  'staff-users',
  'access-management',
])

function isOrgRoleManager(profile) {
  return Boolean(profile?.org_id) && ['org_admin', 'admin'].includes(profile?.role)
}

function validateRoleNameInput(name) {
  const trimmed = String(name || '').trim()
  if (trimmed.length < 2 || trimmed.length > 30) {
    return { error: 'Role name must be 2 to 30 characters.' }
  }
  if (BUILTIN_ROLE_NAMES.has(trimmed.toLowerCase())) {
    return { error: 'Role name cannot match a built-in role (org_admin, admin, or cleaner).' }
  }
  return { name: trimmed, error: null }
}

function validateRoleDescriptionInput(description) {
  const trimmed = String(description ?? '').trim()
  if (trimmed.length > 200) {
    return { error: 'Description must be 200 characters or fewer.' }
  }
  return { description: trimmed, error: null }
}

function deriveBaseRole(baseRole, pageKeys) {
  if (baseRole === 'admin' || baseRole === 'cleaner') return baseRole
  if (Array.isArray(pageKeys) && pageKeys.some((k) => ADMIN_BASE_PAGE_KEYS.has(k))) {
    return 'admin'
  }
  return 'cleaner'
}

async function validateAssignablePageKeys(client, pageKeys) {
  if (!Array.isArray(pageKeys) || pageKeys.length > 100 ||
      pageKeys.some((k) => typeof k !== 'string' || !k.trim()) ||
      new Set(pageKeys).size !== pageKeys.length) {
    return { error: 'Invalid role page selection.' }
  }
  if (pageKeys.length === 0) return { pageKeys: [], error: null }
  const { data: catalog, error: catalogError } = await client
    .from('pages')
    .select('key')
    .eq('is_active', true)
  if (catalogError) {
    return { error: 'Could not validate selected pages.' }
  }
  const allowed = new Set(
    (catalog || []).map((p) => p.key).filter((k) => !NON_ORG_PAGE_KEYS.has(k)),
  )
  const invalid = pageKeys.filter((k) => !allowed.has(k))
  if (invalid.length > 0) {
    return { error: 'One or more selected pages cannot be assigned to organization roles.' }
  }
  return { pageKeys, error: null }
}

async function hasAnyOrgAdminPageAccess(caller, keys) {
  if (caller.profile.role === 'platform_admin') return true
  for (const pageKey of keys) {
    const { data: page, error: pageError } = await caller.client
      .from('pages')
      .select('id')
      .eq('key', pageKey)
      .eq('is_active', true)
      .maybeSingle()
    if (pageError) throw pageError
    if (!page) continue
    const { data: allowed, error } = await caller.client.rpc('user_has_page_access', {
      p_user_id: caller.userId,
      p_organization_id: caller.profile.org_id,
      p_page_id: page.id,
    })
    if (error) throw error
    if (allowed === true) return true
  }
  return false
}

async function requireRoleAdminPageAccess(request, response) {
  const caller = await verifyPageCaller(request)
  if (caller.error) {
    response.status(caller.error.status).json({ error: caller.error.message })
    return null
  }
  try {
    const allowed = await hasAnyOrgAdminPageAccess(caller, ['access-management', 'staff-users'])
    if (!allowed) {
      response.status(403).json({ error: 'You do not have access to this page' })
      return null
    }
    return caller
  } catch (error) {
    console.error('role admin page access check failed', error)
    response.status(500).json({ error: 'Page access could not be verified' })
    return null
  }
}

async function resolveOrgSchema(caller) {
  const { data: org, error } = await caller.client
    .from('organizations')
    .select('schema_name')
    .eq('id', caller.profile.org_id)
    .maybeSingle()
  if (error || !org?.schema_name) return null
  return org.schema_name
}

function json(response, status, body) {
  response.setHeader('Content-Type', 'application/json')
  response.status(status).send(body)
}

function isUuid(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
}

function publicPage(page) {
  return {
    id: page.id,
    key: page.key,
    name: page.name,
    route: page.route,
    description: page.description,
    assignableRoles: page.assignable_roles,
  }
}

export async function mePages(request, response) {
  if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' })
  const caller = await verifyPageCaller(request)
  if (caller.error) return json(response, caller.error.status, { error: caller.error.message })

  const { data, error } = await caller.client.rpc('get_user_effective_pages', {
    p_user_id: caller.userId,
  })
  if (error) {
    console.error('me-pages lookup failed', error)
    return json(response, 500, { error: 'Page access could not be loaded' })
  }
  return json(response, 200, { pages: (data || []).map(publicPage) })
}

export async function pages(request, response) {
  if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' })
  const caller = await requireRoleAdminPageAccess(request, response)
  if (!caller) return
  if (!isOrgRoleManager(caller.profile)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const { data: catalog, error: catalogError } = await caller.client
    .from('pages')
    .select('id, key, name, route, description, assignable_roles')
    .eq('is_active', true)
    .order('name')
  if (catalogError) {
    console.error('assignable pages lookup failed', { catalogError })
    return json(response, 500, { error: 'Assignable pages could not be loaded' })
  }

  const assignable = (catalog || []).filter(
    (page) =>
      !NON_ORG_PAGE_KEYS.has(page.key) &&
      page.assignable_roles.some((role) => ['admin', 'cleaner'].includes(role)),
  )
  return json(response, 200, { pages: assignable.map(publicPage) })
}

export async function organizationUsers(request, response) {
  if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' })
  const caller = await requirePageAccess(request, response, 'access-management')
  if (!caller) return
  if (!isOrgRoleManager(caller.profile)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const { data: profiles, error: profileError } = await caller.client
    .from('profiles')
    .select('id, role')
    .eq('org_id', caller.profile.org_id)
    .in('role', ['admin', 'cleaner'])
  if (profileError) {
    console.error('organization page-access profiles lookup failed', profileError)
    return json(response, 500, { error: 'Organization users could not be loaded' })
  }
  const profileById = new Map((profiles || []).map((profile) => [profile.id, profile]))
  const targetIds = [...profileById.keys()]
  if (!targetIds.length) return json(response, 200, { users: [] })

  const [
    usersWithRolesResult,
    { data: catalog, error: catalogError },
    { data: defaults, error: defaultsError },
    { data: overrides, error: overridesError },
  ] = await Promise.all([
    caller.client.rpc('list_organization_users_with_roles', { p_org_id: caller.profile.org_id }),
    caller.client
      .from('pages')
      .select('id, key, name, route, description, assignable_roles')
      .eq('is_active', true)
      .order('name'),
    caller.client.from('role_default_pages').select('role, page_id'),
    caller.client
      .from('user_page_access')
      .select('user_id, page_id, effect')
      .eq('organization_id', caller.profile.org_id)
      .in('user_id', targetIds),
  ])
  let organizationUsers = usersWithRolesResult.data
  let usersError = usersWithRolesResult.error
  if (usersError) {
    const fallback = await caller.client.rpc('list_organization_users', { p_org_id: caller.profile.org_id })
    organizationUsers = fallback.data
    usersError = fallback.error
  }
  if (usersError || catalogError || defaultsError || overridesError) {
    console.error('organization page-access data lookup failed', {
      usersError,
      catalogError,
      defaultsError,
      overridesError,
    })
    return json(response, 500, { error: 'Organization page access could not be loaded' })
  }

  const userDetails = new Map(
    (organizationUsers || []).map((user) => [user.id, user]),
  )
  const defaultSet = new Set(
    (defaults || []).map((item) => `${item.role}:${item.page_id}`),
  )
  const overrideMap = new Map(
    (overrides || []).map((item) => [`${item.user_id}:${item.page_id}`, item.effect]),
  )

  const users = (profiles || []).map((profile) => {
    const detail = userDetails.get(profile.id)
    const rolePageSet = Array.isArray(detail?.role_page_keys)
      ? new Set(detail.role_page_keys)
      : null
    const availablePages = (catalog || []).filter(
      (page) =>
        !NON_ORG_PAGE_KEYS.has(page.key) &&
        (page.assignable_roles.includes(profile.role) || (rolePageSet && rolePageSet.has(page.key))),
    )
    const access = availablePages.map((page) => {
      const effect = overrideMap.get(`${profile.id}:${page.id}`)
      const isDefault = rolePageSet
        ? rolePageSet.has(page.key)
        : defaultSet.has(`${profile.role}:${page.id}`)
      const granted = effect === 'grant' || (effect == null && isDefault)
      return {
        ...publicPage(page),
        isDefault,
        effect: effect || null,
        granted,
      }
    })
    return {
      id: profile.id,
      fullName: detail?.full_name || 'Organization user',
      role: profile.role,
      roleId: detail?.role_id || null,
      roleName: detail?.role_name || null,
      pageIds: access.filter((page) => page.granted).map((page) => page.id),
      pages: access,
    }
  }).sort((left, right) => left.fullName.localeCompare(right.fullName))

  return json(response, 200, { users })
}

export async function setUserPages(request, response) {
  if (request.method !== 'PUT') return json(response, 405, { error: 'Method not allowed' })
  const caller = await requirePageAccess(request, response, 'access-management')
  if (!caller) return
  if (!isOrgRoleManager(caller.profile)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const targetUserId = request.query?.userId
  const pageIds = request.body?.pageIds
  if (!isUuid(targetUserId) || !Array.isArray(pageIds) ||
      pageIds.length > 100 || pageIds.some((id) => !isUuid(id)) ||
      new Set(pageIds).size !== pageIds.length) {
    return json(response, 400, { error: 'Invalid page access selection' })
  }

  const limit = await consumeRateLimit(`page-access:${caller.userId}`, 20, 60 * 1000)
  if (limit.limited) {
    return sendRateLimited(response, limit.retryAfter, {
      error: 'Too many permission changes. Please try again shortly.',
    })
  }

  const { error } = await caller.client.rpc('set_user_page_access', {
    p_actor_id: caller.userId,
    p_target_user_id: targetUserId,
    p_organization_id: caller.profile.org_id,
    p_page_ids: pageIds,
  })
  if (error) {
    console.error('page access update failed', error)
    if (error.code === '42501') {
      return json(response, 403, { error: 'One or more selected pages cannot be assigned' })
    }
    if (error.code === '22023') {
      return json(response, 400, { error: 'Invalid page access selection' })
    }
    return json(response, 500, { error: 'Page access could not be updated' })
  }

  return json(response, 200, { success: true, userId: targetUserId })
}

export async function orgRoles(request, response) {
  if (!['GET', 'POST'].includes(request.method)) {
    return json(response, 405, { error: 'Method not allowed' })
  }
  const caller = await requireRoleAdminPageAccess(request, response)
  if (!caller) return
  if (!isOrgRoleManager(caller.profile)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const schemaName = await resolveOrgSchema(caller)
  if (!schemaName) return json(response, 400, { error: 'Organization schema not found' })
  const userDb = contextClient(caller.auth)

  if (request.method === 'GET') {
    const { data, error } = await userDb.rpc('list_roles', { p_schema: schemaName })
    if (error) {
      console.error('list_roles failed', error)
      return json(response, 500, { error: 'Roles could not be loaded' })
    }
    return json(response, 200, {
      roles: (data || []).map((r) => ({
        id: r.id,
        name: r.name,
        slug: r.slug,
        description: r.description || '',
        baseRole: r.base_role,
        isBuiltin: Boolean(r.is_builtin),
        pageKeys: r.page_keys || [],
        userCount: Number(r.user_count || 0),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
    })
  }

  const { name, description = '', baseRole, pageKeys = [] } = request.body || {}
  const nameCheck = validateRoleNameInput(name)
  if (nameCheck.error) return json(response, 400, { error: nameCheck.error })
  const descCheck = validateRoleDescriptionInput(description)
  if (descCheck.error) return json(response, 400, { error: descCheck.error })
  if (baseRole !== undefined && baseRole !== null && !['admin', 'cleaner'].includes(baseRole)) {
    return json(response, 400, { error: 'Base role must be admin or cleaner' })
  }
  const pagesCheck = await validateAssignablePageKeys(caller.client, pageKeys)
  if (pagesCheck.error) return json(response, 400, { error: pagesCheck.error })

  const effectiveBaseRole = deriveBaseRole(baseRole, pagesCheck.pageKeys)
  const { data: roleId, error: saveError } = await userDb.rpc('create_role', {
    p_schema: schemaName,
    p_name: nameCheck.name,
    p_description: descCheck.description,
    p_base_role: effectiveBaseRole,
    p_page_keys: pagesCheck.pageKeys,
  })
  if (saveError || !roleId) {
    console.error('create_role failed', saveError)
    const isDup = saveError?.code === '23505' || /duplicate|unique|already exists/i.test(saveError?.message || '')
    const msg = isDup
      ? 'A role with that name already exists.'
      : saveError?.message || 'Role could not be created'
    return json(response, isDup ? 409 : 400, { error: msg })
  }

  return json(response, 201, {
    id: roleId,
    name: nameCheck.name,
    description: descCheck.description,
    baseRole: effectiveBaseRole,
    pageKeys: pagesCheck.pageKeys,
  })
}

export async function orgRoleById(request, response) {
  if (!['PUT', 'DELETE'].includes(request.method)) {
    return json(response, 405, { error: 'Method not allowed' })
  }
  const caller = await requireRoleAdminPageAccess(request, response)
  if (!caller) return
  if (!isOrgRoleManager(caller.profile)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const roleId = request.query?.roleId
  if (!isUuid(roleId)) {
    return json(response, 400, { error: 'Invalid role ID' })
  }
  const schemaName = await resolveOrgSchema(caller)
  if (!schemaName) return json(response, 400, { error: 'Organization schema not found' })
  const userDb = contextClient(caller.auth)

  if (request.method === 'DELETE') {
    const { error } = await userDb.rpc('delete_role', {
      p_schema: schemaName,
      p_role_id: roleId,
    })
    if (error) {
      console.error('delete_role failed', error)
      const status = error.code === '23503' ? 409 : error.code === '42501' ? 403 : 400
      return json(response, status, { error: error.message || 'Role could not be deleted' })
    }
    return json(response, 200, { success: true })
  }

  const { name, description, baseRole, pageKeys } = request.body || {}
  const nameCheck = validateRoleNameInput(name)
  if (nameCheck.error) return json(response, 400, { error: nameCheck.error })
  let nextDescription = null
  if (description !== undefined && description !== null) {
    const descCheck = validateRoleDescriptionInput(description)
    if (descCheck.error) return json(response, 400, { error: descCheck.error })
    nextDescription = descCheck.description
  }
  if (baseRole !== undefined && baseRole !== null && !['admin', 'cleaner'].includes(baseRole)) {
    return json(response, 400, { error: 'Base role must be admin or cleaner' })
  }

  let validatedPageKeys = null
  if (pageKeys !== undefined && pageKeys !== null) {
    const pagesCheck = await validateAssignablePageKeys(caller.client, pageKeys)
    if (pagesCheck.error) return json(response, 400, { error: pagesCheck.error })
    validatedPageKeys = pagesCheck.pageKeys
  }

  const resolvedBaseRole =
    baseRole || (validatedPageKeys ? deriveBaseRole(null, validatedPageKeys) : null)

  const { error } = await userDb.rpc('update_role', {
    p_schema: schemaName,
    p_role_id: roleId,
    p_name: nameCheck.name,
    p_description: nextDescription,
    p_base_role: resolvedBaseRole,
    p_page_keys: validatedPageKeys,
  })
  if (error) {
    console.error('update_role failed', error)
    const isDup = error?.code === '23505' || /duplicate|unique|already exists/i.test(error.message || '')
    const msg = isDup
      ? 'A role with that name already exists.'
      : error.message || 'Role could not be updated'
    return json(response, isDup ? 409 : error.code === '42501' ? 403 : 400, { error: msg })
  }
  return json(response, 200, {
    success: true,
    id: roleId,
    name: nameCheck.name,
    description: nextDescription,
    baseRole: resolvedBaseRole,
    pageKeys: validatedPageKeys,
  })
}

export async function setRolePages(request, response) {
  if (request.method !== 'PUT') return json(response, 405, { error: 'Method not allowed' })
  const caller = await requireRoleAdminPageAccess(request, response)
  if (!caller) return
  if (!isOrgRoleManager(caller.profile)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const roleId = request.query?.roleId
  const pageKeys = request.body?.pageKeys
  const pagesCheck = await validateAssignablePageKeys(caller.client, pageKeys)
  if (!isUuid(roleId) || pagesCheck.error) {
    return json(response, 400, { error: pagesCheck.error || 'Invalid role page selection' })
  }

  const schemaName = await resolveOrgSchema(caller)
  if (!schemaName) return json(response, 400, { error: 'Organization schema not found' })
  const userDb = contextClient(caller.auth)

  const { error } = await userDb.rpc('set_role_pages', {
    p_schema: schemaName,
    p_role_id: roleId,
    p_page_keys: pagesCheck.pageKeys,
  })
  if (error) {
    console.error('set_role_pages failed', error)
    return json(response, error.code === '42501' ? 403 : 400, {
      error: error.message || 'Role pages could not be updated',
    })
  }
  return json(response, 200, { success: true, roleId })
}
