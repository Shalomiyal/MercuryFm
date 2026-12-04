import { consumeRateLimit, sendRateLimited } from '../lib/rateLimit.js'
import { requirePageAccess, verifyPageCaller } from '../lib/pageAccess.js'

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
  const caller = await requirePageAccess(request, response, 'access-management')
  if (!caller) return
  if (caller.profile.role !== 'org_admin' || !caller.profile.org_id) {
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
    (page) => page.assignable_roles.some((role) => ['admin', 'cleaner'].includes(role)),
  )
  return json(response, 200, { pages: assignable.map(publicPage) })
}

export async function organizationUsers(request, response) {
  if (request.method !== 'GET') return json(response, 405, { error: 'Method not allowed' })
  const caller = await requirePageAccess(request, response, 'access-management')
  if (!caller) return
  if (caller.profile.role !== 'org_admin' || !caller.profile.org_id) {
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
    { data: organizationUsers, error: usersError },
    { data: catalog, error: catalogError },
    { data: defaults, error: defaultsError },
    { data: overrides, error: overridesError },
  ] = await Promise.all([
    caller.client.rpc('list_organization_users', { p_org_id: caller.profile.org_id }),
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
    const availablePages = (catalog || []).filter(
      (page) =>
        page.assignable_roles.includes(profile.role),
    )
    const access = availablePages.map((page) => {
      const effect = overrideMap.get(`${profile.id}:${page.id}`)
      const isDefault = defaultSet.has(`${profile.role}:${page.id}`)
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
  if (caller.profile.role !== 'org_admin' || !caller.profile.org_id) {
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
