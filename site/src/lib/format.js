const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
})

function parseDate(value) {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value

  const dateOnly = String(value).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (dateOnly) {
    const [, yearText, monthText, dayText] = dateOnly
    const year = Number(yearText)
    const month = Number(monthText)
    const day = Number(dayText)
    const date = new Date(0)
    date.setFullYear(year, month - 1, day)
    date.setHours(0, 0, 0, 0)
    if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
      return null
    }
    return date
  }

  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-US', {
  hour: 'numeric',
  minute: '2-digit',
  hour12: true,
})

const PAYMENT_LABELS = {
  cash: 'Cash',
  online_payment: 'Online payment',
  card_payment: 'Card payment',
  bank_transfer: 'Bank transfer',
  other: 'Other',
  paid: 'Paid',
  partial: 'Partial',
  pending: 'Pending',
}

export function formatPayment(value) {
  if (!value) return 'Not recorded'
  return PAYMENT_LABELS[value] || value.replace(/_/g, ' ')
}

export function formatDate(value) {
  const date = parseDate(value)
  return date ? DATE_FORMAT.format(date) : 'Not set'
}

export function parseDateInput(value) {
  const match = String(value || '')
    .trim()
    .match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/)
  if (!match) return ''

  const day = Number(match[1])
  const month = Number(match[2])
  const year = Number(match[3])
  const date = new Date(0)
  date.setFullYear(year, month - 1, day)
  date.setHours(0, 0, 0, 0)
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return ''
  }

  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

export function formatDateTime(value) {
  const date = parseDate(value)
  if (!date) return 'Not set'
  return `${DATE_FORMAT.format(date)} · ${TIME_FORMAT.format(date)}`
}

export function formatTime(value) {
  const date = parseDate(value)
  if (!date) return 'Not set'
  return TIME_FORMAT.format(date)
}

export function formatRelative(value, now = Date.now()) {
  if (!value) return 'just now'
  const timestamp = typeof value === 'number' ? value : new Date(value).getTime()
  if (!Number.isFinite(timestamp)) return 'just now'
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000))
  if (seconds < 10) return 'just now'
  if (seconds < 60) return `${seconds} seconds ago`
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? '' : 's'} ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours} hour${hours === 1 ? '' : 's'} ago`
  const days = Math.round(hours / 24)
  return `${days} day${days === 1 ? '' : 's'} ago`
}

// Turns raw database/auth errors into short, actionable messages. Detailed
// errors stay in the browser console for support, not in the UI.
export function friendlyError(error) {
  const message = String(error?.message || error || '').toLowerCase()
  if (!message) return 'Something went wrong. Please try again.'
  if (/failed to fetch|networkerror|load failed|timeout|timed out/.test(message)) {
    return 'Could not reach the server. Check your connection and try again.'
  }
  if (/jwt|expired|session|refresh token|not authenticated/.test(message)) {
    return 'Your session expired. Please sign in again.'
  }
  if (/permission denied|rls|not authorized|forbidden|insufficient/.test(message)) {
    return 'You do not have access to that information.'
  }
  if (/duplicate|already exists|unique constraint/.test(message)) {
    return 'That record already exists.'
  }
  if (/foreign key|does not exist/.test(message)) {
    return 'A related record could not be found. Refresh and try again.'
  }
  return error?.message || 'Could not complete the request. Please try again.'
}
