import { useAuth } from '@contexts/AuthContext'
import { useShift, formatTime, mapsLink } from '../hooks/useShift'

export default function ShiftBanner({
  variant = 'default', // 'default' | 'compact'
  className = '',
  onShiftChange,
}) {
  const { profile } = useAuth()
  const isEligible = profile?.role === 'admin' || profile?.role === 'cleaner'
  const { state, checkIn, checkOut, refresh } = useShift({ enabled: isEligible, onShiftChange })

  const record = state.record

  if (!isEligible) return null

  if (state.status === 'loading') {
    return (
      <div className={`shift-banner ${className}`} role="status" aria-live="polite">
        <div className="shift-banner-loading">Loading shift status…</div>
      </div>
    )
  }

  if (state.status === 'error') {
    return (
      <div className={`shift-banner shift-banner-error ${className}`} role="alert">
        <div className="shift-banner-error-content">
          <span className="shift-banner-error-icon">⚠</span>
          <span>Unable to load shift status</span>
          <button type="button" className="text-button" onClick={refresh}>
            Retry
          </button>
        </div>
        {state.error && <p className="shift-banner-error-detail">{state.error}</p>}
      </div>
    )
  }

  if (state.status === 'not_checked_in') {
    return (
      <div className={`shift-banner shift-banner-not-checked-in ${className}`}>
        <div className="shift-banner-content">
          <div className="shift-banner-icon">🕐</div>
          <div className="shift-banner-text">
            <strong>Not checked in</strong>
            <span>Start your shift to begin tracking</span>
          </div>
        </div>
        <button
          type="button"
          className="primary-button shift-banner-action"
          onClick={checkIn}
          disabled={state.loading}
        >
          {state.loading ? 'Checking in…' : 'Check In'}
        </button>
      </div>
    )
  }

  if (state.status === 'checked_in') {
    const checkInTime = formatTime(record.check_in_at)
    const gpsNote = record.check_in_note
    const hasLocation = record.check_in_lat != null && record.check_in_lng != null

    return (
      <div className={`shift-banner shift-banner-checked-in ${className}`}>
        <div className="shift-banner-content">
          <div className="shift-banner-icon">✅</div>
          <div className="shift-banner-text">
            <strong>Checked in at {checkInTime}{hasLocation ? ' 📍' : ''}</strong>
          </div>
        </div>
        <div className="shift-banner-details">
          {gpsNote && (
            <span className="shift-banner-gps-note">⚠ {gpsNote}</span>
          )}
          {hasLocation && (
            <a
              href={mapsLink(record.check_in_lat, record.check_in_lng)}
              target="_blank"
              rel="noopener noreferrer"
              className="shift-banner-map-link"
            >
              📍 View on map
            </a>
          )}
        </div>
        <button
          type="button"
          className="secondary-button danger shift-banner-action"
          onClick={checkOut}
          disabled={state.loading}
        >
          {state.loading ? 'Checking out…' : 'Check Out'}
        </button>
      </div>
    )
  }

  if (state.status === 'checked_out') {
    const checkInTime = formatTime(record.check_in_at)
    const checkOutTime = formatTime(record.check_out_at)
    const gpsNote = record.check_out_note
    const hasCheckInLoc = record.check_in_lat != null && record.check_in_lng != null
    const hasCheckOutLoc = record.check_out_lat != null && record.check_out_lng != null

    return (
      <div className={`shift-banner shift-banner-checked-out ${className}`}>
        <div className="shift-banner-content">
          <div className="shift-banner-icon">🏁</div>
          <div className="shift-banner-text">
            <strong>Shift completed · {checkInTime} – {checkOutTime}</strong>
          </div>
        </div>
        <div className="shift-banner-details">
          {gpsNote && (
            <span className="shift-banner-gps-note">⚠ {gpsNote}</span>
          )}
          {hasCheckInLoc ? (
            <a
              href={mapsLink(record.check_in_lat, record.check_in_lng)}
              target="_blank"
              rel="noopener noreferrer"
              className="shift-banner-map-link"
            >
              📍 Check-in location
            </a>
          ) : (
            <span className="shift-banner-gps-note">Check-in: Location unavailable</span>
          )}
          {hasCheckOutLoc ? (
            <a
              href={mapsLink(record.check_out_lat, record.check_out_lng)}
              target="_blank"
              rel="noopener noreferrer"
              className="shift-banner-map-link"
            >
              📍 Check-out location
            </a>
          ) : (
            <span className="shift-banner-gps-note">Check-out: Location unavailable</span>
          )}
        </div>
        <button
          type="button"
          className="primary-button shift-banner-action"
          onClick={refresh}
        >
          Start New Shift
        </button>
      </div>
    )
  }

  return null
}

export { getPosition, formatTime, mapsLink } from '../hooks/useShift'