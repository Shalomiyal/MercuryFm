import { useCallback, useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { useToast } from '../components/ui/ToastProvider'

const GPS_OPTIONS = {
  enableHighAccuracy: true,
  maximumAge: 0,
}

const SHIFT_RESTART_DELAY_MS = 30 * 60 * 1000

export function formatTime(dateString) {
  if (!dateString) return ''
  return new Date(dateString).toLocaleTimeString('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  })
}

export function mapsLink(lat, lng) {
  if (lat == null || lng == null) return null
  return `https://maps.google.com/?q=${lat},${lng}`
}

export function getPosition() {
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

function requireLocation(position) {
  if (position?.lat != null && position?.lng != null) return position
  const detail = position?.note ? ` (${position.note})` : ''
  throw new Error(`Please enable Location Services and allow location permission, then try again.${detail}`)
}

export function useShift({ enabled = true, onShiftChange } = {}) {
  const { toast } = useToast()
  const [state, setState] = useState({
    status: 'loading',
    record: null,
    loading: false,
    error: null,
  })

  const fetchStatus = useCallback(async () => {
    if (!enabled) return
    setState((s) => ({ ...s, status: 'loading' }))
    try {
      const { data, error } = await supabase.rpc('get_my_attendance_today')
      if (error) throw error
      if (!data.hasRecord) {
        setState({ status: 'not_checked_in', record: null, loading: false, error: null })
        return
      }
      if (data.isCheckedOut) {
        setState({ status: 'checked_out', record: data.record, loading: false, error: null })
      } else if (data.isCheckedIn) {
        setState({ status: 'checked_in', record: data.record, loading: false, error: null })
      } else {
        setState({ status: 'not_checked_in', record: null, loading: false, error: null })
      }
    } catch (err) {
      setState({ status: 'error', record: null, loading: false, error: err.message })
    }
  }, [enabled])

  const checkIn = useCallback(async () => {
    if (!enabled) return
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const { lat, lng, accuracy } = requireLocation(await getPosition())
      const { data, error } = await supabase.rpc('staff_check_in', {
        p_lat: lat,
        p_lng: lng,
        p_accuracy: accuracy,
        p_note: null,
      })
      if (error) throw error
      if (!data?.success && data?.existingRecord) {
        const existing = data.existingRecord
        const rec = {
          id: existing.id,
          work_date: existing.workDate,
          check_in_at: existing.checkInAt,
          check_out_at: null,
        }
        setState({ status: 'checked_in', record: rec, loading: false, error: null })
        toast('You are already checked in. Check out when your shift is complete.', { tone: 'success' })
        if (onShiftChange) onShiftChange('checked_in')
        return
      }
      if (!data?.success) throw new Error(data?.error || 'Check-in failed')
      const rec = data.record || {}
      toast(`Checked in at ${formatTime(rec.check_in_at)}`, { tone: 'success' })
      setState({ status: 'checked_in', record: rec, loading: false, error: null })
      if (onShiftChange) onShiftChange('checked_in')
    } catch (err) {
      setState((s) => ({ ...s, error: err.message, loading: false }))
      toast(err.message || 'Check-in failed', { tone: 'error' })
    }
  }, [enabled, toast, onShiftChange])

  const checkOut = useCallback(async () => {
    if (!enabled) return
    setState((s) => ({ ...s, loading: true, error: null }))
    try {
      const { lat, lng, accuracy } = requireLocation(await getPosition())
      const { data, error } = await supabase.rpc('staff_check_out', {
        p_lat: lat,
        p_lng: lng,
        p_accuracy: accuracy,
        p_note: null,
      })
      if (error) throw error
      if (!data?.success) throw new Error(data?.error || 'Check-out failed')
      const rec = data.record || {}
      toast(`Checked out at ${formatTime(rec.check_out_at)}`, { tone: 'success' })
      setState({ status: 'checked_out', record: rec, loading: false, error: null })
      if (onShiftChange) onShiftChange('checked_out')
    } catch (err) {
      setState((s) => ({ ...s, error: err.message, loading: false }))
      toast(err.message || 'Check-out failed', { tone: 'error' })
    }
  }, [enabled, toast, onShiftChange])

  useEffect(() => {
    fetchStatus()
  }, [fetchStatus])

  useEffect(() => {
    if (state.status !== 'checked_out' || !state.record?.check_out_at) return undefined

    const checkedOutAt = new Date(state.record.check_out_at).getTime()
    if (!Number.isFinite(checkedOutAt)) return undefined

    const makeCheckInAvailable = () => {
      setState((current) => {
        if (current.status !== 'checked_out') return current
        return { status: 'not_checked_in', record: null, loading: false, error: null }
      })
    }
    const remaining = checkedOutAt + SHIFT_RESTART_DELAY_MS - Date.now()

    if (remaining <= 0) {
      makeCheckInAvailable()
      return undefined
    }

    const timer = window.setTimeout(makeCheckInAvailable, remaining)
    return () => window.clearTimeout(timer)
  }, [state.status, state.record?.check_out_at])

  return { state, checkIn, checkOut, refresh: fetchStatus }
}
