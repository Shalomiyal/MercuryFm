import { getAdminClient } from '../lib/serverSupabase.js'
import { json, verifyTenantCaller } from './media/_tenant.js'
import { requirePageAccess } from '../lib/pageAccess.js'

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NIC_PATTERN = /^(?:\d{9}[vx]|\d{12})$/i
const PASSPORT_PATTERN = /^[a-z0-9][a-z0-9/-]{4,19}$/i
const PHONE_PATTERN = /^(?:07\d{8}|\+947\d{8})$/
const DATE_TIME_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?(Z|[+-]\d{2}:\d{2})?$/i

function optionalText(value, field, maxLength) {
  if (value === undefined || value === null || value === '') return { value: null }
  if (typeof value !== 'string') return { error: `${field} must be a string` }
  const trimmed = value.trim()
  if (trimmed.length > maxLength) {
    return { error: `${field} must be at most ${maxLength} characters` }
  }
  return { value: trimmed || null }
}

function requiredText(value, field, maxLength) {
  const result = optionalText(value, field, maxLength)
  if (result.error) return result
  if (!result.value) return { error: `${field} is required` }
  return result
}

function validIdNumber(value) {
  return NIC_PATTERN.test(value) || PASSPORT_PATTERN.test(value)
}

function dateTimeToIso(value, field) {
  if (typeof value !== 'string') return { error: `${field} must be a date and time` }
  const match = DATE_TIME_PATTERN.exec(value.trim())
  if (!match) return { error: `${field} must be a valid date and time` }

  const [, yearText, monthText, dayText, hourText, minuteText, secondText, fraction, zoneText] = match
  const year = Number(yearText)
  const month = Number(monthText)
  const day = Number(dayText)
  const hour = Number(hourText)
  const minute = Number(minuteText)
  const second = Number(secondText || '0')
  const isLeapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0)
  const daysInMonth = [31, isLeapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

  if (
    year < 1 ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > daysInMonth[month - 1] ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    return { error: `${field} must be a valid date and time` }
  }

  const zone = zoneText?.toUpperCase() || '+05:30'
  if (zone !== 'Z') {
    const offsetMatch = /^([+-])(\d{2}):(\d{2})$/.exec(zone)
    if (!offsetMatch) return { error: `${field} must be a valid date and time` }
    const offsetHours = Number(offsetMatch[2])
    const offsetMinutes = Number(offsetMatch[3])
    if (
      offsetHours > 14 ||
      offsetMinutes > 59 ||
      (offsetHours === 14 && offsetMinutes !== 0)
    ) {
      return { error: `${field} must be a valid date and time` }
    }
  }

  const normalized = `${yearText}-${monthText}-${dayText}T${hourText}:${minuteText}:${
    secondText || '00'
  }${fraction ? `.${fraction}` : ''}${zone}`
  const date = new Date(normalized)
  if (Number.isNaN(date.getTime())) return { error: `${field} must be a valid date and time` }
  return { value: date.toISOString() }
}

