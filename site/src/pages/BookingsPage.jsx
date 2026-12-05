import { useCallback, useEffect, useMemo, useState } from 'react'
import { supabase } from '@lib/supabase'
import { useAuth } from '@contexts/AuthContext'
import { useDataRefresh } from '@contexts/DataRefreshContext'
import { usePagination } from '@hooks/usePagination'
import CleanerMediaPreview from '@components/ui/CleanerMediaPreview'
import DataTable from '@components/ui/DataTable'
import DateInput from '@components/ui/DateInput'
import EmptyState from '@components/ui/EmptyState'
import LoadMoreButton from '@components/ui/LoadMoreButton'
import PageHeader from '@components/ui/PageHeader'
import StatusBadge from '@components/ui/StatusBadge'
import { useToast } from '@components/ui/ToastProvider'
import { downloadBookingsWorkbook } from '@lib/excel'
import { formatDateTime, formatPayment, friendlyError } from '@lib/format'

const PAGE_SIZE = 200
const DISPLAY_PAGE_SIZE = 12
const BOOKING_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

async function fetchCheckIns(orgDb) {
  const rows = []

  for (let offset = 0; ; offset += PAGE_SIZE) {
    const result = await orgDb
      .from('check_ins')
      .select('*')
      .order('check_in_at', { ascending: false })
      .range(offset, offset + PAGE_SIZE - 1)

    if (result.error) return result
    rows.push(...(result.data || []))
    if ((result.data || []).length < PAGE_SIZE) return { data: rows, error: null }
  }
}

function uniqueValues(values) {
  return [...new Set(values.filter(Boolean).map(String))]
}

function bookingDate(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = Object.fromEntries(
    BOOKING_DATE_FORMAT.formatToParts(date).map((part) => [part.type, part.value]),
  )
  return `${parts.year}-${parts.month}-${parts.day}`
}

function personName(actorId, namesById) {
  if (!actorId) return 'Not recorded'
  return namesById.get(String(actorId)) || 'Unknown'
}

function money(amount, currency) {
  const value = Number(amount)
  if (!Number.isFinite(value)) return 'Not set'
  return new Intl.NumberFormat(undefined, {
    style: 'currency',
    currency: currency || 'LKR',
  }).format(value)
}

function BookingMedia({ media, label }) {
  if (!media) return null
  return (
    <CleanerMediaPreview
      mediaId={media.id}
      storagePath={media.storage_path}
      thumbPath={media.thumb_path}
      label={label}
    />
  )
}

