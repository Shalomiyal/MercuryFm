import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getAdminClient: vi.fn(),
  verifyUser: vi.fn(),
  consumeRateLimit: vi.fn(),
  sendRateLimited: vi.fn(),
}))

vi.mock('../server/lib/serverSupabase.js', () => ({
  getAdminClient: mocks.getAdminClient,
  verifyUser: mocks.verifyUser,
}))

vi.mock('../server/lib/rateLimit.js', () => ({
  consumeRateLimit: mocks.consumeRateLimit,
  sendRateLimited: mocks.sendRateLimited,
}))

import { requirePageAccess } from '../server/lib/pageAccess.js'
import { pages as listAssignablePages, setUserPages } from '../server/handlers/page-access.js'

const ORG_ADMIN_ID = '11111111-1111-4111-8111-111111111111'
const TARGET_USER_ID = '22222222-2222-4222-8222-222222222222'
const PAGE_ID = '33333333-3333-4333-8333-333333333333'
const ORG_ID = '44444444-4444-4444-8444-444444444444'
const OTHER_ORG_ID = '55555555-5555-4555-8555-555555555555'

function mockResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(body) {
      this.body = body
      return this
    },
    setHeader() {},
    send(body) {
      this.body = body
      return this
    },
  }
}

function makeClient(profile, pageAllowed = true, updateError = null) {
  const rpc = vi.fn(async (name) => {
    if (name === 'user_has_page_access') return { data: pageAllowed, error: null }
    if (name === 'set_user_page_access') return { data: null, error: updateError }
    return { data: null, error: null }
  })
  const from = vi.fn((table) => {
    let query = {}
    const builder = {
      select() {
        return this
      },
      eq(key, value) {
        query[key] = value
        return this
      },
      maybeSingle: async () => {
        if (table === 'profiles' && query.id === profile.id) {
          return { data: profile, error: null }
        }
        if (table === 'pages' && query.key) {
          return { data: { id: PAGE_ID }, error: null }
        }
        return { data: null, error: null }
      },
    }
    return builder
  })
  return { rpc, from }
}

function configureCaller(role, { allowed = true, updateError = null, orgId = ORG_ID } = {}) {
  const profile = { id: ORG_ADMIN_ID, role, org_id: orgId }
  const client = makeClient(profile, allowed, updateError)
  mocks.getAdminClient.mockReturnValue({ client, error: null })
  mocks.verifyUser.mockResolvedValue({ userId: ORG_ADMIN_ID, error: null })
  return client
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.consumeRateLimit.mockResolvedValue({ limited: false, retryAfter: 0 })
})

