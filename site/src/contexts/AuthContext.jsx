import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import { supabase } from '../lib/supabase'
import { clearTenantCache } from '../lib/db'
import { apiUrl } from '../lib/api'
import { EMAIL_CODE_VERIFICATION_ENABLED } from '../lib/featureFlags'

const AuthContext = createContext(null)

// Always reload from the database. Admin/cleaner details live in the tenant
// schema, so the public row alone cannot tell us whether the first password
// change or email verification has completed.
async function loadProfile(userId) {
  // One RPC replaces the profile + schema + tenant-user calls on startup.
  // Older databases keep working through the fallback below.
  try {
    const { data: contextData, error: contextError } =
      await supabase.rpc('get_my_context')
    const payload = Array.isArray(contextData) ? contextData[0] : contextData
    if (!contextError && payload?.profile) {
      const tenantUser = Array.isArray(payload.tenant_user)
        ? payload.tenant_user[0]
        : payload.tenant_user
      return {
        profile: tenantUser
          ? {
              ...payload.profile,
              full_name: tenantUser.full_name ?? payload.profile.full_name,
              phone: tenantUser.phone ?? null,
              role_id: tenantUser.role_id ?? null,
              role_name: tenantUser.role_name ?? null,
              is_active: tenantUser.is_active ?? null,
              must_change_password:
                tenantUser.must_change_password ?? payload.profile.must_change_password,
            }
          : payload.profile,
        schemaName: payload.schema_name || null,
      }
    }
  } catch (contextException) {
    console.warn('Startup context RPC unavailable; using fallback:', contextException?.message)
  }

  let data = null
  let error = null
  try {
    const result = await supabase
      .from('profiles')
      .select('id, full_name, role, org_id, must_change_password, email_verified')
      .eq('id', userId)
      .maybeSingle()
    data = result.data
    error = result.error
  } catch (profileException) {
    error = profileException
  }

  let nextSchemaName = null
  if (!error && data) {
    if (data.role !== 'platform_admin') {
      const { data: resolvedSchema, error: schemaError } = await supabase.rpc('my_schema')
      if (!schemaError) nextSchemaName = resolvedSchema || null

      // Admin/cleaner details live in the tenant users table; public.profiles
      // is only the auth map for these roles.
      if (!['platform_admin', 'org_admin'].includes(data.role)) {
        const { data: tenantUser, error: tenantError } =
          await supabase.rpc('my_tenant_user')
        if (!tenantError && tenantUser?.[0]) {
          data = {
            ...data,
            full_name: tenantUser[0].full_name,
            phone: tenantUser[0].phone,
            role_id: tenantUser[0].role_id ?? null,
            role_name: tenantUser[0].role_name ?? null,
            is_active: tenantUser[0].is_active,
            must_change_password: tenantUser[0].must_change_password,
          }
        }
      }
    }
  }

  return { profile: error ? null : data, schemaName: nextSchemaName }
}

async function loadPageAccess(accessToken) {
  const response = await fetch(apiUrl('/me/pages'), {
    headers: { Authorization: `Bearer ${accessToken}` },
  })
  if (!response.ok) throw new Error('Page access could not be loaded')
  const result = await response.json()
  if (!Array.isArray(result.pages)) throw new Error('Page access response was invalid')
  return result.pages
}

