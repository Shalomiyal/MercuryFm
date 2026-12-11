import { useState } from 'react'
import { supabase } from '../lib/supabase'
import { friendlyError } from '../lib/format'

export default function TaskResetModal({ task, currentState, onClose, onReset }) {
  const [reason, setReason] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  if (!task) return null
  const target = currentState === 'completed' ? 'In progress' : 'Not started'

  async function submit(event) {
    event.preventDefault()
    if (reason.trim().length < 5) {
      setError('Enter a clear reason of at least 5 characters.')
      return
    }
    setSaving(true)
    setError('')
    try {
      const { data, error: rpcError } = await supabase.rpc('reset_my_task_state', {
        p_daily_task_id: task.task_id || task.id,
        p_reason: reason.trim(),
      })
      if (rpcError) throw rpcError
      if (!data?.success) throw new Error(data?.error || 'Could not reset task.')
      await onReset?.(data)
      onClose?.()
    } catch (resetError) {
      setError(friendlyError(resetError))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={() => !saving && onClose?.()}>
      <section className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="task-reset-title" onMouseDown={(event) => event.stopPropagation()}>
        <div className="modal-heading">
          <div>
            <p className="eyebrow">Correct task status</p>
            <h2 id="task-reset-title">Reset {task.task_name || 'task'}?</h2>
          </div>
          <button type="button" className="icon-button" disabled={saving} onClick={onClose} aria-label="Close">×</button>
        </div>
        <form className="status-form" onSubmit={submit}>
          <div className="room-reset-summary">
            <span>Current: <strong>{currentState === 'completed' ? 'Completed' : 'In progress'}</strong></span>
            <span>Return to: <strong>{target}</strong></span>
          </div>
          <label>
            <span className="field-label">Reason for reset <span className="required-mark">*</span></span>
            <textarea value={reason} onChange={(event) => setReason(event.target.value)} rows={3} maxLength={500} placeholder="Explain what was submitted by mistake" required />
          </label>
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="modal-actions">
            <button type="button" className="secondary-button" disabled={saving} onClick={onClose}>Cancel</button>
            <button type="submit" className="primary-button" disabled={saving || reason.trim().length < 5}>{saving ? 'Resetting...' : 'Confirm reset'}</button>
          </div>
        </form>
      </section>
    </div>
  )
}
