import { Navigate, Outlet, useLocation } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { EMAIL_CODE_VERIFICATION_ENABLED } from '../lib/featureFlags'

const ROUTE_PAGE_KEYS = {
  '/admin': 'dashboard',
  '/admin/rooms': 'room-tasks',
  '/admin/bookings': 'bookings',
  '/admin/tasks': 'task-management',
  '/admin/templates': 'task-management',
  '/admin/task-tracking': 'task-tracking',
  '/admin/attendance': 'attendance',
  '/admin/feed': 'task-feed',
  '/admin/users': 'staff-users',
  '/admin/rooms-setup': 'room-setup',
  '/admin/access-management': 'access-management',
  '/cleaner/tasks': 'cleaner-tasks',
  '/cleaner/history': 'cleaner-history',
  '/platform': 'platform-organizations',
  '/platform/users': 'platform-users',
}

export default function ProtectedRoute({ role, roles }) {
  const {
    session,
    profile,
    schemaName,
    loading,
    pages,
    pageKeys,
    pageAccessLoading,
    pageAccessError,
  } = useAuth()
  const location = useLocation()

  if (loading) {
    return <div className="page-state">Loading...</div>
  }
  if (!session) {
    return <Navigate to="/login" replace state={{ from: location }} />
  }
  if (!profile) {
    return <div className="page-state error">Your account profile could not be loaded.</div>
  }
  if (
    EMAIL_CODE_VERIFICATION_ENABLED &&
    profile.email_verified === false &&
    !['/verify-email', '/reset-password'].includes(location.pathname)
  ) {
    return (
      <Navigate
        to="/verify-email"
        replace
        state={{ email: session?.user?.email, fullName: profile?.full_name }}
      />
    )
  }
  if (profile.must_change_password && location.pathname !== '/change-password') {
    return <Navigate to="/change-password" replace />
  }
  const pageKey = ROUTE_PAGE_KEYS[location.pathname]
  const allowedRoles = roles || (role ? [role] : null)
  if ((allowedRoles || pageKey) && pageAccessLoading) {
    return <div className="page-state">Checking page access...</div>
  }
  if (allowedRoles && !allowedRoles.includes(profile.role)) {
    const firstAllowed = pages?.find((p) => p?.route && p.route !== location.pathname)?.route
    if (firstAllowed) {
      return <Navigate to={firstAllowed} replace />
    }
    if (profile.role === 'platform_admin') {
      return <Navigate to="/platform" replace />
    }
    if (profile.role === 'cleaner') {
      return <Navigate to="/cleaner/tasks" replace />
    }
    return <Navigate to="/admin" replace />
  }
  if (profile.role !== 'platform_admin' && !schemaName) {
    return (
      <div className="page-state error">
        Your organization is unavailable or inactive.
      </div>
    )
  }
  if (pageKey) {
    if (pageAccessError) {
      return (
        <div className="page-state error" role="alert">
          Page access could not be verified. Please refresh or contact your organization admin.
        </div>
      )
    }
    if (!pageKeys?.has(pageKey)) {
      const firstAllowed = pages?.find((p) => p?.route && p.route !== location.pathname)?.route
      if (firstAllowed) {
        return <Navigate to={firstAllowed} replace />
      }
      return (
        <div className="page-state error" role="alert">
          You do not have access to this page.
        </div>
      )
    }
  }
  return <Outlet />
}
