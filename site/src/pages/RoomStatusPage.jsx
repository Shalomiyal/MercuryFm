import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { usePagination } from '../hooks/usePagination'
import { db, resolveMySchema } from '../lib/db'
import { supabase } from '../lib/supabase'
import { formatDateTime, friendlyError } from '../lib/format'
import { checkInRoom, ROOM_STATUSES, setRoomStatus, statusLabel } from '../lib/rooms'
import {
  compressPhoto,
  generatePhotoThumbnail,
  getImageDimensions,
  uploadRoomStatusMedia,
  uploadSignature,
} from '../lib/media'
import CameraCapture from '../components/ui/CameraCapture'
import DataTable from '../components/ui/DataTable'
import EmptyState from '../components/ui/EmptyState'
import LoadMoreButton from '../components/ui/LoadMoreButton'
import PageHeader from '../components/ui/PageHeader'
import SignaturePad from '../components/ui/SignaturePad'
import StatCard from '../components/ui/StatCard'
import StatusBadge from '../components/ui/StatusBadge'
import { useToast } from '../components/ui/ToastProvider'
import {
  buildCheckInPayload,
  createCheckInForm,
  createCheckInSubmissionId,
  validateCheckInForm,
} from '../lib/checkInForm'

export default function RoomStatusPage() {
  const { profile, schemaName } = useAuth()
  const { revision } = useDataRefresh()
  const { toast } = useToast()
  const [rooms, setRooms] = useState([])
  const [branches, setBranches] = useState([])
  const [branch, setBranch] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState('room_id')
  const [sortDir, setSortDir] = useState('asc')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // New action modal state
  const [actionRoom, setActionRoom] = useState(null)
  const [actionType, setActionType] = useState(null) // 'check_in' | 'check_out' | 'ready'
  const [photos, setPhotos] = useState([])
  const [activeSlot, setActiveSlot] = useState(0)
  const [saving, setSaving] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [formError, setFormError] = useState('')
  const [checkInForm, setCheckInForm] = useState(createCheckInForm)
  const [checkInErrors, setCheckInErrors] = useState({})
  const [signature, setSignature] = useState(null)
  const [signatureOpen, setSignatureOpen] = useState(false)
  const [retryPayload, setRetryPayload] = useState(null)
  const submissionIdRef = useRef(null)
  const uploadedMediaIdsRef = useRef({ bill: null, idPhoto: null, signature: null })
  const checkInFieldRefs = useRef({})

  // History modal state
  const [historyRoom, setHistoryRoom] = useState(null)
  const [history, setHistory] = useState([])
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')

  const canManageStatus =
    profile?.role === 'org_admin' || profile?.role === 'admin'

  function resetCheckInState() {
    if (signature?.previewUrl) URL.revokeObjectURL(signature.previewUrl)
    setCheckInForm(createCheckInForm())
    setCheckInErrors({})
    setSignature(null)
    setSignatureOpen(false)
    setRetryPayload(null)
    submissionIdRef.current = null
    uploadedMediaIdsRef.current = { bill: null, idPhoto: null, signature: null }
    checkInFieldRefs.current = {}
  }

  const loadRooms = useCallback(async () => {
    setLoading(true)
    setError('')
    let orgDb
    try {
      orgDb = await db()
    } catch (tenantError) {
      setError(tenantError.message)
      setRooms([])
      setBranches([])
      setLoading(false)
      return
    }
    const [{ data: branchData, error: branchError }, { data: roomData, error: roomError }] =
      await Promise.all([
        orgDb.from('branches').select('branch_id').order('branch_id'),
        orgDb
          .from('rooms')
          .select('room_id, branch_id, current_status, status_time, updated_at')
          .order('room_id'),
      ])
    if (branchError || roomError) {
      setError(friendlyError(branchError || roomError || new Error('Could not load rooms.')))
      setRooms([])
      setBranches([])
    } else {
      setBranches(branchData || [])
      setRooms(roomData || [])
    }
    setLoading(false)
  }, [])

  useEffect(() => {
    loadRooms()
  }, [loadRooms, revision])

  const visibleRooms = useMemo(() => {
    const term = search.trim().toLowerCase()
    const filtered = rooms.filter((room) => {
      if (branch !== 'all' && room.branch_id !== branch) return false
      if (statusFilter !== 'all' && (room.current_status || 'none') !== statusFilter) return false
      if (term) {
        const hay = `${room.room_id} ${room.branch_id} ${room.current_status || ''}`.toLowerCase()
        if (!hay.includes(term)) return false
      }
      return true
    })
    return [...filtered].sort((a, b) => {
      const valA = String(a[sortBy] || '')
      const valB = String(b[sortBy] || '')
      const cmp = valA.localeCompare(valB, undefined, { numeric: true })
      return sortDir === 'asc' ? cmp : -cmp
    })
  }, [rooms, branch, statusFilter, search, sortBy, sortDir])

  const roomPagination = usePagination(visibleRooms.length, 15, 15)

  function handleSort(columnKey) {
    if (sortBy === columnKey) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(columnKey)
      setSortDir('asc')
    }
  }

  function openActionModal(room, type) {
    if (!canManageStatus) {
      setError('Only organization admins and admins can update room status.')
      return
    }
    setActionRoom(room)
    setActionType(type)
    setPhotos([])
    setActiveSlot(0)
    setUploadProgress(0)
    setFormError('')
    resetCheckInState()
  }

  function closeActionModal() {
    photos.forEach((p) => {
      if (p?.previewUrl) URL.revokeObjectURL(p.previewUrl)
    })
    if (signature?.previewUrl) URL.revokeObjectURL(signature.previewUrl)
    setActionRoom(null)
    setActionType(null)
    setPhotos([])
    setActiveSlot(0)
    setUploadProgress(0)
    setFormError('')
    setCheckInForm(createCheckInForm())
    setCheckInErrors({})
    setSignature(null)
    setSignatureOpen(false)
    setRetryPayload(null)
    submissionIdRef.current = null
    uploadedMediaIdsRef.current = { bill: null, idPhoto: null, signature: null }
    checkInFieldRefs.current = {}
  }

  async function handlePhotoCapture(slotIndex, file) {
    if (!file) return
    setFormError('')
    try {
      const compressed = await compressPhoto(file)
      const [dims, thumb] = await Promise.all([
        getImageDimensions(compressed),
        generatePhotoThumbnail(compressed),
      ])
      const previewUrl = URL.createObjectURL(compressed)
      uploadedMediaIdsRef.current[slotIndex === 0 ? 'bill' : 'idPhoto'] = null

      setPhotos((prev) => {
        const next = [...prev]
        if (next[slotIndex]?.previewUrl) {
          URL.revokeObjectURL(next[slotIndex].previewUrl)
        }
        next[slotIndex] = {
          file: compressed,
          thumbFile: thumb,
          previewUrl,
          width: dims.width,
          height: dims.height,
        }
        return next
      })
      setCheckInErrors((prev) => ({ ...prev, bill: '' }))

    } catch (err) {
      setFormError(friendlyError(err))
    }
  }

  function handleRetake(slotIndex) {
    uploadedMediaIdsRef.current[slotIndex === 0 ? 'bill' : 'idPhoto'] = null
    setPhotos((prev) => {
      const next = [...prev]
      if (next[slotIndex]?.previewUrl) {
        URL.revokeObjectURL(next[slotIndex].previewUrl)
      }
      next[slotIndex] = null
      return next
    })
    setActiveSlot(slotIndex)
  }

  function updateCheckInField(field, value) {
    setCheckInForm((prev) => ({ ...prev, [field]: value }))
    setCheckInErrors((prev) => ({ ...prev, [field]: '' }))
  }

  function validateCheckInField(field) {
    const errors = validateCheckInForm(checkInForm, {
      hasBill: Boolean(photos[0]?.file),
      hasSignature: Boolean(signature?.blob),
    })
    setCheckInErrors((prev) => ({ ...prev, [field]: errors[field] || '' }))
  }

  function updateAdditionalGuest(index, field, value) {
    setCheckInForm((prev) => ({
      ...prev,
      extraGuests: prev.extraGuests.map((guest, guestIndex) =>
        guestIndex === index ? { ...guest, [field]: value } : guest,
      ),
    }))
    setCheckInErrors((prev) => ({ ...prev, [`extraGuests.${index}.${field}`]: '' }))
  }

  function removeAdditionalGuest(index) {
    setCheckInForm((prev) => ({
      ...prev,
      extraGuests: prev.extraGuests.filter((_, guestIndex) => guestIndex !== index),
    }))
    setCheckInErrors((prev) => Object.fromEntries(
      Object.entries(prev).filter(([key]) => !key.startsWith('extraGuests.')),
    ))
  }

  function focusFirstCheckInError(errors) {
    const firstError = Object.keys(errors)[0]
    if (!firstError) return
    const target = checkInFieldRefs.current[firstError] ||
      checkInFieldRefs.current[firstError.split('.')[0]]
    window.requestAnimationFrame(() => target?.focus())
  }

  function handleSignatureSave(blob, previewUrl) {
    if (signature?.previewUrl) URL.revokeObjectURL(signature.previewUrl)
    uploadedMediaIdsRef.current.signature = null
    setSignature({ blob, previewUrl, mediaId: null })
    setCheckInErrors((prev) => ({ ...prev, signature: '' }))
    setSignatureOpen(false)
  }

  function removeSignature() {
    if (signature?.previewUrl) URL.revokeObjectURL(signature.previewUrl)
    uploadedMediaIdsRef.current.signature = null
    setSignature(null)
    setCheckInErrors((prev) => ({ ...prev, signature: 'Customer signature is required.' }))
  }

  async function submitCheckInPayload(payload) {
    setRetryPayload(payload)
    setUploadProgress(90)
    try {
      const result = await checkInRoom(payload)
      setUploadProgress(100)
      toast(`Check-in complete. Registration ${result.registrationNo}.`, { tone: 'success' })
      closeActionModal()
      await loadRooms()
    } catch (err) {
      setFormError(friendlyError(err))
      if (err?.status >= 400 && err.status < 500) {
        setRetryPayload(null)
        submissionIdRef.current = null
      }
    } finally {
      setSaving(false)
    }
  }

  async function handleCheckInSubmit() {
    setFormError('')
    if (retryPayload) {
      setSaving(true)
      await submitCheckInPayload(retryPayload)
      return
    }

    const errors = validateCheckInForm(checkInForm, {
      hasBill: Boolean(photos[0]?.file),
      hasSignature: Boolean(signature?.blob),
    })
    setCheckInErrors(errors)
    if (Object.keys(errors).length > 0) {
      setFormError('Please review the highlighted check-in details.')
      focusFirstCheckInError(errors)
      return
    }

    setSaving(true)
    setUploadProgress(5)
    try {
      const activeSchema = schemaName || (await resolveMySchema())
      const userId = profile?.id
      if (!userId) throw new Error('Your staff profile could not be verified. Please sign in again.')

      const uploadPhoto = async (slotIndex, photo) => {
        const key = slotIndex === 0 ? 'bill' : 'idPhoto'
        if (uploadedMediaIdsRef.current[key]) return uploadedMediaIdsRef.current[key]

        const result = await uploadRoomStatusMedia({
          file: photo.file,
          thumbFile: photo.thumbFile,
          schemaName: activeSchema,
          userId,
          roomId: actionRoom.room_id,
          status: 'check_in',
          index: slotIndex + 1,
          width: photo.width,
          height: photo.height,
          requireMediaId: true,
          onProgress: (progress) => setUploadProgress((current) =>
            Math.max(current, Math.min(75, 5 + progress * (slotIndex === 0 ? 0.25 : 0.2))),
          ),
        })
        if (!result?.mediaId) throw new Error('Photo metadata could not be saved. Please retry.')
        uploadedMediaIdsRef.current[key] = result.mediaId
        setPhotos((prev) => prev.map((item, index) =>
          index === slotIndex ? { ...item, mediaId: result.mediaId } : item,
        ))
        return result.mediaId
      }

      const billMediaId = await uploadPhoto(0, photos[0])
      setUploadProgress(35)
      const idMediaId = photos[1]?.file
        ? await uploadPhoto(1, photos[1])
        : null
      setUploadProgress(55)

      let signatureMediaId = uploadedMediaIdsRef.current.signature || signature?.mediaId
      if (!signatureMediaId) {
        const result = await uploadSignature(signature.blob, {
          roomId: actionRoom.room_id,
          schemaName: activeSchema,
          userId,
          onProgress: (progress) => setUploadProgress(Math.min(80, 55 + progress * 0.25)),
        })
        if (!result?.mediaId) throw new Error('Signature metadata could not be saved. Please retry.')
        signatureMediaId = result.mediaId
        uploadedMediaIdsRef.current.signature = signatureMediaId
        setSignature((prev) => ({ ...prev, mediaId: signatureMediaId }))
      }

      const submissionId = submissionIdRef.current || createCheckInSubmissionId()
      submissionIdRef.current = submissionId
      const payload = buildCheckInPayload(checkInForm, {
        submissionId,
        roomId: actionRoom.room_id,
        billMediaId,
        idMediaId,
        signatureMediaId,
      })
      await submitCheckInPayload(payload)
    } catch (err) {
      setFormError(friendlyError(err))
      setSaving(false)
    }
  }

  async function handleSaveAction(event) {
    event?.preventDefault()
    if (saving) return
    setFormError('')

    if (actionType === 'check_in') {
      await handleCheckInSubmit()
      return
    }

    if (!photos[0]?.file) {
      setFormError(actionType === 'check_in'
        ? 'Please capture the Bill photo before submitting.'
        : 'Please capture the required photo before submitting.')
      return
    }

    const photosToUpload = photos.flatMap((photo, slotIndex) =>
      photo?.file ? [{ photo, slotIndex }] : [],
    )
    setSaving(true)
    setUploadProgress(5)

    try {
      const activeSchema = schemaName || (await resolveMySchema())
      const userId = profile?.id
      let firstMediaId = null

      // Upload each photo to storage & media table
      for (let i = 0; i < photosToUpload.length; i += 1) {
        const { photo: photoItem, slotIndex } = photosToUpload[i]
        const result = await uploadRoomStatusMedia({
          file: photoItem.file,
          thumbFile: photoItem.thumbFile,
          schemaName: activeSchema,
          userId,
          roomId: actionRoom.room_id,
          status: actionType,
          index: slotIndex + 1,
          width: photoItem.width,
          height: photoItem.height,
          onProgress: (pct) => {
            const overall = Math.round(((i + pct / 100) / photosToUpload.length) * 90)
            setUploadProgress(Math.min(95, Math.max(5, overall)))
          },
        })
        if (slotIndex === 0 && result?.mediaId) firstMediaId = result.mediaId
      }

      setUploadProgress(95)

      // Update room status — link the first uploaded photo when available
      await setRoomStatus({
        roomId: actionRoom.room_id,
        status: actionType,
        statusTime: new Date().toISOString(),
        profileId: userId,
        mediaId: firstMediaId,
      })

      setUploadProgress(100)
      toast(`Room ${actionRoom.room_id} status updated to ${statusLabel(actionType)}!`, {
        tone: 'success',
      })
      closeActionModal()
      await loadRooms()
    } catch (err) {
      setFormError(friendlyError(err))
    } finally {
      setSaving(false)
    }
  }

  async function openHistory(room) {
    setHistoryRoom(room)
    setHistory([])
    setHistoryError('')
    setHistoryLoading(true)
    let orgDb
    try {
      orgDb = await db()
    } catch (tenantError) {
      setHistoryError(tenantError.message)
      setHistoryLoading(false)
      return
    }

    try {
      const [statusResult, memberResult, profileResult] = await Promise.all([
        orgDb
          .from('room_status_history')
          .select('id, status, status_time, created_at, created_by')
          .eq('room_id', room.room_id)
          .order('status_time', { ascending: false })
          .limit(100),
        orgDb.from('members').select('id, full_name'),
        supabase.from('profiles').select('id, full_name'),
      ])

      if (statusResult.error) throw statusResult.error

      const nameById = Object.fromEntries([
        ...(profileResult.data || []).map((p) => [p.id, p.full_name]),
        ...(memberResult.data || []).map((m) => [m.id, m.full_name]),
      ])

      setHistory(
        (statusResult.data || []).map((h) => ({
          id: `s-${h.id}`,
          label: statusLabel(h.status),
          status: h.status,
          actor: h.created_by ? (nameById[h.created_by] || 'Admin') : 'Admin',
          time: h.status_time,
        })),
      )
    } catch (err) {
      setHistoryError(err.message)
    }
    setHistoryLoading(false)
  }

  const readyCount = rooms.filter((r) => r.current_status === 'ready').length
  const cleaningCount = rooms.filter((r) => r.current_status === 'clean_start').length
  const checkoutCount = rooms.filter((r) => r.current_status === 'check_out').length

  const columns = [
    {
      key: 'room_id',
      label: 'Room / Unit',
      sortable: true,
      render: (room) => <strong>{room.room_id}</strong>,
    },
    {
      key: 'branch_id',
      label: 'Work Track',
      sortable: true,
      render: (room) => room.branch_id,
    },
    {
      key: 'current_status',
      label: 'Status',
      sortable: true,
      render: (room) => (
        <StatusBadge
          status={room.current_status || 'none'}
          label={statusLabel(room.current_status)}
        />
      ),
    },
    {
      key: 'status_time',
      label: 'Last Updated',
      sortable: true,
      render: (room) => formatDateTime(room.status_time),
    },
    {
      key: 'actions',
      label: 'Actions',
      align: 'right',
      render: (room) => {
        const curStatus = room.current_status
        let actionBtn = null

        if (curStatus === 'ready') {
          actionBtn = (
            <button
              type="button"
              className="primary-button"
              onClick={() => openActionModal(room, 'check_in')}
              title="Guest check-in (Bill photo required; ID photo optional)"
            >
              Check In
            </button>
          )
        } else if (curStatus === 'check_in') {
          actionBtn = (
            <button
              type="button"
              className="secondary-button"
              style={{
                borderColor: 'var(--color-warning, #f59e0b)',
                color: 'var(--color-warning, #f59e0b)',
              }}
              onClick={() => openActionModal(room, 'check_out')}
              title="Client checkout (1 photo required)"
            >
              Check Out
            </button>
          )
        } else if (curStatus === 'check_out') {
          actionBtn = (
            <button
              type="button"
              className="secondary-button"
              disabled
              style={{ opacity: 0.55, cursor: 'not-allowed' }}
              title="Admin access disabled. Waiting for cleaning staff to start cleaning."
            >
              Awaiting Cleaner
            </button>
          )
        } else if (curStatus === 'clean_start') {
          actionBtn = (
            <button
              type="button"
              className="secondary-button"
              disabled
              style={{ opacity: 0.55, cursor: 'not-allowed' }}
              title="Admin access disabled. Cleaning staff is currently cleaning this room."
            >
              Cleaning Active
            </button>
          )
        } else if (curStatus === 'clean_finished') {
          actionBtn = (
            <button
              type="button"
              className="primary-button"
              style={{
                background: 'var(--color-success, #10b981)',
                borderColor: 'var(--color-success, #10b981)',
              }}
              onClick={() => openActionModal(room, 'ready')}
              title="Cleaning finished! Upload 1 photo to certify room is Ready."
            >
              Mark Ready
            </button>
          )
        } else {
          // No status yet
          actionBtn = (
            <button
              type="button"
              className="secondary-button"
              onClick={() => openActionModal(room, 'ready')}
              title="Initialize room to Ready status"
            >
              Mark Ready
            </button>
          )
        }

        return (
          <div
            className="table-actions"
            style={{ display: 'inline-flex', justifyContent: 'flex-end', alignItems: 'center', gap: 14 }}
          >
            {actionBtn}
            <button
              type="button"
              className="secondary-button"
              onClick={() => openHistory(room)}
            >
              History
            </button>
          </div>
        )
      },
    },
  ]

  const requiredPhotoCount = 1
  const capturedCount = photos[0]?.file ? 1 : 0
  const allPhotosCaptured = capturedCount === requiredPhotoCount
  const checkInRequiredDetailsPresent = Boolean(
    checkInForm.guestName.trim() &&
    checkInForm.idNumber.trim() &&
    checkInForm.phone.trim() &&
    checkInForm.checkInAt &&
    checkInForm.checkOutAt &&
    checkInForm.amount.trim() &&
    checkInForm.termsAccepted &&
    signature?.blob &&
    photos[0]?.file &&
    checkInForm.extraGuests.every((guest) => guest.name.trim()),
  )

  return (
    <section className="content-page">
      <PageHeader
        eyebrow="Work Track Operations"
        title="Room Tasks & Room Status"
        subtitle="Monitor live room readiness, cleaning progress, and status audit history by track."
      />

      <div className="wt-kpi-grid">
        <StatCard label="Total Units" value={rooms.length} sublabel={`${branches.length} work tracks`} tone="primary" />
        <StatCard label="Ready" value={readyCount} sublabel="Cleared for occupancy" tone="success" />
        <StatCard label="Cleaning Active" value={cleaningCount} sublabel="In progress now" tone="warning" />
        <StatCard label="Needs Attention" value={checkoutCount} sublabel="Checked out" tone="info" />
      </div>

      <div className="toolbar" style={{ marginBottom: 16 }}>
        <label className="search-field">
          <span className="sr-only">Search rooms</span>
          <input
            type="search"
            placeholder="Search room or work track..."
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <div className="toolbar-actions">
          <select aria-label="Work track filter" value={branch} onChange={(event) => setBranch(event.target.value)}>
            <option value="all">All Branches</option>
            {branches.map((item) => (
              <option key={item.branch_id} value={item.branch_id}>{item.branch_id}</option>
            ))}
          </select>
          <select aria-label="Status filter" value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
            <option value="all">All Statuses</option>
            {ROOM_STATUSES.map(([val, lbl]) => (
              <option key={val} value={val}>{lbl}</option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="page-state-inline">Loading work tracks...</div>
      ) : error ? (
        <EmptyState
          tone="error"
          title="Could not load work tracks"
          description={error}
          action={<button type="button" className="secondary-button" onClick={loadRooms}>Retry</button>}
        />
      ) : (
        <>
          <DataTable
            columns={columns}
            rows={roomPagination.visible(visibleRooms)}
            rowKey={(room) => `${room.branch_id}:${room.room_id}`}
            sortBy={sortBy}
            sortDir={sortDir}
            onSort={handleSort}
            emptyTitle="No rooms match your filters"
            emptyDescription="Try clearing the search query or selecting All Branches."
          />
          <LoadMoreButton
            remaining={roomPagination.remaining}
            onClick={roomPagination.showMore}
          />
        </>
      )}

      {/* Action Modal for check-in bill and optional ID photos, checkout, or ready inspection */}
      {actionRoom && actionType && (
        <div
          className={`modal-backdrop ${actionType === 'check_in' ? 'check-in-backdrop' : ''}`}
          role="presentation"
          onMouseDown={() => {
            if (!saving) closeActionModal()
          }}
        >
          <section
            className={`modal-sheet ${actionType === 'check_in' ? 'check-in-modal-sheet' : ''}`}
            role="dialog"
            aria-modal="true"
            aria-labelledby="action-modal-title"
            style={{ maxWidth: actionType === 'check_in' ? 760 : 560 }}
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">{actionRoom.branch_id} · Room {actionRoom.room_id}</p>
                <h2 id="action-modal-title">
                  {actionType === 'check_in' && 'Check In Room'}
                  {actionType === 'check_out' && 'Check Out Room'}
                  {actionType === 'ready' && 'Mark Room Ready'}
                </h2>
                <p style={{ fontSize: '13px', color: 'var(--color-muted)', marginTop: 4 }}>
                  {actionType === 'check_in' && 'Capture the Bill photo to complete check-in. Guest ID is optional.'}
                  {actionType === 'check_out' && 'Take 1 checkout photo of room condition as client departs.'}
                  {actionType === 'ready' && 'Verify cleaning and upload 1 photo to certify room is ready.'}
                </p>
              </div>
              <button type="button" className="icon-button" aria-label="Close" disabled={saving} onClick={closeActionModal}>×</button>
            </div>

            <form
              className={`status-form ${actionType === 'check_in' ? 'check-in-status-form' : ''}`}
              onSubmit={handleSaveAction}
              noValidate
            >
              <fieldset
                className="status-form-fieldset"
                disabled={actionType === 'check_in' && (saving || Boolean(retryPayload))}
                aria-label={actionType === 'check_in' ? 'Guest check-in details' : 'Room status photo'}
              >
                {actionType === 'check_in' && (
                  <p className="check-in-submit-hint">
                    Required: Bill photo, guest details, amount, terms agreement, and customer signature. Scroll down to complete the remaining sections.
                  </p>
                )}

                {actionType !== 'check_in' && (
                  <div className="check-in-submit-hint">
                    Required photos ({capturedCount} of {requiredPhotoCount})
                  </div>
                )}

                {actionType === 'check_in' && (
                  <div className="check-in-photo-grid">
                  <div className="check-in-photo-card" id="check-in-bill-card" tabIndex={-1}
                    ref={(element) => { checkInFieldRefs.current.bill = element }}>
                    <div className="check-in-photo-heading">
                      <strong>Photo 1: Bill <span className="required-mark">*</span></strong>
                      <span className="check-in-required-label">Required</span>
                    </div>
                    {photos[0]?.file ? (
                      <div className="upload-preview-box">
                        <div className="upload-preview-header">
                          <span className="upload-ready">Bill photo ready</span>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={saving}
                            onClick={() => handleRetake(0)}
                          >
                            Retake
                          </button>
                        </div>
                        {photos[0].previewUrl && (
                          <img src={photos[0].previewUrl} alt="Bill photo preview" className="check-in-photo-preview" />
                        )}
                      </div>
                    ) : (
                      <>
                        <CameraCapture
                          mode="photo"
                          stampLabel={`Room ${actionRoom.room_id} · Check-in Bill`}
                          disabled={saving}
                          onCapture={(capturedFile) => handlePhotoCapture(0, capturedFile)}
                        />
                        <p className="upload-help">Take a live photo of the bill. Gallery uploads are disabled.</p>
                      </>
                    )}
                    {checkInErrors.bill && <p className="field-error" role="alert">{checkInErrors.bill}</p>}
                  </div>

                  <div className="check-in-photo-card">
                    <div className="check-in-photo-heading">
                      <strong>Photo 2: ID</strong>
                      <span className="check-in-optional-label">Optional</span>
                    </div>
                    {photos[1]?.file ? (
                      <div className="upload-preview-box">
                        <div className="upload-preview-header">
                          <span className="upload-ready">ID photo ready</span>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={saving}
                            onClick={() => handleRetake(1)}
                          >
                            Retake
                          </button>
                        </div>
                        {photos[1].previewUrl && (
                          <img src={photos[1].previewUrl} alt="ID photo preview" className="check-in-photo-preview" />
                        )}
                      </div>
                    ) : activeSlot === 1 ? (
                      <>
                        <CameraCapture
                          mode="photo"
                          stampLabel={`Room ${actionRoom.room_id} · Check-in ID`}
                          disabled={saving}
                          onCapture={(capturedFile) => handlePhotoCapture(1, capturedFile)}
                        />
                        <p className="upload-help">Take a live ID photo. You can also leave this blank.</p>
                      </>
                    ) : (
                      <button type="button" className="secondary-button" onClick={() => setActiveSlot(1)}>
                        Take optional ID photo
                      </button>
                    )}
                  </div>
                  </div>
                )}

                {actionType !== 'check_in' && (
                  <div className="check-in-photo-grid">
                    <div className="check-in-photo-card">
                      <div className="check-in-photo-heading">
                        <strong>{actionType === 'check_out' ? 'Checkout Condition Photo' : 'Ready Inspection Photo'}</strong>
                        <span className="check-in-required-label">Required</span>
                      </div>
                      {photos[0]?.file ? (
                        <div className="upload-preview-box">
                          <div className="upload-preview-header">
                            <span className="upload-ready">Photo ready to upload</span>
                            <button type="button" className="secondary-button" disabled={saving} onClick={() => handleRetake(0)}>
                              Retake
                            </button>
                          </div>
                          {photos[0].previewUrl && (
                            <img src={photos[0].previewUrl} alt="Room inspection preview" className="check-in-photo-preview" />
                          )}
                        </div>
                      ) : (
                        <>
                          <CameraCapture
                            mode="photo"
                            stampLabel={`Room ${actionRoom.room_id} · ${actionType === 'check_out' ? 'Check-out' : 'Ready'}`}
                            disabled={saving}
                            onCapture={(capturedFile) => handlePhotoCapture(0, capturedFile)}
                          />
                          <p className="upload-help">Take a live photo using your camera. Gallery uploads are disabled.</p>
                        </>
                      )}
                    </div>
                  </div>
                )}

                {actionType === 'check_in' && (
                  <>
                    <section className="check-in-section" aria-labelledby="guest-details-heading">
                      <h3 id="guest-details-heading">Guest Details</h3>
                      <div className="check-in-grid">
                        <label className="check-in-field" htmlFor="check-in-guest-name">
                          <span>Guest Name <span className="required-mark">*</span></span>
                          <input
                            ref={(element) => { checkInFieldRefs.current.guestName = element }}
                            id="check-in-guest-name"
                            name="guestName"
                            value={checkInForm.guestName}
                            onChange={(event) => updateCheckInField('guestName', event.target.value)}
                            onBlur={() => validateCheckInField('guestName')}
                            maxLength={150}
                            autoComplete="name"
                            required
                            aria-invalid={Boolean(checkInErrors.guestName)}
                            aria-describedby={checkInErrors.guestName ? 'check-in-error-guest-name' : undefined}
                          />
                          {checkInErrors.guestName && <small className="field-error" id="check-in-error-guest-name">{checkInErrors.guestName}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-id-number">
                          <span>NIC / Passport No <span className="required-mark">*</span></span>
                          <input
                            ref={(element) => { checkInFieldRefs.current.idNumber = element }}
                            id="check-in-id-number"
                            name="idNumber"
                            value={checkInForm.idNumber}
                            onChange={(event) => updateCheckInField('idNumber', event.target.value)}
                            onBlur={() => validateCheckInField('idNumber')}
                            maxLength={40}
                            autoComplete="off"
                            required
                            aria-invalid={Boolean(checkInErrors.idNumber)}
                            aria-describedby={checkInErrors.idNumber ? 'check-in-error-id-number' : undefined}
                          />
                          {checkInErrors.idNumber && <small className="field-error" id="check-in-error-id-number">{checkInErrors.idNumber}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-phone">
                          <span>Tel No <span className="required-mark">*</span></span>
                          <input
                            ref={(element) => { checkInFieldRefs.current.phone = element }}
                            id="check-in-phone"
                            name="phone"
                            type="tel"
                            value={checkInForm.phone}
                            onChange={(event) => updateCheckInField('phone', event.target.value)}
                            onBlur={() => validateCheckInField('phone')}
                            maxLength={20}
                            autoComplete="tel"
                            inputMode="tel"
                            required
                            aria-invalid={Boolean(checkInErrors.phone)}
                            aria-describedby={checkInErrors.phone ? 'check-in-error-phone' : undefined}
                          />
                          {checkInErrors.phone && <small className="field-error" id="check-in-error-phone">{checkInErrors.phone}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-address">
                          <span>Address</span>
                          <textarea
                            id="check-in-address"
                            name="address"
                            value={checkInForm.address}
                            onChange={(event) => updateCheckInField('address', event.target.value)}
                            onBlur={() => validateCheckInField('address')}
                            maxLength={500}
                            rows={3}
                            autoComplete="street-address"
                            aria-invalid={Boolean(checkInErrors.address)}
                            aria-describedby={checkInErrors.address ? 'check-in-error-address' : undefined}
                          />
                          {checkInErrors.address && <small className="field-error" id="check-in-error-address">{checkInErrors.address}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-emergency-contact">
                          <span>Emergency Contact</span>
                          <input
                            id="check-in-emergency-contact"
                            name="emergencyContact"
                            value={checkInForm.emergencyContact}
                            onChange={(event) => updateCheckInField('emergencyContact', event.target.value)}
                            onBlur={() => validateCheckInField('emergencyContact')}
                            maxLength={150}
                          />
                          {checkInErrors.emergencyContact && <small className="field-error">{checkInErrors.emergencyContact}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-car-reg">
                          <span>Car Registration</span>
                          <input
                            id="check-in-car-reg"
                            name="carReg"
                            value={checkInForm.carReg}
                            onChange={(event) => updateCheckInField('carReg', event.target.value)}
                            onBlur={() => validateCheckInField('carReg')}
                            maxLength={32}
                          />
                          {checkInErrors.carReg && <small className="field-error">{checkInErrors.carReg}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-reason">
                          <span>Reason for Visit</span>
                          <select
                            id="check-in-reason"
                            name="visitReason"
                            value={checkInForm.visitReason}
                            onChange={(event) => updateCheckInField('visitReason', event.target.value)}
                            onBlur={() => validateCheckInField('visitReason')}
                          >
                            <option value="">Select a reason</option>
                            <option value="business">Business</option>
                            <option value="holiday">Holiday</option>
                            <option value="other">Others</option>
                          </select>
                          {checkInErrors.visitReason && <small className="field-error">{checkInErrors.visitReason}</small>}
                        </label>
                      </div>
                    </section>

                    <section className="check-in-section" aria-labelledby="additional-guests-heading">
                      <div className="check-in-section-heading">
                        <div>
                          <h3 id="additional-guests-heading">Additional Guests</h3>
                          <p className="field-hint">Up to 6 additional guests.</p>
                        </div>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={checkInForm.extraGuests.length >= 6}
                          onClick={() => setCheckInForm((prev) => ({
                            ...prev,
                            extraGuests: [...prev.extraGuests, { name: '', idNumber: '' }],
                          }))}
                        >
                          + Add another guest
                        </button>
                      </div>
                      {checkInForm.extraGuests.map((guest, index) => (
                        <div className="check-in-extra-guest" key={`guest-${index}`}>
                          <label className="check-in-field" htmlFor={`extra-guest-name-${index}`}>
                            <span>Name <span className="required-mark">*</span></span>
                            <input
                              ref={(element) => { checkInFieldRefs.current[`extraGuests.${index}.name`] = element }}
                              id={`extra-guest-name-${index}`}
                              name={`extraGuests.${index}.name`}
                              value={guest.name}
                              onChange={(event) => updateAdditionalGuest(index, 'name', event.target.value)}
                              onBlur={() => {
                                const key = `extraGuests.${index}.name`
                                const errors = validateCheckInForm(checkInForm, {
                                  hasBill: Boolean(photos[0]?.file),
                                  hasSignature: Boolean(signature?.blob),
                                })
                                setCheckInErrors((prev) => ({ ...prev, [key]: errors[key] || '' }))
                              }}
                              maxLength={150}
                              required
                              aria-invalid={Boolean(checkInErrors[`extraGuests.${index}.name`])}
                            />
                            {checkInErrors[`extraGuests.${index}.name`] && <small className="field-error">{checkInErrors[`extraGuests.${index}.name`]}</small>}
                          </label>
                          <label className="check-in-field" htmlFor={`extra-guest-id-${index}`}>
                            <span>NIC / Passport No <span className="optional-text">(optional)</span></span>
                            <input
                              ref={(element) => { checkInFieldRefs.current[`extraGuests.${index}.idNumber`] = element }}
                              id={`extra-guest-id-${index}`}
                              name={`extraGuests.${index}.idNumber`}
                              value={guest.idNumber}
                              onChange={(event) => updateAdditionalGuest(index, 'idNumber', event.target.value)}
                              onBlur={() => {
                                const key = `extraGuests.${index}.idNumber`
                                const errors = validateCheckInForm(checkInForm, {
                                  hasBill: Boolean(photos[0]?.file),
                                  hasSignature: Boolean(signature?.blob),
                                })
                                setCheckInErrors((prev) => ({ ...prev, [key]: errors[key] || '' }))
                              }}
                              maxLength={40}
                            />
                            {checkInErrors[`extraGuests.${index}.idNumber`] && <small className="field-error">{checkInErrors[`extraGuests.${index}.idNumber`]}</small>}
                          </label>
                          <button
                            type="button"
                            className="secondary-button check-in-remove-guest"
                            aria-label={`Remove additional guest ${index + 1}`}
                            onClick={() => removeAdditionalGuest(index)}
                          >
                            Remove
                          </button>
                        </div>
                      ))}
                      {checkInErrors.extraGuests && <p className="field-error" role="alert">{checkInErrors.extraGuests}</p>}
                    </section>

                    <section className="check-in-section" aria-labelledby="stay-payment-heading">
                      <h3 id="stay-payment-heading">Stay &amp; Payment</h3>
                      <div className="check-in-grid">
                        <label className="check-in-field" htmlFor="check-in-at">
                          <span>Check-in Date &amp; Time <span className="required-mark">*</span></span>
                          <input
                            ref={(element) => { checkInFieldRefs.current.checkInAt = element }}
                            id="check-in-at"
                            name="checkInAt"
                            type="datetime-local"
                            value={checkInForm.checkInAt}
                            onChange={(event) => updateCheckInField('checkInAt', event.target.value)}
                            onBlur={() => validateCheckInField('checkInAt')}
                            required
                            aria-invalid={Boolean(checkInErrors.checkInAt)}
                            aria-describedby={checkInErrors.checkInAt ? 'check-in-error-check-in-at' : undefined}
                          />
                          {checkInErrors.checkInAt && <small className="field-error" id="check-in-error-check-in-at">{checkInErrors.checkInAt}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-out-at">
                          <span>Check-out Date &amp; Time <span className="required-mark">*</span></span>
                          <input
                            ref={(element) => { checkInFieldRefs.current.checkOutAt = element }}
                            id="check-out-at"
                            name="checkOutAt"
                            type="datetime-local"
                            value={checkInForm.checkOutAt}
                            onChange={(event) => updateCheckInField('checkOutAt', event.target.value)}
                            onBlur={() => validateCheckInField('checkOutAt')}
                            required
                            aria-invalid={Boolean(checkInErrors.checkOutAt)}
                            aria-describedby={checkInErrors.checkOutAt ? 'check-in-error-check-out-at' : undefined}
                          />
                          {checkInErrors.checkOutAt && <small className="field-error" id="check-in-error-check-out-at">{checkInErrors.checkOutAt}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-amount">
                          <span>Amount (LKR) <span className="required-mark">*</span></span>
                          <input
                            ref={(element) => { checkInFieldRefs.current.amount = element }}
                            id="check-in-amount"
                            name="amount"
                            type="number"
                            min="0"
                            max="9999999999"
                            step="0.01"
                            value={checkInForm.amount}
                            onChange={(event) => updateCheckInField('amount', event.target.value)}
                            onBlur={() => validateCheckInField('amount')}
                            required
                            aria-invalid={Boolean(checkInErrors.amount)}
                            aria-describedby={checkInErrors.amount ? 'check-in-error-amount' : undefined}
                          />
                          {checkInErrors.amount && <small className="field-error" id="check-in-error-amount">{checkInErrors.amount}</small>}
                        </label>

                        <label className="check-in-field" htmlFor="check-in-payment-status">
                          <span>Payment Status <span className="required-mark">*</span></span>
                          <select
                            id="check-in-payment-status"
                            name="paymentStatus"
                            value={checkInForm.paymentStatus}
                            onChange={(event) => updateCheckInField('paymentStatus', event.target.value)}
                            onBlur={() => validateCheckInField('paymentStatus')}
                            required
                            aria-invalid={Boolean(checkInErrors.paymentStatus)}
                            aria-describedby={checkInErrors.paymentStatus ? 'check-in-error-payment-status' : undefined}
                          >
                            <option value="paid">Paid</option>
                            <option value="partial">Partial</option>
                            <option value="pending">Pending</option>
                          </select>
                          {checkInErrors.paymentStatus && <small className="field-error" id="check-in-error-payment-status">{checkInErrors.paymentStatus}</small>}
                        </label>

                        <label className="check-in-field">
                          <span>Checked in by</span>
                          <input value={profile?.full_name || ''} readOnly aria-readonly="true" />
                        </label>
                      </div>
                    </section>

                    <section className="check-in-section" aria-labelledby="terms-signature-heading">
                      <h3 id="terms-signature-heading">Terms &amp; Signature</h3>
                      <div className="check-in-rules">
                        <p>Please review these conditions with the guest:</p>
                        <ul>
                          <li>Check-in time is 2:00 PM; check-out time is 11:00 AM.</li>
                          <li>No smoking in the room or bathroom.</li>
                          <li>No visitors after 10:00 PM.</li>
                          <li>No pets are allowed.</li>
                          <li>Full payment is due on arrival.</li>
                        </ul>
                      </div>
                      <label className="check-in-terms" htmlFor="check-in-terms">
                        <input
                          ref={(element) => { checkInFieldRefs.current.termsAccepted = element }}
                          id="check-in-terms"
                          name="termsAccepted"
                          type="checkbox"
                          checked={checkInForm.termsAccepted}
                          onChange={(event) => {
                            updateCheckInField('termsAccepted', event.target.checked)
                            if (!event.target.checked) {
                              setCheckInErrors((prev) => ({
                                ...prev,
                                termsAccepted: 'Guest agreement is required.',
                              }))
                            }
                          }}
                          required
                          aria-invalid={Boolean(checkInErrors.termsAccepted)}
                          aria-describedby={checkInErrors.termsAccepted ? 'check-in-error-terms' : undefined}
                        />
                        <span>Guest agrees to the terms and conditions <span className="required-mark">*</span></span>
                      </label>
                      {checkInErrors.termsAccepted && <small className="field-error" id="check-in-error-terms">{checkInErrors.termsAccepted}</small>}

                      {signature ? (
                        <div className="check-in-signature-preview">
                          <img src={signature.previewUrl} alt="Saved customer signature preview" />
                          <div>
                            <button type="button" className="secondary-button" onClick={() => setSignatureOpen(true)}>
                              Re-sign
                            </button>
                            <button type="button" className="secondary-button" onClick={removeSignature}>
                              Remove
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          ref={(element) => { checkInFieldRefs.current.signature = element }}
                          type="button"
                          className="secondary-button check-in-signature-button"
                          onClick={() => setSignatureOpen(true)}
                        >
                          Take Signature <span className="required-mark">*</span>
                        </button>
                      )}
                      {checkInErrors.signature && <small className="field-error" role="alert">{checkInErrors.signature}</small>}
                    </section>
                  </>
                )}
              </fieldset>

              {formError && <p className="form-error" role="alert">{formError}</p>}
              {retryPayload && (
                <p className="check-in-retry-note">
                  Your details and uploaded photos are saved for retry. Retry will not upload them again.
                </p>
              )}

              {saving && uploadProgress > 0 && (
                <div className="check-in-progress" aria-live="polite">
                  <div><span>Processing &amp; uploading...</span><span>{uploadProgress}%</span></div>
                  <progress value={uploadProgress} max="100" aria-label="Check-in upload progress" />
                </div>
              )}

              <div className={`modal-actions ${actionType === 'check_in' ? 'check-in-modal-actions' : ''}`}>
                <button type="button" className="secondary-button" disabled={saving} onClick={closeActionModal}>
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={
                    saving ||
                    (actionType === 'check_in'
                      ? !checkInRequiredDetailsPresent && !retryPayload
                      : !allPhotosCaptured)
                  }
                >
                  {saving
                    ? 'Saving...'
                    : actionType === 'check_in'
                      ? retryPayload ? 'Retry Check-In' : 'Complete Check-In'
                      : actionType === 'check_out'
                        ? 'Complete Check-Out'
                        : 'Confirm Room Ready'}
                </button>
              </div>
            </form>

            {actionType === 'check_in' && (
              <SignaturePad
                open={signatureOpen}
                onSave={handleSignatureSave}
                onClose={() => setSignatureOpen(false)}
              />
            )}
          </section>
        </div>
      )}

      {/* History Modal */}
      {historyRoom && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setHistoryRoom(null)}>
          <section
            className="modal-sheet history-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="history-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">{historyRoom.branch_id} · Room {historyRoom.room_id}</p>
                <h2 id="history-title">Status history</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setHistoryRoom(null)}>×</button>
            </div>
            {historyLoading ? (
              <div className="page-state-inline">Loading history...</div>
            ) : historyError ? (
              <EmptyState
                tone="error"
                title="Could not load history"
                description={historyError}
                action={<button type="button" className="secondary-button" onClick={() => openHistory(historyRoom)}>Retry</button>}
              />
            ) : history.length === 0 ? (
              <EmptyState compact title="No status history yet." />
            ) : (
              <ol className="history-list">
                {history.map((entry) => (
                  <li key={entry.id}>
                    <span className={`status-dot status-${entry.status}`} />
                    <div>
                      <strong>{entry.label}</strong>
                      <p style={{ margin: '2px 0 0', color: 'var(--color-text-secondary)', fontSize: 13 }}>
                        {entry.actor}
                      </p>
                      <p style={{ margin: '1px 0 0', color: 'var(--color-text-muted)', fontSize: 12 }}>
                        {formatDateTime(entry.time)}
                      </p>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </section>
        </div>
      )}
    </section>
  )
}
