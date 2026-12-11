import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Link } from 'react-router-dom'
import { useAuth } from '../contexts/AuthContext'
import { supabase } from '../lib/supabase'
import {
  EMAIL_CODE_VERIFICATION_ENABLED,
  FORGOT_PASSWORD_ENABLED,
  SIGNUP_ENABLED,
} from '../lib/featureFlags'
import BrandLogo from '../components/ui/BrandLogo'
import PasswordInput from '../components/ui/PasswordInput'

const SAVED_ORGANIZATION_PREFIX = 'mercuryfm:saved-organization:'

function savedOrganizationKey(email) {
  return `${SAVED_ORGANIZATION_PREFIX}${encodeURIComponent(email.trim().toLowerCase())}`
}

function readSavedOrganization(email) {
  if (!email.trim()) return ''
  try {
    return window.localStorage.getItem(savedOrganizationKey(email)) || ''
  } catch (storageError) {
    console.warn('Could not read the saved organization ID:', storageError)
    return ''
  }
}

export default function LoginPage() {
  const { session, profile, pages, pageAccessLoading, loading, signIn, signOut } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [organizationId, setOrganizationId] = useState('')
  const [email, setEmail] = useState('')
  const [rememberOrganization, setRememberOrganization] = useState(false)
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [successMessage] = useState(location.state?.message || '')
  const [submitting, setSubmitting] = useState(false)
  const restoredOrganization = useRef(false)

  useEffect(() => {
    const autofilledEmail = document.getElementById('email')?.value || ''
    if (autofilledEmail) {
      setEmail(autofilledEmail)
      const savedOrganization = readSavedOrganization(autofilledEmail)
      if (savedOrganization) {
        setOrganizationId(savedOrganization)
        setRememberOrganization(true)
        restoredOrganization.current = true
      }
    }
  }, [])

  useEffect(() => {
    if (!loading && !pageAccessLoading && session && profile) {
      if (EMAIL_CODE_VERIFICATION_ENABLED && profile.email_verified === false) {
        navigate('/verify-email', {
          replace: true,
          state: { email: session.user.email },
        })
        return
      }
      if (profile.must_change_password) {
        navigate('/change-password', { replace: true })
        return
      }
      const firstAllowed = pages?.find((p) => p?.route)?.route
      const destination =
        firstAllowed ||
        (profile.role === 'platform_admin'
          ? '/platform'
          : profile.role === 'cleaner'
            ? '/cleaner/tasks'
            : '/admin')
      navigate(destination, { replace: true, state: location.state })
    }
  }, [loading, pageAccessLoading, session, profile, pages, navigate, location.state])

  function updateEmail(value) {
    setEmail(value)
    const savedOrganization = readSavedOrganization(value)
    if (savedOrganization) {
      setOrganizationId(savedOrganization)
      setRememberOrganization(true)
      restoredOrganization.current = true
    } else if (restoredOrganization.current) {
      setOrganizationId('')
      setRememberOrganization(false)
      restoredOrganization.current = false
    }
  }

  function updateRememberOrganization(checked) {
    setRememberOrganization(checked)
    if (!checked && email.trim()) {
      try {
        window.localStorage.removeItem(savedOrganizationKey(email))
      } catch (storageError) {
        console.warn('Could not remove the saved organization ID:', storageError)
      }
    }
  }

  async function submit(event) {
    event.preventDefault()
    setError('')
    const slug = organizationId.trim().toLowerCase()
    if (!slug || !email.trim() || !password) {
      setError('Invalid organization, email or password.')
      return
    }
    if (!/^[a-z0-9_]{2,30}$/.test(slug)) {
      setError('Invalid organization, email or password.')
      return
    }
    if (rememberOrganization) {
      try {
        window.localStorage.setItem(savedOrganizationKey(email), slug)
      } catch (storageError) {
        console.warn('Could not save the organization ID on this device:', storageError)
        setError('Could not save the organization ID on this device. Uncheck the option to continue without saving it.')
        return
      }
    }
    setSubmitting(true)
    const { error: signInError } = await signIn(email.trim(), password)
    if (signInError) {
      setSubmitting(false)
      setError(
        signInError.message === 'Invalid login credentials'
          ? 'Invalid email or password. Use the temporary password from your invitation.'
          : 'Sign in failed. Check your details and try again.',
      )
      return
    }

    const { data: authData } = await supabase.auth.getSession()
    const userId = authData.session?.user.id
    if (!userId) {
      await signOut()
      setSubmitting(false)
      setError('Invalid organization, email or password.')
      return
    }
    const [{ data: profileRow, error: profileError }, { data: organization, error: organizationError }] =
      await Promise.all([
        supabase
          .from('profiles')
          .select('id, role, org_id, email_verified')
          .eq('id', userId)
          .maybeSingle(),
        supabase
          .from('organizations')
          .select('id, slug, is_active')
          .eq('slug', slug)
          .maybeSingle(),
      ])
    if (
      profileError ||
      organizationError ||
      !profileRow ||
      !organization ||
      !organization.is_active ||
      profileRow.org_id !== organization.id
    ) {
      await signOut()
      setSubmitting(false)
      setError('Invalid organization, email or password.')
      return
    }
    if (EMAIL_CODE_VERIFICATION_ENABLED && profileRow.email_verified === false) {
      await signOut()
      setSubmitting(false)
      navigate('/verify-email', { replace: true, state: { email: email.trim() } })
      return
    }
    setSubmitting(false)
  }

  async function forgotPassword() {
    setError('')
    if (!organizationId.trim() || !email.trim()) {
      setError('Enter your Organization ID and email.')
      return
    }
    navigate('/forgot-password', {
      state: { organizationId: organizationId.trim(), email: email.trim() },
    })
  }

  return (
    <main className="login-page">
      <section className="login-card" aria-labelledby="login-title">
        <div>
          <BrandLogo subtitle="Workforce & Operations" />
          <p className="eyebrow" style={{ marginTop: 14 }}>Organization login</p>
          <h1 id="login-title">Sign in</h1>
        </div>
        <form onSubmit={submit} noValidate>
          <label htmlFor="organization-id">Organization ID</label>
          <input
            id="organization-id"
            name="organizationId"
            type="text"
            value={organizationId}
            onChange={(event) => {
              restoredOrganization.current = false
              setOrganizationId(event.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_'))
            }}
            placeholder="Organization slug"
            autoComplete="organization"
            required
            aria-required="true"
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'login-error' : undefined}
          />
          <label htmlFor="email">Email</label>
          <input
            id="email"
            name="username"
            type="email"
            value={email}
            onChange={(event) => updateEmail(event.target.value)}
            placeholder="name@company.com"
            autoComplete="username"
            required
            aria-required="true"
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'login-error' : undefined}
          />
          <label className="remember-organization" htmlFor="remember-organization">
            <input
              id="remember-organization"
              type="checkbox"
              checked={rememberOrganization}
              onChange={(event) => updateRememberOrganization(event.target.checked)}
            />
            Remember organization ID on this device
          </label>
          <PasswordInput
            id="password"
            label="Password"
            name="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder="Enter your password"
            autoComplete="current-password"
            required
            aria-required="true"
            aria-invalid={error ? 'true' : undefined}
            aria-describedby={error ? 'login-error' : 'login-password-help'}
          />
          <p id="login-password-help" className="upload-help">
            First login: use the temporary password shown when your account was created. You will be asked to change it.
          </p>
          {location.state?.notice && (
            <p className="organization-found" role="status">{location.state.notice}</p>
          )}
          {successMessage && (
            <p className="notice success" role="status">{successMessage}</p>
          )}
          {error && <p id="login-error" className="form-error" role="alert">{error}</p>}
          <button className="primary-button" type="submit" disabled={submitting}>
            {submitting ? 'Signing in...' : 'Sign in'}
          </button>
          {FORGOT_PASSWORD_ENABLED && (
            <button type="button" className="text-button" onClick={forgotPassword}>Forgot password?</button>
          )}
          <p className="signup-row">
            {SIGNUP_ENABLED ? (
              <>
                Don&apos;t have an account? <Link to="/signup">Sign up</Link>
              </>
            ) : (
              'Contact your administrator for an account.'
            )}
          </p>
        </form>
      </section>
    </main>
  )
}