function BookingCard({ booking, namesById, mediaById, onExchangeClick }) {
  const guests = booking.guests || []
  const roomLabel = booking.room?.room_id || booking.room_id
  const branchLabel = booking.room?.branch_id
  const checkoutRecorded = Boolean(booking.checked_out_at)
  const isAdmin = booking.isAdmin || false

  return (
    <article className="booking-card">
      <div className="booking-card-heading">
        <div>
          <p className="booking-registration-label">Registration</p>
          <h3>{booking.registration_no}</h3>
          <p className="booking-primary-guest">{booking.guest_name}</p>
        </div>
        <StatusBadge
          status={checkoutRecorded ? 'completed' : 'active'}
          label={checkoutRecorded ? 'Checked out' : 'In house'}
        />
        {isAdmin && !checkoutRecorded && (
          <button
            type="button"
            className="secondary-button"
            style={{ marginLeft: 'auto', fontSize: '12px', padding: '4px 8px' }}
            onClick={() => onExchangeClick?.(booking)}
            title="Change room for this guest"
          >
            Change room
          </button>
        )}
      </div>

      <div className="booking-stay-summary">
        <div>
          <span>Room</span>
          <strong>
            {roomLabel || 'Unknown'}
            {branchLabel ? ` · ${branchLabel}` : ''}
          </strong>
        </div>
        <div>
          <span>Checked in</span>
          <strong>{formatDateTime(booking.check_in_at)}</strong>
        </div>
        <div>
          <span>{checkoutRecorded ? 'Actual checkout' : 'Planned checkout'}</span>
          <strong>{formatDateTime(booking.checked_out_at || booking.check_out_at)}</strong>
        </div>
      </div>

      <details className="booking-details">
        <summary>View full booking details</summary>
        <div className="booking-detail-grid">
          <div>
            <span>Guest name</span>
            <strong>{booking.guest_name}</strong>
          </div>
          <div>
            <span>NIC / Passport</span>
            <strong>{booking.id_number || 'Not recorded'}</strong>
          </div>
          <div>
            <span>Telephone</span>
            <strong>{booking.phone ? (booking.phone.startsWith('0') ? `+94${booking.phone.slice(1)}` : booking.phone) : 'Not recorded'}</strong>
          </div>
          <div>
            <span>Emergency contact</span>
            <strong>{booking.emergency_contact ? (booking.emergency_contact.startsWith('0') ? `+94${booking.emergency_contact.slice(1)}` : booking.emergency_contact) : 'Not recorded'}</strong>
          </div>
          <div className="booking-detail-wide">
            <span>Address</span>
            <strong>{booking.address || 'Not recorded'}</strong>
          </div>
          <div>
            <span>Vehicle registration</span>
            <strong>{booking.car_reg || 'Not recorded'}</strong>
          </div>
          <div>
            <span>Reason for visit</span>
            <strong>{booking.visit_reason || 'Not recorded'}</strong>
          </div>
          <div>
            <span>Planned check-in</span>
            <strong>{formatDateTime(booking.check_in_at)}</strong>
          </div>
          <div>
            <span>Planned checkout</span>
            <strong>{formatDateTime(booking.check_out_at)}</strong>
          </div>
          <div>
            <span>Actual checkout</span>
            <strong>{formatDateTime(booking.checked_out_at)}</strong>
          </div>
          <div>
            <span>Amount</span>
            <strong>{money(booking.amount, booking.currency)}</strong>
          </div>
          <div>
            <span>Payment</span>
            <strong>{formatPayment(booking.payment_status)}</strong>
          </div>
          <div>
            <span>Checked in by</span>
            <strong>{personName(booking.created_by, namesById)}</strong>
          </div>
          <div>
            <span>Checked out by</span>
            <strong>{personName(booking.checked_out_by, namesById)}</strong>
          </div>
          <div>
            <span>Terms</span>
            <strong>
              {booking.terms_accepted ? `Accepted · ${booking.terms_version}` : 'Not accepted'}
            </strong>
          </div>
        </div>

        <section className="booking-additional-guests" aria-label="Additional guests">
          <h4>Additional guests</h4>
          {guests.length ? (
            <ul>
              {guests.map((guest) => (
                <li key={guest.id}>
                  <strong>{guest.name}</strong>
                  {guest.id_number ? <span>{guest.id_number}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p>No additional guests recorded.</p>
          )}
        </section>

        <div className="booking-media-grid">
          <BookingMedia media={mediaById.get(booking.bill_media_id)} label="Bill" />
          <BookingMedia media={mediaById.get(booking.id_media_id)} label="Guest ID" />
          <BookingMedia media={mediaById.get(booking.signature_media_id)} label="Signature" />
          <BookingMedia media={mediaById.get(booking.check_out_media_id)} label="Checkout photo" />
        </div>
      </details>
    </article>
  )
}

export default function BookingsPage() {
  const { profile } = useAuth()
  const { revision } = useDataRefresh()
  const [bookings, setBookings] = useState([])
  const [search, setSearch] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [namesById, setNamesById] = useState(new Map())
  const [mediaById, setMediaById] = useState(new Map())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportFeedback, setExportFeedback] = useState('')

  // Exchange room modal state
  const [exchangeModal, setExchangeModal] = useState(null)
  const [exchangeLoading, setExchangeLoading] = useState(false)
  const [exchangeError, setExchangeError] = useState('')
  const [availableRooms, setAvailableRooms] = useState([])
  const [availableRoomsLoading, setAvailableRoomsLoading] = useState(false)

  // Room change requests state
  const [changeRequests, setChangeRequests] = useState([])
  const [changeRequestsLoading, setChangeRequestsLoading] = useState(false)
  const [changeRequestsError, setChangeRequestsError] = useState('')

  const isAdmin = profile?.role === 'org_admin' || profile?.role === 'admin'

  const [activeTab, setActiveTab] = useState('bookings')

  const loadBookings = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const orgDb = await db()
      const checkInResult = await fetchCheckIns(orgDb)
      if (checkInResult.error) throw checkInResult.error

      const checkInRows = checkInResult.data || []
      const checkInIds = uniqueValues(checkInRows.map((row) => row.id))
      const roomIds = uniqueValues(checkInRows.map((row) => row.room_id))
      const mediaIds = uniqueValues(
        checkInRows.flatMap((row) => [
          row.bill_media_id,
          row.id_media_id,
          row.signature_media_id,
          row.check_out_media_id,
        ]),
      )
      const actorIds = uniqueValues(
        checkInRows.flatMap((row) => [row.created_by, row.checked_out_by]),
      )

      if (!checkInRows.length) {
        setBookings([])
        setNamesById(new Map())
        setMediaById(new Map())
        return
      }

      const [guestsResult, roomsResult, branchesResult, membersResult, profilesResult, mediaResult] =
        await Promise.all([
          orgDb
            .from('check_in_guests')
            .select('id, check_in_id, name, id_number, sort_order')
            .in('check_in_id', checkInIds)
            .order('sort_order'),
          orgDb.from('rooms').select('room_id, branch_id, current_status').order('room_id'),
          orgDb.from('branches').select('branch_id').order('branch_id'),
          actorIds.length
            ? orgDb.from('members').select('id, full_name').in('id', actorIds)
            : Promise.resolve({ data: [], error: null }),
          actorIds.length
            ? supabase.from('profiles').select('id, full_name').in('id', actorIds)
            : Promise.resolve({ data: [], error: null }),
          mediaIds.length
            ? orgDb.from('media').select('id, storage_path, thumb_path').in('id', mediaIds)
            : Promise.resolve({ data: [], error: null }),
        ])

      for (const result of [
        guestsResult,
        roomsResult,
        branchesResult,
        membersResult,
        profilesResult,
        mediaResult,
      ]) {
        if (result.error) throw result.error
      }

      const roomById = new Map((roomsResult.data || []).map((room) => [String(room.room_id), room]))
      const guestsByCheckIn = new Map()
      for (const guest of guestsResult.data || []) {
        const key = String(guest.check_in_id)
        const current = guestsByCheckIn.get(key) || []
        current.push(guest)
        guestsByCheckIn.set(key, current)
      }

      const actorNames = new Map([
        ...(profilesResult.data || []).map((profile) => [String(profile.id), profile.full_name]),
        ...(membersResult.data || []).map((member) => [String(member.id), member.full_name]),
      ])
      const mediaRows = new Map((mediaResult.data || []).map((media) => [String(media.id), media]))

      setBookings(
        checkInRows.map((row) => ({
          ...row,
          room: roomById.get(String(row.room_id)) || null,
          guests: (guestsByCheckIn.get(String(row.id)) || []).sort(
            (left, right) => (left.sort_order || 0) - (right.sort_order || 0),
          ),
        })),
      )
      setNamesById(actorNames)
      setMediaById(mediaRows)
    } catch (loadError) {
      const message = String(loadError?.message || '').toLowerCase()
      setError(
        message.includes('check_ins') ||
          message.includes('check_out_media_id') ||
          message.includes('checked_out_at')
          ? 'Apply the guest check-in and checkout database migrations to this organization before viewing bookings.'
          : friendlyError(loadError),
      )
      setBookings([])
    } finally {
      setLoading(false)
    }
  }, [])

  // Load available rooms for exchange (same branch, ready status)
  const loadAvailableRooms = useCallback(async (branchId, excludeRoomId) => {
    setAvailableRoomsLoading(true)
    try {
      const orgDb = await db()
      const { data, error } = await orgDb
        .from('rooms')
        .select('room_id, branch_id, current_status')
        .eq('branch_id', branchId)
        .eq('current_status', 'ready')
        .neq('room_id', excludeRoomId)
      if (error) throw error
      setAvailableRooms(data || [])
    } catch (err) {
      console.error('Failed to load available rooms:', err)
    } finally {
      setAvailableRoomsLoading(false)
    }
  }, [])

  // Open exchange modal
  const openExchangeModal = useCallback((booking) => {
    if (booking.checked_out_at) return // Don't allow exchange for checked-out guests
    setExchangeModal(booking)
    loadAvailableRooms(booking.room?.branch_id || booking.room?.branch_id, booking.room_id || booking.room?.room_id)
  }, [])

  const closeExchangeModal = useCallback(() => {
    setExchangeModal(null)
    setExchangeError('')
    setAvailableRooms([])
  }, [])

  // Handle room exchange
  const handleExchangeRoom = useCallback(async () => {
    if (!exchangeModal) return
    setExchangeLoading(true)
    setExchangeError('')

    const { error } = await supabase.rpc('exchange_room', {
      p_check_in_id: exchangeModal.id,
      p_new_room_id: exchangeModal.newRoomId,
      p_reason: exchangeModal.reason,
      p_note: exchangeModal.note,
      p_rate_difference: exchangeModal.rateDifference,
    })

    if (error) {
      setExchangeError(friendlyError(error))
      setExchangeLoading(false)
      return
    }

    // Success - close modal and refresh bookings
    setExchangeModal(null)
    window.location.reload()
  }, [exchangeModal])

  useEffect(() => {
    loadBookings()
  }, [loadBookings, revision])

  useEffect(() => {
    setExportFeedback('')
  }, [fromDate, search, statusFilter, toDate])

  const filteredBookings = useMemo(() => {
    const term = search.trim().toLowerCase()
    return bookings.filter((booking) => {
      const date = bookingDate(booking.check_in_at)
      if (fromDate && date < fromDate) return false
      if (toDate && date > toDate) return false
      if (statusFilter === 'in_house' && booking.checked_out_at) return false
      if (statusFilter === 'checked_out' && !booking.checked_out_at) return false
      if (!term) return true

      const room = booking.room?.room_id || booking.room_id || ''
      return [
        booking.registration_no,
        booking.guest_name,
        booking.id_number,
        booking.phone,
        room,
        booking.room?.branch_id,
        ...(booking.guests || []).flatMap((guest) => [guest.name, guest.id_number]),
      ]
        .join(' ')
        .toLowerCase()
        .includes(term)
    })
  }, [bookings, fromDate, search, statusFilter, toDate])

  const pagination = usePagination(filteredBookings.length, DISPLAY_PAGE_SIZE, DISPLAY_PAGE_SIZE)
  const checkedOutCount = bookings.filter((booking) => booking.checked_out_at).length
  const inHouseCount = bookings.length - checkedOutCount
  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate)
  const hasActiveFilters = Boolean(search.trim() || fromDate || toDate || statusFilter !== 'all')

  async function exportBookings() {
    setExporting(true)
    setExportFeedback('')
    try {
      await downloadBookingsWorkbook(filteredBookings, namesById)
      setExportFeedback(
        `Exported ${filteredBookings.length} ${filteredBookings.length === 1 ? 'booking' : 'bookings'}${hasActiveFilters ? ' matching the current filters' : ''}.`,
      )
    } catch (exportError) {
      setExportFeedback(friendlyError(exportError))
    } finally {
      setExporting(false)
    }
  }

  // Build content for each tab
  const roomsContent = (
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

  
  }