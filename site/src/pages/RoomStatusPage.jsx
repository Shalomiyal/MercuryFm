import { confirmRoomAssignment, matchesCheckout, loadAssignmentPages, localWorkDate } from '../lib/checkout.js'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { usePagination } from '../hooks/usePagination'
import { db, resolveMySchema } from '../lib/db'
import { supabase } from '../lib/supabase'
import { formatDateTime, friendlyError } from '../lib/format'
import { fetchCleanerEligibleMembers } from '../lib/rolePages'
import { checkInRoom, ROOM_STATUSES, setRoomStatus, statusLabel } from '../lib/rooms'
import {
  compressPhoto,
  generatePhotoThumbnail,
  getImageDimensions,
  uploadRoomStatusMedia,
  uploadSignature,
} from '../lib/media'
import CameraCapture from '../components/ui/CameraCapture'
import CountryCodeSelect from '../components/CountryCodeSelect'
import DataTable from '../components/ui/DataTable'
import EmptyState from '../components/ui/EmptyState'
import LoadMoreButton from '../components/ui/LoadMoreButton'
import PageHeader from '../components/ui/PageHeader'
import ExchangedRoomCleanModal from '../components/ExchangedRoomCleanModal'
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

function roomKey(branchId, roomId) {
  return JSON.stringify([branchId, roomId])
}

const PREVIOUS_ROOM_STATUS = {
  ready: 'clean_finished',
  clean_finished: 'clean_start',
  clean_start: 'check_out',
  check_out: 'check_in',
  check_in: 'ready',
}

function getStatusBadgeStyle(status) {
  const styles = {
    pending: {
      background: 'var(--color-warning-bg, #fffbeb)',
      color: 'var(--color-warning, #b45309)',
      borderColor: 'var(--color-warning-border, #fde68a)'
    },
    approved: {
      background: 'var(--color-success-bg, #ecfdf5)',
      color: 'var(--color-success, #059669)',
      borderColor: 'var(--color-success-border, #bbf7d0)'
    },
    rejected: {
      background: 'var(--color-error-bg, #fef2f2)',
      color: 'var(--color-error, #dc2626)',
      borderColor: 'var(--color-error-border, #fecaca)'
    }
  }
  return styles[status] || styles.pending
}

