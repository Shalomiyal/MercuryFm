// Server-side feature flags. Disabled features are kept behind these flags and return 403.
export function isSignupEnabled() {
  return process.env.SIGNUP_ENABLED === 'true'
}

export function isEmailCodeVerificationEnabled() {
  return process.env.EMAIL_CODE_VERIFICATION_ENABLED === 'true'
}

export function isForgotPasswordEnabled() {
  return process.env.FORGOT_PASSWORD_ENABLED === 'true'
}