export function AuthProvider({ children }) {
  const [session, setSession] = useState(null)
  const [profile, setProfile] = useState(null)
  const [schemaName, setSchemaName] = useState(null)
  const [pages, setPages] = useState([])
  const [pageAccessLoading, setPageAccessLoading] = useState(false)
  const [pageAccessError, setPageAccessError] = useState(false)
  const [loading, setLoading] = useState(true)
  const lastUserIdRef = useRef(null)

  useEffect(() => {
    let active = true

    async function applySession(nextSession) {
      if (!active) return
      lastUserIdRef.current = nextSession?.user?.id ?? null
      clearTenantCache()
      setSession(nextSession)
      if (!nextSession) {
        setProfile(null)
        setSchemaName(null)
        setPages([])
        setPageAccessLoading(false)
        setPageAccessError(false)
        setLoading(false)
        return
      }

      setLoading(true)
      setPages([])
      setPageAccessError(false)
      setPageAccessLoading(true)
      const { profile: nextProfile, schemaName: nextSchema } =
        await loadProfile(nextSession.user.id)
      if (active) {
        let mergedProfile = nextProfile
        setSchemaName(nextSchema)
        const canLoadPages =
          nextProfile &&
          (!EMAIL_CODE_VERIFICATION_ENABLED || nextProfile.email_verified !== false) &&
          !nextProfile.must_change_password
        if (canLoadPages) {
          try {
            const nextPages = await loadPageAccess(nextSession.access_token)
            if (active) {
              setPages(nextPages)
              mergedProfile = {
                ...nextProfile,
                pages: nextPages,
                pageKeys: nextPages.map((p) => p.key),
              }
            }
          } catch {
            if (active) setPageAccessError(true)
          }
        }
        if (active) {
          setProfile(mergedProfile)
          setPageAccessLoading(false)
          setLoading(false)
        }
      }
    }

    supabase.auth.getSession().then(({ data }) => applySession(data.session))
    const { data: subscription } = supabase.auth.onAuthStateChange(
      (event, nextSession) => {
        if (
          event === 'TOKEN_REFRESHED' ||
          event === 'INITIAL_SESSION' ||
          (event === 'SIGNED_IN' && nextSession?.user?.id === lastUserIdRef.current && lastUserIdRef.current)
        ) {
          return
        }
        applySession(nextSession)
      },
    )

    return () => {
      active = false
      subscription.subscription.unsubscribe()
    }
  }, [])

  // Call this after any server-side change to the profile or tenant user row
  // (password change, admin reset, email verification) so redirects use fresh
  // values instead of the profile captured at login.
  const refreshProfile = useCallback(async () => {
    const { data: { session: currentSession } } = await supabase.auth.getSession()
    if (!currentSession?.user) {
      setProfile(null)
      setSchemaName(null)
      setPages([])
      setPageAccessError(false)
      return null
    }
    const { profile: nextProfile, schemaName: nextSchema } =
      await loadProfile(currentSession.user.id)
    setSchemaName(nextSchema)
    if (
      nextProfile &&
      (!EMAIL_CODE_VERIFICATION_ENABLED || nextProfile.email_verified !== false) &&
      !nextProfile.must_change_password
    ) {
      try {
        const nextPages = await loadPageAccess(currentSession.access_token)
        const mergedProfile = {
          ...nextProfile,
          pages: nextPages,
          pageKeys: nextPages.map((p) => p.key),
        }
        setPages(nextPages)
        setProfile(mergedProfile)
        setPageAccessError(false)
        return mergedProfile
      } catch {
        setPages([])
        setProfile(nextProfile)
        setPageAccessError(true)
      }
    } else {
      setPages([])
      setProfile(nextProfile)
      setPageAccessError(false)
    }
    return nextProfile
  }, [])

  const refreshPageAccess = useCallback(async () => {
    const { data: { session: currentSession } } = await supabase.auth.getSession()
    if (!currentSession?.access_token || !profile ||
        (EMAIL_CODE_VERIFICATION_ENABLED && profile.email_verified === false) || profile.must_change_password) {
      setPages([])
      setPageAccessError(false)
      return []
    }
    setPageAccessLoading(true)
    try {
      const currentPages = await loadPageAccess(currentSession.access_token)
      setPages(currentPages)
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              pages: currentPages,
              pageKeys: currentPages.map((p) => p.key),
            }
          : prev,
      )
      setPageAccessError(false)
      return currentPages
    } catch {
      setPages([])
      setPageAccessError(true)
      return []
    } finally {
      setPageAccessLoading(false)
    }
  }, [profile])

  // Removed the focus event listener that was calling refreshPageAccess on every focus
  // This was causing unnecessary reloads when switching tabs
  // Page access is now refreshed only when needed via explicit user action or DataRefreshContext

  const pageKeys = useMemo(() => new Set(pages.map((page) => page.key)), [pages])

  const value = useMemo(
    () => ({
      session,
      profile,
      setProfile,
      loading,
      schemaName,
      pages,
      pageKeys,
      pageAccessLoading,
      pageAccessError,
      refreshProfile,
      refreshPageAccess,
      signIn: (email, password) =>
        supabase.auth.signInWithPassword({ email, password }),
      signOut: async () => {
        clearTenantCache()
        setPages([])
        setPageAccessError(false)
        try {
          await supabase.auth.signOut({ scope: 'local' })
        } catch {
          // Session already invalid — clear local state silently
        }
        // Always clear local storage regardless of API response
        try { localStorage.clear() } catch { /* ignore */ }
      },
    }),
    [
      session,
      profile,
      schemaName,
      loading,
      pages,
      pageKeys,
      pageAccessLoading,
      pageAccessError,
      refreshProfile,
      refreshPageAccess,
    ],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used inside AuthProvider')
  return context
}
