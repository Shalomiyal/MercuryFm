import { afterEach, describe, expect, it } from 'vitest'
import startSignup from '../server/handlers/start-signup.js'
import sendSignupLink from '../server/handlers/send-signup-link.js'
import signupUser from '../server/handlers/signup-user.js'
import sendCode from '../server/handlers/send-code.js'
import verifyCode from '../server/handlers/verify-code.js'
import resetWithNic from '../server/handlers/reset-with-nic.js'

function mockResponse() {
  return {
    statusCode: 200,
    body: null,
    setHeader() {},
    status(code) {
      this.statusCode = code
      return this
    },
    send(body) {
      this.body = body
      return this
    },
  }
}

const originalEnv = { ...process.env }

afterEach(() => {
  process.env = { ...originalEnv }
})

describe('disabled feature flags return 403', () => {
  it('blocks signup endpoints when SIGNUP_ENABLED is not true', async () => {
    delete process.env.SIGNUP_ENABLED
    for (const handler of [startSignup, sendSignupLink, signupUser]) {
      const res = mockResponse()
      await handler({ method: 'POST', body: {} }, res)
      expect(res.statusCode).toBe(403)
    }
  })

  it('blocks email code endpoints when EMAIL_CODE_VERIFICATION_ENABLED is not true', async () => {
    delete process.env.EMAIL_CODE_VERIFICATION_ENABLED
    for (const handler of [sendCode, verifyCode]) {
      const res = mockResponse()
      await handler({ method: 'POST', body: {} }, res)
      expect(res.statusCode).toBe(403)
    }
  })

  it('blocks forgot-password NIC reset when FORGOT_PASSWORD_ENABLED is not true', async () => {
    delete process.env.FORGOT_PASSWORD_ENABLED
    const res = mockResponse()
    await resetWithNic({ method: 'POST', body: {} }, res)
    expect(res.statusCode).toBe(403)
  })
})
