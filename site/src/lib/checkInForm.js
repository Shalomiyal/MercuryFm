const NIC_PATTERN = /^(?:\d{9}[vx]|\d{12})$/i
const PASSPORT_PATTERN = /^[a-z0-9][a-z0-9/-]{4,19}$/i
const PHONE_PATTERN = /^(?:07\d{8}|\+947\d{8})$/
const AMOUNT_PATTERN = /^\d{1,10}(?:\.\d{1,2})?$/

function toLocalDateTimeValue(date) {
  const localDate = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  return localDate.toISOString().slice(0, 16)
}

export function createCheckInForm({ checkInConfirmedBy = '' } = {}) {
  const checkIn = new Date()
  const checkOut = new Date(checkIn)
  checkOut.setDate(checkOut.getDate() + 1)
  checkOut.setHours(11, 0, 0, 0)

  return {
    guestName: '',
    idNumber: '',
    phone: '',
    address: '',
    emergencyContact: '',
    carReg: '',
    visitReason: '',
    checkInAt: toLocalDateTimeValue(checkIn),
    checkOutAt: toLocalDateTimeValue(checkOut),
    amount: '',
    paymentMethod: '',
    checkInConfirmedBy,
    termsAccepted: false,
    additionalTerms: '',
    extraGuests: [],
  }
}

function isValidIdentity(value) {
  return NIC_PATTERN.test(value) || PASSPORT_PATTERN.test(value)
}

export function validateCheckInForm(form, { hasBill, hasSignature }) {
  const errors = {}
  const guestName = form.guestName.trim()
  const idNumber = form.idNumber.trim()
  const phone = form.phone.trim()
  const amount = form.amount.trim()

  if (!hasBill) errors.bill = 'Bill photo is required.'
  if (!guestName) errors.guestName = 'Guest name is required.'
  else if (guestName.length > 150) errors.guestName = 'Guest name must be at most 150 characters.'
  if (!idNumber) errors.idNumber = 'NIC or passport number is required.'
  else if (idNumber.length > 40 || !isValidIdentity(idNumber)) {
    errors.idNumber = 'Enter a valid Sri Lankan NIC or passport number.'
  }
  if (!phone) errors.phone = 'Telephone number is required.'
  else if (!PHONE_PATTERN.test(phone)) {
    errors.phone = 'Use 07XXXXXXXX or +947XXXXXXXX.'
  }
  if (form.address.trim().length > 500) errors.address = 'Address must be at most 500 characters.'
  if (form.emergencyContact.trim().length > 150) {
    errors.emergencyContact = 'Emergency contact must be at most 150 characters.'
  }
  if (form.carReg.trim().length > 32) errors.carReg = 'Vehicle registration must be at most 32 characters.'
  if (form.additionalTerms.trim().length > 1000) {
    errors.additionalTerms = 'Additional terms must be at most 1000 characters.'
  }
  if (form.visitReason && !['business', 'holiday', 'other'].includes(form.visitReason)) {
    errors.visitReason = 'Select a valid reason for the visit.'
  }

  if (!form.checkInAt || Number.isNaN(new Date(form.checkInAt).getTime())) {
    errors.checkInAt = 'Check-in date and time are required.'
  }
  if (!form.checkOutAt || Number.isNaN(new Date(form.checkOutAt).getTime())) {
    errors.checkOutAt = 'Check-out date and time are required.'
  } else if (
    form.checkInAt &&
    !Number.isNaN(new Date(form.checkInAt).getTime()) &&
    new Date(form.checkOutAt) <= new Date(form.checkInAt)
  ) {
    errors.checkOutAt = 'Check-out must be later than check-in.'
  }

  if (!amount) errors.amount = 'Amount is required.'
  else if (!AMOUNT_PATTERN.test(amount) || !Number.isFinite(Number(amount))) {
    errors.amount = 'Enter a non-negative amount with up to two decimal places.'
  }
  if (!['cash', 'online_payment', 'card_payment', 'bank_transfer', 'other'].includes(form.paymentMethod)) {
    errors.paymentMethod = 'Select a valid payment method.'
  }
  if (!form.checkInConfirmedBy) {
    errors.checkInConfirmedBy = 'Select who confirmed this check-in.'
  }
  if (form.termsAccepted !== true) errors.termsAccepted = 'Guest agreement is required.'
  if (!hasSignature) errors.signature = 'Customer signature is required.'
  if (form.extraGuests.length > 6) errors.extraGuests = 'You can add up to six additional guests.'

  form.extraGuests.forEach((guest, index) => {
    const name = guest.name.trim()
    const id = guest.idNumber.trim()
    if (!name) errors[`extraGuests.${index}.name`] = 'Guest name is required.'
    else if (name.length > 150) {
      errors[`extraGuests.${index}.name`] = 'Name must be at most 150 characters.'
    }
    if (id && (id.length > 40 || !isValidIdentity(id))) {
      errors[`extraGuests.${index}.idNumber`] = 'Enter a valid NIC or passport number.'
    }
  })

  return errors
}

export function createCheckInSubmissionId() {
  const bytes = new Uint8Array(16)
  window.crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

export function buildCheckInPayload(form, {
  submissionId,
  roomId,
  billMediaId,
  idMediaId,
  signatureMediaId,
}) {
  return {
    submissionId,
    roomId,
    guestName: form.guestName.trim(),
    idNumber: form.idNumber.trim().toUpperCase(),
    phone: form.phone.trim().startsWith('0') ? `+94${form.phone.trim().slice(1)}` : form.phone.trim(),
    address: form.address.trim(),
    emergencyContact: form.emergencyContact.trim(),
    carReg: form.carReg.trim(),
    visitReason: form.visitReason || null,
    checkInAt: form.checkInAt,
    checkOutAt: form.checkOutAt,
    amount: form.amount.trim(),
    currency: 'LKR',
    paymentMethod: form.paymentMethod,
    checkInConfirmedBy: form.checkInConfirmedBy,
    termsAccepted: form.termsAccepted,
    additionalTerms: form.additionalTerms.trim(),
    termsVersion: 'guest-registration-v1',
    billMediaId,
    idMediaId: idMediaId || null,
    signatureMediaId,
    extraGuests: form.extraGuests.map((guest) => ({
      name: guest.name.trim(),
      idNumber: guest.idNumber.trim().toUpperCase(),
    })),
  }
}