export function validateCheckInPayload(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Request body must be a JSON object' }
  }

  if (typeof body.submissionId !== 'string' || !UUID_PATTERN.test(body.submissionId)) {
    return { error: 'Submission ID must be a valid UUID' }
  }
  const roomId = requiredText(body.roomId, 'Room ID', 128)
  if (roomId.error) return roomId

  const guestName = requiredText(body.guestName, 'Guest name', 150)
  if (guestName.error) return guestName
  const idNumber = requiredText(body.idNumber, 'NIC or passport number', 40)
  if (idNumber.error) return idNumber
  if (!validIdNumber(idNumber.value)) {
    return { error: 'NIC or passport number format is invalid' }
  }
  const phone = requiredText(body.phone, 'Phone number', 20)
  if (phone.error) return phone
  if (!PHONE_PATTERN.test(phone.value)) {
    return { error: 'Phone number must be 07XXXXXXXX or +947XXXXXXXX' }
  }

  const address = optionalText(body.address, 'Address', 500)
  if (address.error) return address
  const emergencyContact = optionalText(body.emergencyContact, 'Emergency contact', 150)
  if (emergencyContact.error) return emergencyContact
  const carReg = optionalText(body.carReg, 'Vehicle registration', 32)
  if (carReg.error) return carReg
  const additionalTerms = optionalText(body.additionalTerms, 'Additional terms', 1000)
  if (additionalTerms.error) return additionalTerms

  if (
    typeof body.checkInConfirmedBy !== 'string' ||
    !UUID_PATTERN.test(body.checkInConfirmedBy)
  ) {
    return { error: 'Check-in confirmation user must be a valid UUID' }
  }

  let visitReason = body.visitReason
  if (visitReason === undefined || visitReason === null || visitReason === '') {
    visitReason = null
  } else if (!['business', 'holiday', 'other'].includes(visitReason)) {
    return { error: 'Visit reason must be business, holiday, or other' }
  }

  const checkInAt = dateTimeToIso(body.checkInAt, 'Check-in time')
  if (checkInAt.error) return checkInAt
  const checkOutAt = dateTimeToIso(body.checkOutAt, 'Check-out time')
  if (checkOutAt.error) return checkOutAt
  if (new Date(checkOutAt.value) <= new Date(checkInAt.value)) {
    return { error: 'Check-out must be later than check-in' }
  }

  const amountText = typeof body.amount === 'number' ? String(body.amount) : body.amount
  if (
    typeof amountText !== 'string' ||
    !/^\d{1,10}(?:\.\d{1,2})?$/.test(amountText.trim())
  ) {
    return { error: 'Amount must be a non-negative number with at most two decimal places' }
  }
  const amount = Number(amountText)
  if (!Number.isFinite(amount)) return { error: 'Amount must be a valid number' }

  const currencyInput = body.currency === undefined || body.currency === null || body.currency === ''
    ? 'LKR'
    : body.currency
  if (typeof currencyInput !== 'string' || !/^[a-z]{3}$/i.test(currencyInput.trim())) {
    return { error: 'Currency must be a three-letter code' }
  }
  const currency = currencyInput.trim().toUpperCase()

  if (!['cash', 'online_payment', 'card_payment', 'bank_transfer', 'other'].includes(body.paymentMethod)) {
    return { error: 'Payment method must be cash, online_payment, card_payment, bank_transfer, or other' }
  }
  if (body.termsAccepted !== true) {
    return { error: 'Guest must accept the terms and conditions' }
  }
  const termsVersion = requiredText(body.termsVersion, 'Terms version', 100)
  if (termsVersion.error) return termsVersion

  const billMediaId = body.billMediaId
  const signatureMediaId = body.signatureMediaId
  const idMediaId = body.idMediaId === undefined || body.idMediaId === '' ? null : body.idMediaId
  if (typeof billMediaId !== 'string' || !UUID_PATTERN.test(billMediaId)) {
    return { error: 'Bill photo is required' }
  }
  if (typeof signatureMediaId !== 'string' || !UUID_PATTERN.test(signatureMediaId)) {
    return { error: 'Customer signature is required' }
  }
  if (idMediaId !== null && (typeof idMediaId !== 'string' || !UUID_PATTERN.test(idMediaId))) {
    return { error: 'ID photo must be a valid media ID' }
  }

  const extraGuests = body.extraGuests === undefined || body.extraGuests === null
    ? []
    : body.extraGuests
  if (!Array.isArray(extraGuests)) {
    return { error: 'Additional guests must be an array' }
  }
  if (extraGuests.length > 6) {
    return { error: 'At most six additional guests may be registered' }
  }

  const normalizedGuests = []
  for (let index = 0; index < extraGuests.length; index += 1) {
    const guest = extraGuests[index]
    if (!guest || typeof guest !== 'object' || Array.isArray(guest)) {
      return { error: `Additional guest ${index + 1} must be an object` }
    }
    const name = requiredText(guest.name, `Additional guest ${index + 1} name`, 150)
    if (name.error) return name
    const guestIdNumber = optionalText(
      guest.idNumber,
      `Additional guest ${index + 1} ID number`,
      40,
    )
    if (guestIdNumber.error) return guestIdNumber
    if (guestIdNumber.value && !validIdNumber(guestIdNumber.value)) {
      return { error: `Additional guest ${index + 1} ID number format is invalid` }
    }
    normalizedGuests.push({
      name: name.value,
      id_number: guestIdNumber.value,
    })
  }

  return {
    value: {
      submissionId: body.submissionId.toLowerCase(),
      roomId: roomId.value,
      guestName: guestName.value,
      idNumber: idNumber.value.toUpperCase(),
      phone: phone.value,
      address: address.value,
      emergencyContact: emergencyContact.value,
      carReg: carReg.value,
      additionalTerms: additionalTerms.value,
      checkInConfirmedBy: body.checkInConfirmedBy.toLowerCase(),
      visitReason,
      checkInAt: checkInAt.value,
      checkOutAt: checkOutAt.value,
      amount,
      currency,
      paymentMethod: body.paymentMethod,
      termsAccepted: true,
      termsVersion: termsVersion.value,
      billMediaId: billMediaId.toLowerCase(),
      idMediaId: idMediaId?.toLowerCase() || null,
      signatureMediaId: signatureMediaId.toLowerCase(),
      extraGuests: normalizedGuests,
    },
  }
}

