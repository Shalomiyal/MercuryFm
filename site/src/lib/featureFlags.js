// Client-side feature flags. Disabled features are kept in the codebase behind these flags.
export const SIGNUP_ENABLED = import.meta.env.VITE_SIGNUP_ENABLED === 'true'
export const EMAIL_CODE_VERIFICATION_ENABLED =
  import.meta.env.VITE_EMAIL_CODE_VERIFICATION === 'true'
export const FORGOT_PASSWORD_ENABLED =
  import.meta.env.VITE_FORGOT_PASSWORD_ENABLED === 'true'