describe('page access authorization', () => {
  it('allows an org admin to grant a page within their own organization', async () => {
    const client = configureCaller('org_admin')
    const response = mockResponse()

    await setUserPages(
      { method: 'PUT', query: { userId: TARGET_USER_ID }, body: { pageIds: [PAGE_ID] } },
      response,
    )

    expect(response.statusCode).toBe(200)
    expect(client.rpc).toHaveBeenCalledWith('set_user_page_access', {
      p_actor_id: ORG_ADMIN_ID,
      p_target_user_id: TARGET_USER_ID,
      p_organization_id: ORG_ID,
      p_page_ids: [PAGE_ID],
    })
  })

  it('lists pages each target role can receive, even if the org admin cannot open them', async () => {
    const client = configureCaller('org_admin')
    const accessPageId = '66666666-6666-4666-8666-666666666666'
    client.from.mockImplementation((table) => {
      let query = {}
      const builder = {
        select() {
          return this
        },
        eq(key, value) {
          query[key] = value
          return this
        },
        maybeSingle: async () => ({
          data: table === 'profiles'
            ? { id: ORG_ADMIN_ID, role: 'org_admin', org_id: ORG_ID }
            : { id: accessPageId },
          error: null,
        }),
        order: async () => ({
          data: [
            { id: PAGE_ID, key: 'cleaner-tasks', assignable_roles: ['org_admin', 'admin', 'cleaner'] },
            { id: '77777777-7777-4777-8777-777777777777', key: 'bookings', assignable_roles: ['org_admin', 'admin', 'cleaner'] },
            { id: accessPageId, key: 'access-management', assignable_roles: ['org_admin'] },
            { id: '88888888-8888-4888-8888-888888888888', key: 'room-setup', assignable_roles: ['org_admin', 'admin', 'cleaner'] },
          ],
          error: null,
        }),
      }
      return builder
    })
    const response = mockResponse()

    await listAssignablePages(
      { method: 'GET', headers: { authorization: 'Bearer test-token' } },
      response,
    )

    expect(response.statusCode).toBe(200)
    expect(response.body.pages.map((page) => page.key)).toEqual([
      'cleaner-tasks',
      'bookings',
      'room-setup',
    ])
    expect(client.rpc).not.toHaveBeenCalledWith(
      'get_user_effective_pages',
      expect.anything(),
    )
  })

  it('rejects admins from changing page access', async () => {
    const client = configureCaller('admin', { allowed: false })
    const response = mockResponse()

    await setUserPages(
      { method: 'PUT', query: { userId: TARGET_USER_ID }, body: { pageIds: [PAGE_ID] } },
      response,
    )

    expect(response.statusCode).toBe(403)
    expect(client.rpc).not.toHaveBeenCalledWith(
      'set_user_page_access',
      expect.anything(),
    )
  })

  it('blocks a cleaner from opening an ungranted page through an API guard', async () => {
    configureCaller('cleaner', { allowed: false })
    const response = mockResponse()

    const caller = await requirePageAccess(
      { headers: { authorization: 'Bearer test-token' } },
      response,
      'cleaner-history',
    )

    expect(caller).toBeNull()
    expect(response.statusCode).toBe(403)
    expect(response.body.error).toMatch(/do not have access/i)
  })

  it('uses the caller organization rather than a client-supplied organization ID', async () => {
    const client = configureCaller('org_admin')
    const response = mockResponse()

    await setUserPages(
      {
        method: 'PUT',
        query: { userId: TARGET_USER_ID },
        body: { organizationId: OTHER_ORG_ID, pageIds: [PAGE_ID] },
      },
      response,
    )

    expect(response.statusCode).toBe(200)
    expect(client.rpc.mock.calls.at(-1)[1].p_organization_id).toBe(ORG_ID)
    expect(client.rpc.mock.calls.at(-1)[1].p_organization_id).not.toBe(OTHER_ORG_ID)
  })

  it('blocks cross-organization target updates', async () => {
    configureCaller('org_admin', {
      updateError: { code: '42501', message: 'target outside organization' },
    })
    const response = mockResponse()

    await setUserPages(
      { method: 'PUT', query: { userId: TARGET_USER_ID }, body: { pageIds: [PAGE_ID] } },
      response,
    )

    expect(response.statusCode).toBe(403)
    expect(response.body.error).not.toContain('outside organization')
  })

  it('checks page access fresh so a revoke blocks the next API request', async () => {
    let pageAllowed = true
    const profile = { id: ORG_ADMIN_ID, role: 'cleaner', org_id: ORG_ID }
    const client = makeClient(profile)
    client.rpc.mockImplementation(async (name) => ({
      data: name === 'user_has_page_access' ? pageAllowed : null,
      error: null,
    }))
    mocks.getAdminClient.mockReturnValue({ client, error: null })
    mocks.verifyUser.mockResolvedValue({ userId: ORG_ADMIN_ID, error: null })

    const firstResponse = mockResponse()
    const firstCaller = await requirePageAccess(
      { headers: { authorization: 'Bearer test-token' } },
      firstResponse,
      'cleaner-tasks',
    )
    expect(firstCaller).not.toBeNull()

    pageAllowed = false
    const nextResponse = mockResponse()
    const nextCaller = await requirePageAccess(
      { headers: { authorization: 'Bearer test-token' } },
      nextResponse,
      'cleaner-tasks',
    )
    expect(nextCaller).toBeNull()
    expect(nextResponse.statusCode).toBe(403)
    expect(client.rpc).toHaveBeenCalledTimes(2)
  })
})