export default async function handler(request, response) {
  if (request.method !== 'POST') {
    return json(response, 405, { error: 'Method not allowed' })
  }
  const pageCaller = await requirePageAccess(request, response, 'bookings')
  if (!pageCaller) return

  let caller
  try {
    caller = await verifyTenantCaller(request)
  } catch (error) {
    return json(response, error.status || 401, { error: error.message })
  }

  const { userId, profile, organization } = caller
  if (!['org_admin', 'admin'].includes(profile.role)) {
    return json(response, 403, { error: 'Organization admin access required' })
  }

  const validation = validateCheckInPayload(request.body)
  if (validation.error) return json(response, 400, { error: validation.error })

  const { client, error: configError } = getAdminClient()
  if (configError || !client) {
    return json(response, 500, { error: 'Supabase server configuration is missing' })
  }

  const payload = validation.value
  let result
  try {
    result = await client.rpc('check_in_room_with_terms', {
      p_actor_id: userId,
      p_submission_id: payload.submissionId,
      p_room_id: payload.roomId,
      p_guest_name: payload.guestName,
      p_id_number: payload.idNumber,
      p_phone: payload.phone,
      p_address: payload.address,
      p_emergency_contact: payload.emergencyContact,
      p_car_reg: payload.carReg,
      p_visit_reason: payload.visitReason,
      p_check_in_at: payload.checkInAt,
      p_check_out_at: payload.checkOutAt,
      p_amount: payload.amount,
      p_currency: payload.currency,
      p_payment_method: payload.paymentMethod,
      p_terms_accepted: payload.termsAccepted,
      p_terms_version: payload.termsVersion,
      p_bill_media_id: payload.billMediaId,
      p_id_media_id: payload.idMediaId,
      p_signature_media_id: payload.signatureMediaId,
      p_check_in_confirmed_by: payload.checkInConfirmedBy,
      p_additional_terms: payload.additionalTerms,
      p_extra_guests: payload.extraGuests,
    })
  } catch (error) {
    console.error('check-in-room RPC request failed', {
      message: error.message,
      organizationId: organization.id,
      actorId: userId,
    })
    return json(response, 500, { error: 'Could not complete room check-in' })
  }
  const { data, error } = result

  if (error) {
    if (/Room must be Ready/i.test(error.message)) {
      return json(response, 409, { error: 'Room must be Ready before check-in' })
    }
    if (/Only active organization admins|account is inactive/i.test(error.message)) {
      return json(response, 403, { error: 'Active organization admin access is required' })
    }
    if (/Submission ID is already in use|Additional terms conflict/i.test(error.message)) {
      return json(response, 409, { error: 'This check-in submission conflicts with another request' })
    }
    if (/is not available in this organization/i.test(error.message)) {
      return json(response, 400, { error: 'A required photo or signature is unavailable; upload it again' })
    }
    if (/Registration number limit reached/i.test(error.message)) {
      return json(response, 409, { error: 'The registration number limit was reached for this date' })
    }
    console.error('check-in-room RPC failed', {
      code: error.code,
      message: error.message,
      organizationId: organization.id,
      actorId: userId,
    })
    return json(response, 500, { error: 'Could not complete room check-in' })
  }

  if (!data?.checkInId || !data?.registrationNo) {
    console.error('check-in-room RPC returned an invalid response', {
      organizationId: organization.id,
      actorId: userId,
    })
    return json(response, 500, { error: 'Could not verify the completed check-in' })
  }

  return json(response, 200, {
    success: true,
    checkInId: data.checkInId,
    registrationNo: data.registrationNo,
    statusHistoryId: data.statusHistoryId,
  })
}
