import { describe, expect, it, vi } from 'vitest'
import {
  buildCheckInPayload,
  createCheckInForm,
  validateCheckInForm,
} from '../src/lib/checkInForm'
import checkInRoomHandler, { validateCheckInPayload } from '../server/handlers/check-in-room'

const { getAdminClient, verifyTenantCaller } = vi.hoisted(() => ({
  getAdminClient: vi.fn(),
  verifyTenantCaller: vi.fn(),
}))

vi.mock('../server/lib/serverSupabase.js', () => ({ getAdminClient }))
vi.mock('../server/lib/pageAccess.js', () => ({
  requirePageAccess: vi.fn(async () => ({})),
  requireAnyPageAccess: vi.fn(async () => ({})),
}))
vi.mock('../server/handlers/media/_tenant.js', () => ({
  json: (response, status, body) => response.status(status).send(body),
  verifyTenantCaller,
}))

const validPayload = {
  submissionId: 'aa5b3e00-6790-4ec1-ad61-2e916507db62',
  roomId: '101',
  guestName: 'Guest',
  idNumber: '123456789V',
  phone: '0771234567',
  checkInAt: '2026-06-11T14:00',
  checkOutAt: '2026-06-12T11:00',
  amount: '100',
  paymentMethod: 'cash',
  checkInConfirmedBy: 'ab5b3e00-6790-4ec1-ad61-2e916507db62',
  termsAccepted: true,
  termsVersion: 'guest-registration-v1',
  billMediaId: 'aa5b3e00-6790-4ec1-ad61-2e916507db62',
  signatureMediaId: 'aa5b3e00-6790-4ec1-ad61-2e916507db62',
}

describe('check-in additional terms', () => {
  it('includes trimmed admin terms in the check-in request', () => {
    const form = createCheckInForm()
    form.additionalTerms = '  No outside food  '
    form.paymentMethod = 'card_payment'

    const payload = buildCheckInPayload(form, {
      submissionId: validPayload.submissionId,
      roomId: '101',
      billMediaId: validPayload.billMediaId,
      signatureMediaId: validPayload.signatureMediaId,
    })

    expect(payload.additionalTerms).toBe('No outside food')
    expect(payload.paymentMethod).toBe('card_payment')
    form.checkInConfirmedBy = validPayload.checkInConfirmedBy
    expect(buildCheckInPayload(form, {
      submissionId: validPayload.submissionId,
      roomId: '101',
      billMediaId: validPayload.billMediaId,
      signatureMediaId: validPayload.signatureMediaId,
    }).checkInConfirmedBy).toBe(validPayload.checkInConfirmedBy)
  })

  it('defaults the confirmation selection and requires a confirmer', () => {
    const form = createCheckInForm({ checkInConfirmedBy: validPayload.checkInConfirmedBy })
    expect(form.checkInConfirmedBy).toBe(validPayload.checkInConfirmedBy)
    expect(validateCheckInForm(form, { hasBill: true, hasSignature: true }))
      .not.toHaveProperty('checkInConfirmedBy')

    form.checkInConfirmedBy = ''
    expect(validateCheckInForm(form, { hasBill: true, hasSignature: true }).checkInConfirmedBy)
      .toBe('Select who confirmed this check-in.')
  })

  it('requires a valid payment method in the form', () => {
    const form = createCheckInForm()
    expect(validateCheckInForm(form, { hasBill: true, hasSignature: true }).paymentMethod)
      .toBe('Select a valid payment method.')

    form.paymentMethod = 'online_payment'
    expect(validateCheckInForm(form, { hasBill: true, hasSignature: true }))
      .not.toHaveProperty('paymentMethod')
  })

  it('validates the 1000-character form limit', () => {
    const form = createCheckInForm()
    form.additionalTerms = 'x'.repeat(1001)

    expect(validateCheckInForm(form, { hasBill: true, hasSignature: true }).additionalTerms)
      .toBe('Additional terms must be at most 1000 characters.')
  })

  it('normalizes missing, blank, and provided server values', () => {
    expect(validateCheckInPayload(validPayload).value.additionalTerms).toBeNull()
    expect(validateCheckInPayload({ ...validPayload, additionalTerms: '  ' }).value.additionalTerms)
      .toBeNull()
    expect(validateCheckInPayload({ ...validPayload, additionalTerms: '  Quiet hours  ' })
      .value.additionalTerms).toBe('Quiet hours')
  })

  it('rejects invalid or over-limit server values', () => {
    expect(validateCheckInPayload({ ...validPayload, additionalTerms: 42 }).error)
      .toBe('Additional terms must be a string')
    expect(validateCheckInPayload({ ...validPayload, additionalTerms: 'x'.repeat(1001) }).error)
      .toBe('Additional terms must be at most 1000 characters')
  })

  it('accepts only the supported payment methods', () => {
    for (const paymentMethod of ['cash', 'online_payment', 'card_payment', 'bank_transfer', 'other']) {
      expect(validateCheckInPayload({ ...validPayload, paymentMethod }).error).toBeUndefined()
    }
    expect(validateCheckInPayload({ ...validPayload, paymentMethod: 'pending' }).error)
      .toBe('Payment method must be cash, online_payment, card_payment, bank_transfer, or other')
  })

  it('requires a valid confirmation user ID on the server', () => {
    expect(validateCheckInPayload({ ...validPayload, checkInConfirmedBy: 'invalid' }).error)
      .toBe('Check-in confirmation user must be a valid UUID')
    expect(validateCheckInPayload(validPayload).value.checkInConfirmedBy)
      .toBe(validPayload.checkInConfirmedBy)
  })

  it('passes validated terms to the database RPC', async () => {
    const rpc = vi.fn().mockResolvedValue({
      data: {
        checkInId: validPayload.submissionId,
        registrationNo: 'MFM-20260611-0001',
        statusHistoryId: 1,
      },
      error: null,
    })
    getAdminClient.mockReturnValue({ client: { rpc } })
    verifyTenantCaller.mockResolvedValue({
      userId: validPayload.submissionId,
      profile: { role: 'org_admin' },
      organization: { id: 'organization-id' },
    })

    const response = {
      statusCode: null,
      body: null,
      status(code) {
        this.statusCode = code
        return this
      },
      send(body) {
        this.body = body
        return this
      },
    }

    await checkInRoomHandler({
      method: 'POST',
      body: { ...validPayload, additionalTerms: '  No outside food  ' },
    }, response)

    expect(rpc).toHaveBeenCalledWith(
      'check_in_room_with_terms',
      expect.objectContaining({
        p_additional_terms: 'No outside food',
        p_payment_method: 'cash',
        p_check_in_confirmed_by: validPayload.checkInConfirmedBy,
      }),
    )
    expect(response.statusCode).toBe(200)
  })
})
