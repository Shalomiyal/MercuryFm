import { useEffect, useState } from 'react'
import { db } from '../lib/db'
import { supabase } from '../lib/supabase'
import { fetchCleanerEligibleMembers } from '../lib/rolePages'
import { friendlyError } from '../lib/format'

export default function ExchangedRoomCleanModal({
  open,
  exchange,
  cleaners: providedCleaners = null,
  onClose,
  onResolved,
}) {
  const [choice, setChoice] = useState('ready')
  const [cleanerId, setCleanerId] = useState('')
  const [cleaners, setCleaners] = useState([])
  const [cleanersLoading, setCleanersLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    if (!open || !exchange) return
    setChoice('ready')
    setCleanerId('')
    setError('')
    setSaving(false)

    if (Array.isArray(providedCleaners) && providedCleaners.length > 0) {
      setCleaners(providedCleaners)
      return
    }

    let cancelled = false
    setCleanersLoading(true)
    db()
      .then((orgDb) => fetchCleanerEligibleMembers(orgDb, { activeOnly: true }))
      .then((res) => {
        if (cancelled) return
        if (!res.error && Array.isArray(res.data)) {
          setCleaners(res.data)
        } else {
          setCleaners([])
        }
      })
      .catch(() => {
        if (!cancelled) setCleaners([])
      })
      .finally(() => {
        if (!cancelled) setCleanersLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [open, exchange, providedCleaners])

  if (!open || !exchange) return null

  async function handleSubmit(event) {
    event.preventDefault()
    if (saving) return
    setError('')

    if (choice === 'clean' && !cleanerId) {
      setError('Please select a cleaning staff member.')
      return
    }

    setSaving(true)
    try {
      const { data, error: rpcError } = await supabase.rpc('resolve_exchanged_room', {
        p_exchange_id: exchange.id,
        p_action: choice,
        p_cleaner_id: choice === 'clean' ? cleanerId : null,
      })
      if (rpcError) throw rpcError
      if (!data?.success) throw new Error(data?.error || 'Could not update exchanged room.')

      const cleanerName =
        choice === 'clean'
          ? cleaners.find((c) => c.id === cleanerId)?.full_name || ''
          : ''

      await onResolved?.({
        action: choice,
        roomId: exchange.from_room_id,
        cleanerName,
      })
      onClose?.()
    } catch (submitError) {
      setError(friendlyError(submitError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={() => {
        if (!saving) onClose?.()
      }}
    >
      <section
        className="modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="exchange-clean-modal-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <p className="eyebrow">
              {exchange.branch_id ? `${exchange.branch_id} · ` : ''}Room {exchange.from_room_id}
            </p>
            <h2 id="exchange-clean-modal-title">Exchanged room: Clean or Ready?</h2>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label="Close"
            disabled={saving}
            onClick={() => onClose?.()}
          >
            ×
          </button>
        </div>

        <form className="status-form" onSubmit={handleSubmit} noValidate>
          <p className="field-hint" style={{ marginTop: 0, marginBottom: 6 }}>
            Room <strong>{exchange.from_room_id}</strong> was exchanged to Room{' '}
            <strong>{exchange.to_room_id}</strong>. Choose whether it can go back to Ready or needs cleaning.
          </p>

          <div className="exchange-choice-grid" role="radiogroup" aria-label="Exchanged room status">
            <button
              type="button"
              role="radio"
              aria-checked={choice === 'ready'}
              className={`exchange-choice-card ${choice === 'ready' ? 'is-selected' : ''}`}
              onClick={() => {
                setError('')
                setChoice('ready')
              }}
              disabled={saving}
            >
              <strong>Ready</strong>
              <small>Pull status back to Ready (no cleaning needed)</small>
            </button>

            <button
              type="button"
              role="radio"
              aria-checked={choice === 'clean'}
              className={`exchange-choice-card ${choice === 'clean' ? 'is-selected' : ''}`}
              onClick={() => {
                setError('')
                setChoice('clean')
              }}
              disabled={saving}
            >
              <strong>Clean</strong>
              <small>Mark as Check Out and assign cleaning staff</small>
            </button>
          </div>

          {choice === 'clean' && (
            <div className="form-field" style={{ marginTop: 6 }}>
              <label htmlFor="exchange-clean-staff">Cleaning staff</label>
              <select
                id="exchange-clean-staff"
                value={cleanerId}
                onChange={(event) => {
                  setError('')
                  setCleanerId(event.target.value)
                }}
                disabled={saving || cleanersLoading || cleaners.length === 0}
                required
              >
                <option value="">
                  {cleanersLoading
                    ? 'Loading cleaning staff...'
                    : cleaners.length
                      ? 'Select cleaning staff'
                      : 'No active cleaning staff available'}
                </option>
                {cleaners.map((cleaner) => (
                  <option key={cleaner.id} value={cleaner.id}>
                    {cleaner.full_name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <div className="modal-actions">
            <button
              type="button"
              className="secondary-button"
              disabled={saving}
              onClick={() => onClose?.()}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="primary-button"
              disabled={saving || (choice === 'clean' && (cleanersLoading || cleaners.length === 0))}
            >
              {saving
                ? 'Saving...'
                : choice === 'ready'
                  ? 'Pull back to Ready'
                  : 'Mark Check Out & Assign'}
            </button>
          </div>
        </form>
      </section>
    </div>
  )
}