export default function RoomStatusPage() {
  const { profile, schemaName, pageKeys } = useAuth()
  const { revision } = useDataRefresh()
  const { toast } = useToast()
  const [rooms, setRooms] = useState([])
  const [branches, setBranches] = useState([])
  const [cleaners, setCleaners] = useState([])
  const [roomCleaningWorkers, setRoomCleaningWorkers] = useState({})
  const [pendingExchangesByRoom, setPendingExchangesByRoom] = useState({})
  const [exchangeCleanModal, setExchangeCleanModal] = useState(null)
  const [roomTaskError, setRoomTaskError] = useState('')
  const [branch, setBranch] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [sortBy, setSortBy] = useState('room_id')
  const [sortDir, setSortDir] = useState('asc')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [roomToAssign, setRoomToAssign] = useState(null)
  const [assignCleanerId, setAssignCleanerId] = useState('')
  const [assignSaving, setAssignSaving] = useState(false)
  const [assignError, setAssignError] = useState('')
  const [resetRoom, setResetRoom] = useState(null)
  const [resetReason, setResetReason] = useState('')
  const [resetCleanerId, setResetCleanerId] = useState('')
  const [resetPreviousStatus, setResetPreviousStatus] = useState(null)
  const [resetLoading, setResetLoading] = useState(false)
  const [resetError, setResetError] = useState('')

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
  const [checkInConfirmUsers, setCheckInConfirmUsers] = useState([])
  const [checkInConfirmUsersLoading, setCheckInConfirmUsersLoading] = useState(false)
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

  // Room Change Requests state
  const [rcrTab, setRcrTab] = useState('rooms') // 'rooms' | 'requests'
  const [changeRequests, setChangeRequests] = useState([])
  const [changeRequestsLoading, setChangeRequestsLoading] = useState(false)
  const [changeRequestsError, setChangeRequestsError] = useState('')

  const canManageStatus =
    Boolean(pageKeys?.has('room-tasks')) || profile?.role === 'org_admin'

  function resetCheckInState() {
    if (signature?.previewUrl) URL.revokeObjectURL(signature.previewUrl)
    setCheckInForm(createCheckInForm({ checkInConfirmedBy: profile?.id || '' }))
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
    setRoomTaskError('')
    const [branchResult, roomResult, memberResult, assignmentResult, taskRunResult, exchangeResult] = await Promise.all([
      orgDb.from('branches').select('branch_id').order('branch_id'),
      orgDb
        .from('rooms')
        .select('room_id, branch_id, current_status, status_time, updated_at')
        .order('room_id'),
      orgDb.from('members').select('id, full_name, role, is_active'),
      loadAssignmentPages((from, to) => orgDb
        .from('daily_assignments')
        .select('id, cleaner_id')
        // Cleaning can remain active across midnight, so keep the worker visible
        // until the room itself returns to Ready.
        .order('id', { ascending: false })
        .range(from, to)),
      loadAssignmentPages((from, to) => orgDb
        .from('task_runs')
        .select('daily_task_id, cleaner_id, branch_id, room_id, started_at, state')
        .order('started_at', { ascending: false })
        .range(from, to)),
      orgDb
        .from('room_exchanges')
        .select('id, from_room_id, to_room_id, branch_id, clean_status, exchanged_at')
        .eq('clean_status', 'pending')
        .order('exchanged_at', { ascending: false }),
    ])
    if (branchResult.error || roomResult.error) {
      setError(friendlyError(branchResult.error || roomResult.error || new Error('Could not load rooms.')))
      setRooms([])
      setBranches([])
    } else {
      setBranches(branchResult.data || [])
      setRooms(roomResult.data || [])
    }

    if (exchangeResult.error) {
      setPendingExchangesByRoom({})
    } else {
      const pendingByRoom = {}
      for (const exchange of exchangeResult.data || []) {
        const key = roomKey(exchange.branch_id, exchange.from_room_id)
        if (!pendingByRoom[key]) pendingByRoom[key] = exchange
      }
      setPendingExchangesByRoom(pendingByRoom)
    }

    const workersByRoom = {}
    if (memberResult.error || assignmentResult.error || taskRunResult.error) {
      setCleaners([])
      setRoomCleaningWorkers({})
      setRoomTaskError(friendlyError(memberResult.error || assignmentResult.error || taskRunResult.error))
    } else {
      const members = memberResult.data || []
      const eligibleCleanersRes = await fetchCleanerEligibleMembers(orgDb, { activeOnly: true })
      setCleaners(
        !eligibleCleanersRes.error && Array.isArray(eligibleCleanersRes.data)
          ? eligibleCleanersRes.data
          : members.filter((member) => member.role === 'cleaner' && member.is_active),
      )

      const assignments = assignmentResult.data || []
      const assignmentById = new Map(assignments.map((item) => [item.id, item]))
      const taskResult = await loadAssignmentPages((from, to) => orgDb
        .from('daily_tasks')
        .select('id, assignment_id, task_name, branch_id, room_id, daily_task_field_values(field_name, field_value)')
        .order('id', { ascending: false })
        .range(from, to))
      if (taskResult.error) {
        setRoomCleaningWorkers({})
        setRoomTaskError(friendlyError(taskResult.error))
      } else {
        const memberNameById = new Map(members.map((member) => [member.id, member.full_name]))
        const roomByKey = new Map((roomResult.data || []).map((room) => [
          roomKey(room.branch_id, room.room_id),
          room,
        ]))
        const runByTaskId = new Map(
          (taskRunResult.data || []).map((run) => [run.daily_task_id, run]),
        )

        // Once cleaning starts, task_runs is the authoritative record of who
        // started it. Resolve these first so an old/moved assignment cannot
        // make an active room appear to have no worker.
        if (!taskRunResult.error) {
          for (const run of taskRunResult.data || []) {
            if (!run.branch_id || !run.room_id) continue
            const key = roomKey(run.branch_id, run.room_id)
            const room = roomByKey.get(key)
            if (!['clean_start', 'clean_finished'].includes(room?.current_status)) continue
            if (room.current_status === 'clean_start' && run.state !== 'in_progress') continue
            if (workersByRoom[key]) continue
            workersByRoom[key] = {
              cleanerId: run.cleaner_id,
              cleanerName: memberNameById.get(run.cleaner_id) || 'Assigned cleaner',
            }
          }
        }

        for (const task of taskResult.data || []) {
          const normalizedTaskName = String(task.task_name || '').trim().toLowerCase()
          const taskFields = task.daily_task_field_values || []
          const branchId = task.branch_id ||
            taskFields.find((field) => field.field_name === '__branch__')?.field_value
          const roomId = task.room_id ||
            taskFields.find((field) => field.field_name === '__room__')?.field_value
          if (
            !(normalizedTaskName.includes('room') && normalizedTaskName.includes('clean')) ||
            !branchId ||
            !roomId ||
            workersByRoom[roomKey(branchId, roomId)]
          ) {
            continue
          }
          const run = runByTaskId.get(task.id)
          const room = roomByKey.get(roomKey(branchId, roomId))
          if (room?.current_status === 'clean_start' && run?.state !== 'in_progress') continue
          if (room?.current_status === 'check_out' && (run || !matchesCheckout(task, room))) continue
          const assignment = assignmentById.get(task.assignment_id)
          const cleanerId = run?.cleaner_id || assignment?.cleaner_id
          if (!cleanerId) continue
          workersByRoom[roomKey(branchId, roomId)] = {
            cleanerId,
            cleanerName: memberNameById.get(cleanerId) || 'Assigned cleaner',
          }
        }
        setRoomCleaningWorkers(workersByRoom)
      }
    }
    setLoading(false)
  }, [])

  const loadChangeRequests = useCallback(async () => {
    if (!canManageStatus) return
    setChangeRequestsLoading(true)
    setChangeRequestsError('')
    let orgDb
    try {
      orgDb = await db()
    } catch (tenantError) {
      setChangeRequestsError(tenantError.message)
      setChangeRequestsLoading(false)
      return
    }
    try {
      const { data, error } = await orgDb
        .from('room_change_requests')
        .select('id, original_room_id, requested_room_id, guest_name, reason, status, requested_at, processed_at, processed_by')
        .order('requested_at', { ascending: false })
        .limit(100)
      if (error) throw error
      setChangeRequests(data || [])
    } catch (err) {
      setChangeRequestsError(friendlyError(err))
    }
    setChangeRequestsLoading(false)
  }, [canManageStatus])

  useEffect(() => {
    loadRooms()
  }, [loadRooms, revision])

  useEffect(() => {
    if (rcrTab === 'requests') {
      loadChangeRequests()
    }
  }, [loadChangeRequests, rcrTab, revision])

  useEffect(() => {
    if (actionType !== 'check_in') return undefined

    let cancelled = false
    async function loadCheckInConfirmUsers() {
      setCheckInConfirmUsersLoading(true)
      setCheckInConfirmUsers(
        profile?.id && profile.full_name
          ? [{ id: profile.id, full_name: profile.full_name }]
          : [],
      )
      try {
        const orgDb = await db()
        const [memberResult, orgAdminResult] = await Promise.all([
          orgDb
            .from('members')
            .select('id, full_name')
            .eq('is_active', true)
            .order('full_name'),
          supabase
            .from('profiles')
            .select('id, full_name')
            .eq('org_id', profile?.org_id)
            .eq('role', 'org_admin'),
        ])
    if (memberResult.error) throw memberResult.error
        if (orgAdminResult.error) throw orgAdminResult.error

        const usersById = new Map()
        for (const user of [...(memberResult.data || []), ...(orgAdminResult.data || [])]) {
          if (user.id && user.full_name) usersById.set(user.id, user)
        }
        if (profile?.id && profile.full_name && !usersById.has(profile.id)) {
          usersById.set(profile.id, { id: profile.id, full_name: profile.full_name })
        }

        if (!cancelled) {
          setCheckInConfirmUsers(
            [...usersById.values()].sort((a, b) => a.full_name.localeCompare(b.full_name)),
          )
        }
      } catch (loadError) {
        if (!cancelled) setFormError(friendlyError(loadError))
      } finally {
        if (!cancelled) setCheckInConfirmUsersLoading(false)
      }
    }

    loadCheckInConfirmUsers()
    return () => {
      cancelled = true
    }
  }, [actionType, profile?.full_name, profile?.id, profile?.org_id])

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
      setError('You do not have permission to update room status.')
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
    setCheckInForm(createCheckInForm({ checkInConfirmedBy: profile?.id || '' }))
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
      const statusTime = new Date().toISOString()
      await setRoomStatus({
        roomId: actionRoom.room_id,
        status: actionType,
        statusTime,
        profileId: userId,
        mediaId: firstMediaId,
      })

      setUploadProgress(100)
      toast(`Room ${actionRoom.room_id} status updated to ${statusLabel(actionType)}!`, {
        tone: 'success',
      })
      closeActionModal()
      if (actionType === 'check_out') openAssignStaff({ ...actionRoom, current_status: 'check_out', status_time: statusTime })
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

  function openAssignStaff(room) {
    setRoomToAssign(room)
    setAssignCleanerId('')
    setAssignError('')
  }

  async function openResetRoom(room) {
    setResetRoom(room)
    setResetReason('')
    setResetCleanerId('')
    setResetError('')
    setResetPreviousStatus(PREVIOUS_ROOM_STATUS[room.current_status] || null)
  }

  async function confirmRoomReset(event) {
    event.preventDefault()
    if (!resetRoom || resetLoading) return
    if (resetReason.trim().length < 5) {
      setResetError('Enter a clear reason of at least 5 characters.')
      return
    }
    setResetLoading(true)
    setResetError('')
    try {
      const { data, error: rpcError } = await supabase.rpc('reset_room_to_previous_status', {
        p_room_id: resetRoom.room_id,
        p_reason: resetReason.trim(),
        p_cleaner_id: resetPreviousStatus === 'check_out' ? (resetCleanerId || null) : null,
      })
      if (rpcError) throw rpcError
      if (!data?.success) throw new Error(data?.error || 'Could not reset room status.')
      toast(`Room ${resetRoom.room_id} reset to ${statusLabel(data.status)}.`, { tone: 'success' })
      setResetRoom(null)
      await loadRooms()
    } catch (resetSubmitError) {
      setResetError(friendlyError(resetSubmitError))
    } finally {
      setResetLoading(false)
    }
  }

  async function assignRoomCleaning(event) {
    event?.preventDefault()
    if (assignSaving || !roomToAssign) return
    setAssignError('')
    if (!assignCleanerId) {
      setAssignError('Select a cleaning staff member.')
      return
    }
    if (roomToAssign.current_status !== 'check_out' || !roomToAssign.status_time) {
      setAssignError('Refresh the room list and select a checked-out room.')
      return
    }

    const startedAt = new Date()
    const finishesAt = new Date(startedAt.getTime() + 3 * 60 * 60 * 1000)
    const toTime = (date) =>
      `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`

    setAssignSaving(true)
    try {
      const { data: taskId, error: rpcError } = await supabase.rpc('assign_room_clean_task', {
        p_work_date: localWorkDate(startedAt),
        p_cleaner_id: assignCleanerId,
        p_branch_id: roomToAssign.branch_id,
        p_room_id: roomToAssign.room_id,
        p_start_by: toTime(startedAt),
        p_finish_by: toTime(finishesAt),
      })
      if (rpcError) throw rpcError

      await confirmRoomAssignment(await db(), taskId, roomToAssign, assignCleanerId)
      await loadRooms()
      const cleanerName = cleaners.find((cleaner) => cleaner.id === assignCleanerId)?.full_name
      setRoomToAssign(null)
      setAssignCleanerId('')
      toast(`Room ${roomToAssign.room_id} cleaning task assigned${cleanerName ? ` to ${cleanerName}` : ''}.`, {
        tone: 'success',
      })
    } catch (assignError) {
      setAssignError(friendlyError(assignError))
    } finally {
      setAssignSaving(false)
    }
  }

  const readyCount = rooms.filter((r) => r.current_status === 'ready').length
  const cleaningCount = rooms.filter((r) => r.current_status === 'clean_start').length
  const checkoutCount = rooms.filter((r) => r.current_status === 'check_out').length

  const columns = [
    {
      key: 'branch_id',
      label: 'Work Track',
      sortable: true,
      render: (room) => room.branch_id,
    },
    {
      key: 'room_id',
      label: 'Room / Unit',
      sortable: true,
      render: (room) => (
        <div className="room-name-with-reset">
          <strong>{room.room_id}</strong>
          {canManageStatus && room.current_status && (
            <button type="button" className="room-reset-button" onClick={() => openResetRoom(room)}>
              Reset
            </button>
          )}
        </div>
      ),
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
      key: 'assigned_worker',
      label: 'Assigned Worker',
      render: (room) => {
        const worker = roomCleaningWorkers[roomKey(room.branch_id, room.room_id)]
        if (roomTaskError) {
          return <span className="field-error" title={roomTaskError}>Unavailable</span>
        }
        if (room.current_status === 'ready' || room.current_status === 'check_in') {
          return <span className="field-hint">Available after checkout</span>
        }
        if (room.current_status === 'clean_start' || room.current_status === 'clean_finished') {
          return worker
            ? <span>{worker.cleanerName}</span>
            : <span className="field-hint">{room.current_status === 'clean_start' ? 'No active cleaning run found' : 'Staff assignment not found'}</span>
        }
        if (room.current_status !== 'check_out') {
          return <span className="field-hint">Not assigned</span>
        }
        if (!canManageStatus) return worker?.cleanerName || 'Not assigned'
        return (
          <div className="room-clean-assignment">
            {worker && <span>{worker.cleanerName}</span>}
            <button
              type="button"
              className="secondary-button"
              onClick={() => openAssignStaff(room)}
            >
              {worker ? 'Reassign' : 'Assign staff'}
            </button>
          </div>
        )
      },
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
        const pendingExchange = pendingExchangesByRoom[roomKey(room.branch_id, room.room_id)]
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
            {curStatus === 'ready' && pendingExchange && (
              <button
                type="button"
                className="secondary-button exchange-clean-button"
                onClick={() => setExchangeCleanModal(pendingExchange)}
                title={`Room ${room.room_id} was exchanged to ${pendingExchange.to_room_id}. Choose Clean or keep Ready.`}
              >
                Clean
              </button>
            )}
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


  // Build content for each tab
  const roomsContent = (
    <>
      <DataTable
        className="room-task-table"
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
  )

  const requestsContent = changeRequestsLoading ? (
    <div className="page-state-inline">Loading room change requests...</div>
  ) : changeRequestsError ? (
    <EmptyState
      tone="error"
      title="Could not load room change requests"
      description={changeRequestsError}
      action={<button type="button" className="secondary-button" onClick={loadChangeRequests}>Retry</button>}
    />
  ) : changeRequests.length === 0 ? (
    <EmptyState
      title="No room change requests"
      description="No pending, approved, or rejected room change requests."
    />
  ) : (
    <div className="template-grid" style={{ gridTemplateColumns: '1fr' }}>
      {changeRequests.map((req) => (
        <article className="template-card" key={req.id}>
          <div className="template-card-heading">
            <div>
              <h3>Room Change Request</h3>
              <p>{req.original_room_id} → {req.requested_room_id}</p>
            </div>
            <span className="count-badge" style={getStatusBadgeStyle(req.status)}>
              {req.status}
            </span>
          </div>
          <div style={{ marginTop: 12, display: 'grid', gap: 8, fontSize: 13, color: 'var(--color-text-secondary)' }}>
            <div><strong>Guest:</strong> {req.guest_name}</div>
            <div><strong>From Room:</strong> {req.original_room_id}</div>
            <div><strong>To Room:</strong> {req.requested_room_id}</div>
            {req.reason && <div><strong>Reason:</strong> {req.reason}</div>}
            <div><strong>Requested:</strong> {formatDateTime(req.requested_at)}</div>
            {req.processed_at && <div><strong>Processed:</strong> {formatDateTime(req.processed_at)}</div>}
            {req.processed_by && <div><strong>Processed by:</strong> {req.processed_by}</div>}
          </div>
          <div className="card-actions">
            {req.status === 'pending' && (
              <>
                <button
                  type="button"
                  className="primary-button"
                  onClick={async () => {
                    const { error } = await supabase.rpc('approve_room_change', {
                      p_org_id: profile?.org_id,
                      p_request_id: req.id,
                      p_user_id: profile?.id,
                    })
                    if (error) {
                      toast(friendlyError(error), { tone: 'error' })
                    } else {
                      toast('Room change approved. Cleaner assigned.', { tone: 'success' })
                      await loadChangeRequests()
                    }
                  }}
                  disabled={saving}
                >
                  Approve
                </button>
                <button
                  type="button"
                  className="secondary-button danger"
                  onClick={async () => {
                    const { error } = await supabase.rpc('reject_room_change', {
                      p_org_id: profile?.org_id,
                      p_request_id: req.id,
                      p_user_id: profile?.id,
                    })
                    if (error) {
                      toast(friendlyError(error), { tone: 'error' })
                    } else {
                      toast('Room change rejected.', { tone: 'warning' })
                      await loadChangeRequests()
                    }
                  }}
                  disabled={saving}
                >
                  Reject
                </button>
              </>
            )}
          </div>
        </article>
      ))}
    </div>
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

          {roomTaskError && (
            <p className="field-error" role="alert">
              Could not load room cleaning assignments: {roomTaskError}
            </p>
          )}

          {/* Main Content Area */}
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
            roomsContent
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

                        <div className="check-in-field">
                          <label htmlFor="check-in-phone">Tel No <span className="required-mark">*</span></label>
                          <div className="phone-input-group">
                            <CountryCodeSelect id="check-in-phone-country-code" label="Phone" />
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
                          </div>
                          {checkInErrors.phone && <small className="field-error" id="check-in-error-phone">{checkInErrors.phone}</small>}
                        </div>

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

                        <div className="check-in-field">
                          <label htmlFor="check-in-emergency-contact">Emergency Contact</label>
                          <div className="phone-input-group">
                            <CountryCodeSelect id="check-in-emergency-country-code" label="Emergency contact" />
                            <input
                              id="check-in-emergency-contact"
                              name="emergencyContact"
                              value={checkInForm.emergencyContact}
                              onChange={(event) => updateCheckInField('emergencyContact', event.target.value)}
                              onBlur={() => validateCheckInField('emergencyContact')}
                              maxLength={150}
                            />
                          </div>
                          {checkInErrors.emergencyContact && <small className="field-error">{checkInErrors.emergencyContact}</small>}
                        </div>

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

                        <label className="check-in-field" htmlFor="check-in-payment-method">
                          <span>Payment Method <span className="required-mark">*</span></span>
                          <select
                            id="check-in-payment-method"
                            name="paymentMethod"
                            value={checkInForm.paymentMethod}
                            onChange={(event) => updateCheckInField('paymentMethod', event.target.value)}
                            onBlur={() => validateCheckInField('paymentMethod')}
                            required
                            aria-invalid={Boolean(checkInErrors.paymentMethod)}
                            aria-describedby={checkInErrors.paymentMethod ? 'check-in-error-payment-method' : undefined}
                          >
                            <option value="">Select payment method</option>
                            <option value="cash">Cash</option>
                            <option value="online_payment">Online payment</option>
                            <option value="card_payment">Card payment</option>
                            <option value="bank_transfer">Bank transfer</option>
                            <option value="other">Other</option>
                          </select>
                          {checkInErrors.paymentMethod && <small className="field-error" id="check-in-error-payment-method">{checkInErrors.paymentMethod}</small>}
                        </label>

                        <label className="check-in-field">
                          <span>Checked in by</span>
                          <input value={profile?.full_name || ''} readOnly aria-readonly="true" />
                        </label>

                        <label className="check-in-field" htmlFor="check-in-confirmed-by">
                          <span>Check-in confirmed by <span className="required-mark">*</span></span>
                          <select
                            id="check-in-confirmed-by"
                            name="checkInConfirmedBy"
                            value={checkInForm.checkInConfirmedBy}
                            onChange={(event) => updateCheckInField('checkInConfirmedBy', event.target.value)}
                            onBlur={() => validateCheckInField('checkInConfirmedBy')}
                            disabled={checkInConfirmUsersLoading}
                            required
                            aria-invalid={Boolean(checkInErrors.checkInConfirmedBy)}
                            aria-describedby={checkInErrors.checkInConfirmedBy
                              ? 'check-in-error-confirmed-by'
                              : undefined}
                          >
                            <option value="">
                              {checkInConfirmUsersLoading ? 'Loading organization users...' : 'Select a user'}
                            </option>
                            {checkInConfirmUsers.map((user) => (
                              <option key={user.id} value={user.id}>{user.full_name}</option>
                            ))}
                          </select>
                          {checkInErrors.checkInConfirmedBy && (
                            <small className="field-error" id="check-in-error-confirmed-by">
                              {checkInErrors.checkInConfirmedBy}
                            </small>
                          )}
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
                        <label className="check-in-field" htmlFor="check-in-additional-terms">
                          <span>Additional terms (admin)</span>
                          <textarea
                            id="check-in-additional-terms"
                            name="additionalTerms"
                            value={checkInForm.additionalTerms}
                            onChange={(event) => updateCheckInField('additionalTerms', event.target.value)}
                            onBlur={() => validateCheckInField('additionalTerms')}
                            maxLength={1000}
                            rows={3}
                            aria-invalid={Boolean(checkInErrors.additionalTerms)}
                            aria-describedby={checkInErrors.additionalTerms ? 'check-in-error-additional-terms' : undefined}
                          />
                          {checkInErrors.additionalTerms && (
                            <small className="field-error" id="check-in-error-additional-terms">
                              {checkInErrors.additionalTerms}
                            </small>
                          )}
                        </label>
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

      {resetRoom && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => !resetLoading && setResetRoom(null)}>
          <section className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="reset-room-title" onMouseDown={(event) => event.stopPropagation()}>
            <div className="modal-heading">
              <div>
                <p className="eyebrow">{resetRoom.branch_id} · Room {resetRoom.room_id}</p>
                <h2 id="reset-room-title">Reset room status?</h2>
              </div>
              <button type="button" className="icon-button" disabled={resetLoading} onClick={() => setResetRoom(null)} aria-label="Close">×</button>
            </div>
            <form className="status-form" onSubmit={confirmRoomReset}>
              <div className="room-reset-summary">
                <span>Current: <strong>{statusLabel(resetRoom.current_status)}</strong></span>
                <span>Previous: <strong>{resetPreviousStatus ? statusLabel(resetPreviousStatus) : 'Not available'}</strong></span>
              </div>
              {resetRoom.current_status === 'check_in' && resetPreviousStatus === 'ready' && (
                <p className="form-error room-reset-destructive-warning" role="alert">
                  This will permanently remove the active booking and its guest details for Room {resetRoom.room_id}.
                </p>
              )}
              {resetPreviousStatus === 'check_out' && (
                <label>
                  <span className="field-label">Cleaning staff</span>
                  <select
                    value={resetCleanerId}
                    onChange={(event) => setResetCleanerId(event.target.value)}
                    disabled={resetLoading}
                  >
                    <option value="">
                      None (not assigned)
                    </option>
                    {cleaners.map((cleaner) => (
                      <option key={cleaner.id} value={cleaner.id}>{cleaner.full_name}</option>
                    ))}
                  </select>
                  <span className="field-hint">Choose None to return the room to checkout without assigning staff. Any previous room-clean task will be removed.</span>
                </label>
              )}
              <label>
                <span className="field-label">Reason for reset <span className="required-mark">*</span></span>
                <textarea value={resetReason} onChange={(event) => setResetReason(event.target.value)} rows={3} maxLength={500} placeholder="Explain why this room status is being reversed" required />
              </label>
              <p className="field-hint">The original status remains in History. This confirmation adds an audited reversal.</p>
              {resetError && <p className="form-error" role="alert">{resetError}</p>}
              <div className="modal-actions">
                <button type="button" className="secondary-button" disabled={resetLoading} onClick={() => setResetRoom(null)}>Cancel</button>
                <button type="submit" className="primary-button" disabled={resetLoading || !resetPreviousStatus || resetReason.trim().length < 5}>
                  {resetLoading ? 'Resetting...' : 'Confirm reset'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      {roomToAssign && (
        <div
          className="modal-backdrop"
          role="presentation"
          onMouseDown={() => {
            if (!assignSaving) setRoomToAssign(null)
          }}
        >
          <section
            className="modal-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="assign-room-cleaning-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">{roomToAssign.branch_id} · Room {roomToAssign.room_id}</p>
                <h2 id="assign-room-cleaning-title">Assign room cleaning</h2>
              </div>
              <button
                type="button"
                className="icon-button"
                aria-label="Close"
                disabled={assignSaving}
                onClick={() => setRoomToAssign(null)}
              >
                ×
              </button>
            </div>
            <form className="status-form" onSubmit={assignRoomCleaning} noValidate>
              <label>
                <span className="field-label">Cleaning staff</span>
                <select
                  value={assignCleanerId}
                  onChange={(event) => setAssignCleanerId(event.target.value)}
                  disabled={assignSaving || cleaners.length === 0}
                  required
                >
                  <option value="">
                    {cleaners.length ? 'Select cleaning staff' : 'No active cleaning staff available'}
                  </option>
                  {cleaners.map((cleaner) => (
                    <option key={cleaner.id} value={cleaner.id}>{cleaner.full_name}</option>
                  ))}
                </select>
              </label>
              <p className="field-hint">
                This creates a “Room clean” task for {roomToAssign.room_id}, starting now and scheduled for 3 hours.
              </p>
              {assignError && <p className="field-error" role="alert">{assignError}</p>}
              <div className="modal-actions">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={assignSaving}
                  onClick={() => setRoomToAssign(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="primary-button"
                  disabled={assignSaving || cleaners.length === 0}
                >
                  {assignSaving ? 'Assigning...' : 'Go'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}

      <ExchangedRoomCleanModal
        open={Boolean(exchangeCleanModal)}
        exchange={exchangeCleanModal}
        cleaners={cleaners}
        onClose={() => setExchangeCleanModal(null)}
        onResolved={async ({ action, roomId, cleanerName }) => {
          toast(
            action === 'clean'
              ? `Room ${roomId} marked Check Out and assigned to ${cleanerName || 'cleaning staff'}.`
              : `Room ${roomId} remains Ready.`,
            { tone: 'success' },
          )
          await loadRooms()
        }}
      />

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
