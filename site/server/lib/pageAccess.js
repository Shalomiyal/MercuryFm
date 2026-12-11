import { getAdminClient, verifyUser } from './serverSupabase.js'

export async function verifyPageCaller(request) {
  const { client, error: configError } = getAdminClient()
  if (configError) {
    return { error: { status: 500, message: 'Server authentication is not configured' } }
  }

  const { auth, userId, error: authError } = await verifyUser(request)
  if (authError) return { error: authError }

  const { data: profile, error: profileError } = await client
    .from('profiles')
    .select('id, role, org_id')
    .eq('id', userId)
    .maybeSingle()
  if (profileError || !profile) {
    console.error('page access profile lookup failed', profileError)
    return { error: { status: 403, message: 'Account profile could not be verified' } }
  }

  return { client, auth, userId, profile, error: null }
}

export async function requirePageAccess(request, response, pageKey) {
  const caller = await verifyPageCaller(request)
  if (caller.error) {
    response.status(caller.error.status).json({ error: caller.error.message })
    return null
  }
  if (caller.profile.role === 'platform_admin') return caller

  const { data: page, error: pageError } = await caller.client
    .from('pages')
    .select('id')
    .eq('key', pageKey)
    .eq('is_active', true)
    .maybeSingle()
  if (pageError) {
    console.error('page catalog lookup failed', { pageKey, error: pageError })
    response.status(500).json({ error: 'Page access could not be verified' })
    return null
  }
  if (!page) {
    response.status(403).json({ error: 'You do not have access to this page' })
    return null
  }

  const { data: allowed, error } = await caller.client.rpc('user_has_page_access', {
    p_user_id: caller.userId,
    p_organization_id: caller.profile.org_id,
    p_page_id: page.id,
  })

  if (error || typeof allowed !== 'boolean') {
    console.error('page access check failed', { pageKey, error })
    response.status(500).json({ error: 'Page access could not be verified' })
    return null
  }
  if (!allowed) {
    response.status(403).json({ error: 'You do not have access to this page' })
    return null
  }

  return caller
}

export async function requireAnyPageAccess(request, response, pageKeys) {
  const caller = await verifyPageCaller(request)
  if (caller.error) {
    response.status(caller.error.status).json({ error: caller.error.message })
    return null
  }
  if (caller.profile.role === 'platform_admin') return caller

  const { data: catalog, error: catalogError } = await caller.client
    .from('pages')
    .select('id, key')
    .eq('is_active', true)
    .in('key', pageKeys)
  if (catalogError) {
    console.error('page access catalog lookup failed', { pageKeys, error: catalogError })
    response.status(500).json({ error: 'Page access could not be verified' })
    return null
  }

  const checks = await Promise.all(
    (catalog || []).map((page) =>
      caller.client.rpc('user_has_page_access', {
        p_user_id: caller.userId,
        p_organization_id: caller.profile.org_id,
        p_page_id: page.id,
      }),
    ),
  )
  if (checks.some(({ error }) => error)) {
    console.error('page access checks failed', { pageKeys, checks })
    response.status(500).json({ error: 'Page access could not be verified' })
    return null
  }
  if (!checks.some(({ data }) => data === true)) {
    response.status(403).json({ error: 'You do not have access to this page' })
    return null
  }
  return caller
}
