import { useCallback, useEffect, useState } from 'react'
import { supabase } from '@lib/supabase'
import { useAuth } from '@contexts/AuthContext'
import { useDataRefresh } from '@contexts/DataRefreshContext'
import { useToast } from '@components/ui/ToastProvider'

const GPS_OPTIONS = {
  enableHighAccuracy: true,
  timeout: 10000,
  maximumAge: 0,
}

function formatTime(dateString) {
  if (!dateString) return ''
  return new Date(dateString).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

function formatDuration(seconds) {
  if (!seconds || seconds < 0) return '—'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0) return `${hours}h ${minutes}m`
  return `${minutes}m`
}

function mapsLink(lat, lng) {
  if (lat == null || lng == null) return null
  return `https://maps.google.com/?q=${lat},${lng}`
}

function getPosition() {
  return new Promise((resolve) => {
    if (!navigator.geolocation) {
      resolve({ lat: null, lng: null, accuracy: null, note: 'Location unavailable (not supported)' })
      return
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        resolve({
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracy: pos.coords.accuracy,
          note: null,
        })
      },
      (err) => {
        let note = 'Location unavailable'
        if (err.code === err.PERMISSION_DENIED) note = 'Location permission denied'
        else if (err.code === err.TIMEOUT) note = 'Location request timed out'
        else if (err.code === err.POSITION_UNAVAILABLE) note = 'Location unavailable'
        resolve({ lat: null, lng: null, accuracy: null, note })
      },
      GPS_OPTIONS
    )
  })
}

export default function ShiftBanner({
  variant = 'default', // 'default' | 'compact'
  className = '',
  onShiftChange,
}) {
  const { profile } = useAuth()
  const { toast } = useToast()
  const [state, setState] = useState({
    status: 'loading',
    record: null,
    loading: false,
    error: null,
  })

  const isAdmin = profile?.role === 'org_admin' || profile?.role === 'admin'

  const fetchStatus = useCallback(async () => {
    setState((s) => ({ ...s, status: 'loading' }))
    try {
      const { data, error } = await supabase.rpc('get_my_attendance_today')
      if (error) throw error
      if (!data.hasRecord) {
        setState({ status: 'not_checked_in', record: null, loading: false, error: null })
        return
      }
      const { record, isCheckedIn, isCheckedOut } = data
      if (isCheckedOut) {
        setState({ status: 'checked_out', record: data.record, loading: false, error: null })
      } else if (isCheckedIn) {
        setState({ status: 'checked_in', record: data.record, loading: false, error: null })
      } else {
        setState({ status: 'not_checked_in', record: null, loading: false, error: null })
      }
    } catch (err) {
      setState({ status: 'error', record: null, loading: false, error: err.message })
    }
  }, [])

  const getPosition = useCallback(() => {
    return new Promise((resolve) => {
      if (!navigator.geolocation) {
        resolve({ lat: null, lng: null, accuracy: null, note: 'Location unavailable (not supported)' })
        return
      }
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          resolve({
            lat: pos.coords.latitude,
            lng: pos.coords.longitude,
            accuracy: pos.coords.accuracy,
            note: null,
          })
        },
        (err) => {
          let note = 'Location unavailable'
          if (err.code === err.PERMISSION_DENIED) note = 'Location permission denied'
          else if (err.code === err.TIMEOUT) note = 'Location request timed out'
          else if (err.code === err.POSITION_UNAVAILABLE) note = 'Location unavailable'
          resolve({ lat: null, lng: null, accuracy: null, note })
        },
        GPS_OPTIONS
      )
    })
  }, [])

  const handleCheckIn = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const { lat, lng, accuracy, note: gpsNote } = await getPosition()
      const { error } = await supabase.rpc('staff_check_in', {
        p_lat: lat,
        p_lng: lng,
        p_accuracy: accuracy,
        p_note: gpsNote,
      })
      if (error) throw error
      toast({ tone: 'success', message: 'Checked in successfully' })
      if (onShiftChange) onShiftChange('checked_in')
      await fetchStatus()
    } catch (err) {
      setState((s) => ({ ...s, error: err.message, loading: false }))
      toast({ tone: 'error', message: err.message || 'Check-in failed' })
    }
  }, [])

  const handleCheckOut = useCallback(async () => {
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const { lat, lng, accuracy, note: gpsNote } = await getPosition()
      const { error } = await supabase.rpc('staff_check_out', {
        p_lat: lat,
        p_lng: lng,
        p_accuracy: accuracy,
        p_note: gpsNote,
      })
      if (error) throw error
      toast({ tone: 'success', message: 'Checked out successfully' })
      if (onShiftChange) onShiftChange('checked_out')
      await fetchStatus()
    } catch (err) {
      setState((s) => ({ ...s, error: err.message, loading: false }))
      toast({ tone: 'error', message: err.message || 'Check-out failed' })
    }
  }, [])

  const refresh = useCallback(() => {
    fetchStatus()
  }, [fetchStatus])

  useEffect(() => {
    fetchStatus()
  }, [fetchStatus])

  const record = state.record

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
          <button type="button" className="text-button" onClick={fetchStatus}>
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
          onClick={handleCheckIn}
          disabled={false}
        >
          Check In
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
            <strong>Checked in</strong>
            <span>Since {checkInTime}</span>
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
          onClick={handleCheckOut}
        >
          Check Out
        </button>
      </div>
    )
  }

  if (state.status === 'checked_out') {
    const checkInTime = formatTime(record.check_in_at)
    const checkOutTime = formatTime(record.check_out_at)
    const duration = record.check_out_at && record.check_in_at
      ? (new Date(record.check_out_at).getTime() - new Date(record.check_in_at).getTime()) / 1000
      : null
    const gpsNote = record.check_out_note
    const hasLocation = record.check_out_lat != null && record.check_out_lng != null

    return (
      <div className={`shift-banner shift-banner-checked-out ${className}`}>
        <div className="shift-banner-content">
          <div className="shift-banner-icon">🏁</div>
          <div className="shift-banner-text">
            <strong>Shift completed</strong>
            <span>{checkInTime} – {formatTime(record.check_out_at)} ({formatDuration((new Date(record.check_out_at).getTime() - new Date(record.check_in_at).getTime()) / 1000)})</span>
          </div>
        </div>
        <div className="shift-banner-details">
          {gpsNote && (
            <span className="shift-banner-gps-note">⚠ {gpsNote}</span>
          )}
          {hasLocation && (
            <a
              href={mapsLink(record.check_out_lat, record.check_out_lng)}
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
          className="primary-button shift-banner-action"
          onClick={() => fetchStatus()}
        >
          Start New Shift
        </button>
      </div>
    )
  }

  return null
}

export { getPosition, formatTime, formatDuration, mapsLink }