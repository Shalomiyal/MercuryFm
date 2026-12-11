import { useCallback, useEffect, useMemo, useState } from 'react'
import { db } from '../lib/db'
import { supabase } from '../lib/supabase'
import { useAuth } from '../contexts/AuthContext'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { usePagination } from '../hooks/usePagination'
import CleanerMediaPreview from '../components/ui/CleanerMediaPreview'
import DataTable from '../components/ui/DataTable'
import DateInput from '../components/ui/DateInput'
import EmptyState from '../components/ui/EmptyState'
import LoadMoreButton from '../components/ui/LoadMoreButton'
import PageHeader from '../components/ui/PageHeader'
import StatusBadge from '../components/ui/StatusBadge'
import ExchangedRoomCleanModal from '../components/ExchangedRoomCleanModal'
import { useToast } from '../components/ui/ToastProvider'
import { downloadBookingsWorkbook } from '../lib/excel'
import { formatDateTime, formatPayment, friendlyError } from '../lib/format'

const PAGE_SIZE = 200
const DISPLAY_PAGE_SIZE = 12
const BOOKING_DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Colombo',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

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

  // Rooms tab state
  const [rooms, setRooms] = useState([])
  const [branches, setBranches] = useState([])
  const [roomSearch, setRoomSearch] = useState('')
  const [branch, setBranch] = useState('all')
  const [roomStatusFilter, setRoomStatusFilter] = useState('all')
  const [sortBy, setSortBy] = useState('room_id')
  const [sortDir, setSortDir] = useState('asc')

  // Exchange room modal state
  const [exchangeModal, setExchangeModal] = useState(null)
  const [exchangeLoading, setExchangeLoading] = useState(false)
  const [exchangeError, setExchangeError] = useState('')
  const [availableRooms, setAvailableRooms] = useState([])
  const [availableRoomsLoading, setAvailableRoomsLoading] = useState(false)

  const isAdmin = profile?.role === 'org_admin' || profile?.role === 'admin'

  const { toast } = useToast()
  const [saving, setSaving] = useState(false)

  const columns = useMemo(() => [
    { key: 'room_id', label: 'Room', sortable: true },
    { key: 'branch_id', label: 'Branch', sortable: true },
    { key: 'current_status', label: 'Status', sortable: true },
  ], [])

  const handleSort = useCallback((key) => {
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortBy(key)
      setSortDir('asc')
    }
  }, [sortBy])

  const visibleRooms = useMemo(() => {
    let result = rooms.filter((room) => {
      if (branch !== 'all' && room.branch_id !== branch) return false
      if (roomStatusFilter !== 'all' && room.current_status !== roomStatusFilter) return false
      if (roomSearch) {
        const term = roomSearch.toLowerCase()
        const roomId = (room.room_id || '').toLowerCase()
        const branchId = (room.branch_id || '').toLowerCase()
        if (!roomId.includes(term) && !branchId.includes(term)) return false
      }
      return true
    })

    result.sort((a, b) => {
      const aVal = a[sortBy]
      const bVal = b[sortBy]
      if (aVal === bVal) return 0
      const comparison = aVal > bVal ? 1 : -1
      return sortDir === 'asc' ? comparison : -comparison
    })

    return result
  }, [rooms, branch, roomStatusFilter, roomSearch, sortBy, sortDir])

  const roomPagination = useMemo(() => {
    const totalPages = Math.ceil(visibleRooms.length / DISPLAY_PAGE_SIZE)
    return { 
      page: 0, 
      pageSize: DISPLAY_PAGE_SIZE, 
      totalPages,
      get remaining() { return Math.max(0, visibleRooms.length - DISPLAY_PAGE_SIZE); },
      showMore: () => {},
      visible: (rooms) => rooms.slice(0, DISPLAY_PAGE_SIZE)
    }
  }, [visibleRooms.length])

  const [activeTab, setActiveTab] = useState('bookings')

  // Room Change history state
  const [roomChanges, setRoomChanges] = useState([])
  const [roomChangesLoading, setRoomChangesLoading] = useState(false)
  const [roomChangesError, setRoomChangesError] = useState('')
  const [roomChangeSearch, setRoomChangeSearch] = useState('')
  const [roomChangeFromDate, setRoomChangeFromDate] = useState('')
  const [roomChangeToDate, setRoomChangeToDate] = useState('')
  const [roomChangeNamesById, setRoomChangeNamesById] = useState(new Map())
  const [exchangeCleanModal, setExchangeCleanModal] = useState(null)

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

      setRooms(roomsResult.data || [])
      setBranches(branchesResult.data || [])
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

  // Load room change history
  const loadRoomChanges = useCallback(async () => {
    if (!isAdmin) return
    setRoomChangesLoading(true)
    setRoomChangesError('')
    try {
      const orgDb = await db()
      const { data, error } = await orgDb
        .from('room_exchanges')
        .select(`
          id,
          check_in_id,
          from_room_id,
          to_room_id,
          branch_id,
          reason,
          note,
          exchanged_by,
          exchanged_at,
          clean_status,
          resolved_by,
          resolved_at,
          check_ins!inner(
            id,
            guest_name,
            registration_no
          )
        `)
        .order('exchanged_at', { ascending: false })
        .limit(200)
      if (error) throw error

      const rows = data || []
      const exchangedByIds = uniqueValues(rows.map((row) => row.exchanged_by))
      let namesByRoomChange = new Map()
      if (exchangedByIds.length) {
        const { data: profileData, error: profileError } = await supabase
          .from('profiles')
          .select('id, full_name')
          .in('id', exchangedByIds)
        if (profileError) throw profileError
        namesByRoomChange = new Map(
          (profileData || []).map((p) => [String(p.id), p.full_name]),
        )
      }

      setRoomChanges(rows)
      setRoomChangeNamesById(namesByRoomChange)
    } catch (err) {
      setRoomChangesError(friendlyError(err))
    } finally {
      setRoomChangesLoading(false)
    }
  }, [isAdmin])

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

    const { data, error } = await supabase.rpc('exchange_room', {
      p_check_in_id: exchangeModal.id,
      p_new_room_id: exchangeModal.newRoomId,
      p_reason: exchangeModal.reason,
      p_note: exchangeModal.note,
      p_rate_difference: exchangeModal.rateDifference,
    })

    if (error || !data?.success) {
      setExchangeError(friendlyError(error || new Error(data?.error || 'Could not exchange room.')))
      setExchangeLoading(false)
      return
    }

    // Success - close modal and refresh both the booking and exchange history.
    setExchangeModal(null)
    setExchangeLoading(false)
    toast(`Guest moved to Room ${exchangeModal.newRoomId}. The old room is Ready.`, { tone: 'success' })
    await Promise.all([loadBookings(), loadRoomChanges()])
  }, [exchangeModal, loadBookings, loadRoomChanges, toast])

  useEffect(() => {
    loadBookings()
  }, [loadBookings, revision])

  useEffect(() => {
    if (activeTab === 'roomChange') {
      loadRoomChanges()
    }
  }, [activeTab, loadRoomChanges, revision])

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

  // Room Change history content
  const roomChangeContent = roomChangesLoading ? (
    <div className="page-state-inline">Loading room changes...</div>
  ) : roomChangesError ? (
    <EmptyState
      tone="error"
      title="Could not load room changes"
      description={roomChangesError}
      action={<button type="button" className="secondary-button" onClick={loadRoomChanges}>Retry</button>}
    />
  ) : (
    <>
      <div className="bookings-toolbar" style={{ marginBottom: 16 }}>
        <label className="search-field" style={{ flex: 1, maxWidth: 360 }}>
          <span className="sr-only">Search room changes</span>
          <input
            type="search"
            value={roomChangeSearch}
            onChange={(e) => setRoomChangeSearch(e.target.value)}
            placeholder="Search guest or room"
          />
        </label>
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span>From</span>
          <DateInput value={roomChangeFromDate} onChange={setRoomChangeFromDate} />
        </label>
        <label style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
          <span>To</span>
          <DateInput value={roomChangeToDate} onChange={setRoomChangeToDate} />
        </label>
      </div>
      {(() => {
        const filtered = roomChanges.filter((rc) => {
          const checkIn = rc.check_ins || {}
          const guestName = (checkIn.guest_name || '').toLowerCase()
          const regNo = (checkIn.registration_no || '').toLowerCase()
          const fromRoom = (rc.from_room_id || '').toLowerCase()
          const toRoom = (rc.to_room_id || '').toLowerCase()
          const searchTerm = roomChangeSearch.toLowerCase()
          if (searchTerm && !guestName.includes(searchTerm) && !regNo.includes(searchTerm) && !fromRoom.includes(searchTerm) && !toRoom.includes(searchTerm)) return false
          if (roomChangeFromDate) {
            const d = new Date(rc.exchanged_at)
            if (d < new Date(roomChangeFromDate)) return false
          }
          if (roomChangeToDate) {
            const d = new Date(rc.exchanged_at)
            d.setHours(23, 59, 59, 999)
            if (d > new Date(roomChangeToDate)) return false
          }
          return true
        })
        if (filtered.length === 0) {
          return <EmptyState title="No room changes yet" description="Room changes applied to guest bookings will appear here." />
        }
        return (
          <div className="template-grid" style={{ gridTemplateColumns: '1fr' }}>
            {filtered.map((rc) => {
              const checkIn = rc.check_ins || {}
              return (
                <article className="template-card" key={rc.id}>
                  <div className="template-card-heading">
                    <div>
                      <h3>{checkIn.guest_name || 'Guest'}</h3>
                      <p>{checkIn.registration_no || ''}</p>
                    </div>
                    <span className="count-badge" style={{ background: 'var(--color-primary)', color: 'white' }}>
                      Room Change
                    </span>
                  </div>
                  <div style={{ marginTop: 12, display: 'grid', gap: 8, fontSize: 13, color: 'var(--color-text-secondary)' }}>
                    <div><strong>From Room:</strong> {rc.from_room_id}</div>
                    <div><strong>To Room:</strong> {rc.to_room_id}</div>
                    <div><strong>Branch:</strong> {rc.branch_id}</div>
                    <div><strong>Changed by:</strong> {personName(rc.exchanged_by, roomChangeNamesById)}</div>
                    <div><strong>Changed at:</strong> {rc.exchanged_at ? new Date(rc.exchanged_at).toLocaleString() : ''}</div>
                    <div><strong>Reason:</strong> {rc.reason}</div>
                    {rc.note && <div><strong>Note:</strong> {rc.note}</div>}
                    <div>
                      <strong>Old room:</strong>{' '}
                      {rc.clean_status === 'cleaning'
                        ? 'Checked out for cleaning'
                        : rc.clean_status === 'ready'
                          ? 'Ready'
                          : 'Ready — awaiting confirmation'}
                    </div>
                  </div>
                  {rc.clean_status === 'pending' && (
                    <div className="template-card-actions exchange-room-actions">
                      <button type="button" className="secondary-button" onClick={() => setExchangeCleanModal(rc)}>
                        Clean / Ready
                      </button>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )
      })()}
    </>
  )

  return (
    <div className="bookings-page-wrapper">
      <section className="content-page bookings-page">
        <PageHeader
          eyebrow="Operations"
          title="Bookings"
          subtitle="Guest check-in records, stay details, payment information, and actual checkout times."
        />

        <div className="bookings-stats" aria-label="Booking totals">
          <div>
            <span>Total bookings</span>
            <strong>{bookings.length}</strong>
          </div>
          <div>
            <span>Currently in house</span>
            <strong>{inHouseCount}</strong>
          </div>
          <div>
            <span>Checked out</span>
            <strong>{checkedOutCount}</strong>
          </div>
        </div>

        {/* Tab Navigation */}
        <div className="toolbar" style={{ marginBottom: 16, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <div style={{ display: 'flex', gap: 4, background: 'var(--color-surface-subtle)', padding: 4, borderRadius: 8 }}>
            <button
              type="button"
              className={`secondary-button ${activeTab === 'bookings' ? 'primary-button' : ''}`}
              style={{ borderRadius: 6, fontSize: 13 }}
              onClick={() => setActiveTab('bookings')}
            >
              Bookings
            </button>
            <button
              type="button"
              className={`secondary-button ${activeTab === 'roomChange' ? 'primary-button' : ''}`}
              style={{ borderRadius: 6, fontSize: 13 }}
              onClick={() => setActiveTab('roomChange')}
            >
              Room Change
            </button>
          </div>
        </div>

        {activeTab === 'bookings' && (
        <div className="bookings-toolbar">
          <label className="search-field">
            <span className="sr-only">Search bookings</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search guest, registration, NIC, phone or room"
            />
          </label>
          <label>
            <span>From</span>
            <DateInput
              value={fromDate}
              onChange={setFromDate}
            />
          </label>
          <label>
            <span>To</span>
            <DateInput value={toDate} onChange={setToDate} />
          </label>
          {activeTab === 'bookings' && (
            <label>
              <span>Status</span>
              <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)}>
                <option value="all">All bookings</option>
                <option value="in_house">In house</option>
                <option value="checked_out">Checked out</option>
              </select>
            </label>
          )}
        </div>
        )}

        {activeTab === 'bookings' && (
        <div className="bookings-export-row">
          <p>
            {hasActiveFilters
              ? `Exporting ${filteredBookings.length} matching bookings`
              : `Exporting all ${bookings.length} bookings`}
          </p>
          <button
            type="button"
            className="primary-button"
            onClick={exportBookings}
            disabled={
              loading || Boolean(error) || invalidDateRange || exporting || !filteredBookings.length
            }
          >
            {exporting ? 'Preparing Excel...' : 'Export to Excel'}
          </button>
        </div>
        )}

        {exportFeedback ? (
          <p
            className={`bookings-export-feedback ${exportFeedback.startsWith('Exported ') ? 'is-success' : 'is-error'}`}
            role={exportFeedback.startsWith('Exported ') ? 'status' : 'alert'}
          >
            {exportFeedback}
          </p>
        ) : null}

        {invalidDateRange ? (
          <p className="page-subtitle" role="alert">
            The From date must be on or before the To date.
          </p>
        ) : error ? (
          <EmptyState title="Could not load bookings" description={error} tone="error" />
        ) : loading ? (
          <p className="page-subtitle bookings-loading" role="status">
            Loading bookings...
          </p>
        ) : (
          activeTab === 'roomChange' ? (
            roomChangeContent
          ) : (
            filteredBookings.length ? (
              <>
                <div className="booking-list" aria-live="polite">
                  {pagination.visible(filteredBookings).map((booking) => (
                    <BookingCard
                      key={booking.id}
                      booking={{ ...booking, isAdmin }}
                      namesById={namesById}
                      mediaById={mediaById}
                      onExchangeClick={openExchangeModal}
                    />
                  ))}
                </div>
                <LoadMoreButton remaining={pagination.remaining} onClick={pagination.showMore} />
              </>
            ) : (
              <EmptyState
                title={bookings.length ? 'No bookings match these filters' : 'No bookings yet'}
                description={
                  bookings.length
                    ? 'Try adjusting the search or date/status filters.'
                    : 'Completed guest check-ins will appear here.'
                }
              />
            )
          )
        )}

        {exchangeModal && (
          <div className="modal-backdrop" role="presentation" onMouseDown={() => closeExchangeModal()}>
            <section className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby="exchange-modal-title" onMouseDown={(e) => e.stopPropagation()}>
              <div className="modal-heading">
                <div>
                  <p className="eyebrow">Change room</p>
                  <h2 id="exchange-modal-title">Move guest to another room</h2>
                </div>
                <button type="button" className="icon-button" aria-label="Close" onClick={closeExchangeModal} disabled={exchangeLoading}>×</button>
              </div>

              <form onSubmit={(e) => { e.preventDefault(); handleExchangeRoom(); }} noValidate>
                <div className="field-grid two" style={{ marginBottom: 16 }}>
                  <label>
                    <span className="field-label">New room <span className="required-mark">*</span></span>
                    {availableRoomsLoading ? (
                      <select disabled style={{ opacity: 0.6 }}>
                        <option value="">Loading...</option>
                      </select>
                    ) : availableRooms.length === 0 ? (
                      <select disabled>
                        <option value="">No available rooms in this branch</option>
                      </select>
                    ) : (
                      <select
                        value={exchangeModal.newRoomId || ''}
                        onChange={(e) => setExchangeModal({ ...exchangeModal, newRoomId: e.target.value })}
                        required
                      >
                        <option value="">Select a room</option>
                        {availableRooms.map((room) => (
                          <option key={room.room_id} value={room.room_id}>
                            {room.room_id} (Branch: {room.branch_id})
                          </option>
                        ))}
                      </select>
                    )}
                  </label>
                  <label>
                    <span className="field-label">Reason <span className="required-mark">*</span></span>
                    <select
                      value={exchangeModal.reason || ''}
                      onChange={(e) => setExchangeModal({ ...exchangeModal, reason: e.target.value })}
                      required
                    >
                      <option value="">Select reason</option>
                      <option value="guest_dislikes">Guest dislikes room</option>
                      <option value="noise">Noise issue</option>
                      <option value="ac_issue">AC not working</option>
                      <option value="maintenance">Maintenance issue</option>
                      <option value="upgrade">Upgrade</option>
                      <option value="downgrade">Downgrade</option>
                      <option value="other">Other</option>
                    </select>
                  </label>
                </div>

                <div className="field-grid two" style={{ marginBottom: 16 }}>
                  <label>
                    <span className="field-label">Note</span>
                    <textarea
                      value={exchangeModal.note || ''}
                      onChange={(e) => setExchangeModal({ ...exchangeModal, note: e.target.value })}
                      placeholder="Additional notes (optional)"
                      rows={2}
                    />
                  </label>
                  <label>
                    <span className="field-label">Rate difference (LKR)</span>
                    <input
                      type="number"
                      step="0.01"
                      value={exchangeModal.rateDifference || ''}
                      onChange={(e) => setExchangeModal({ ...exchangeModal, rateDifference: parseFloat(e.target.value) || 0 })}
                      placeholder="0.00"
                    />
                  </label>
                </div>

                {exchangeError && (
                  <p className="form-error" role="alert">{exchangeError}</p>
                )}

                <div className="modal-actions">
                  <button type="button" className="secondary-button" onClick={closeExchangeModal} disabled={exchangeLoading}>
                    Cancel
                  </button>
                  <button type="submit" className="primary-button" disabled={exchangeLoading || !exchangeModal?.newRoomId || !exchangeModal?.reason}>
                    {exchangeLoading ? 'Exchanging...' : 'Confirm exchange'}
                  </button>
                </div>
              </form>
            </section>
          </div>
        )}

        <ExchangedRoomCleanModal
          open={Boolean(exchangeCleanModal)}
          exchange={exchangeCleanModal}
          onClose={() => setExchangeCleanModal(null)}
          onResolved={async ({ action, roomId, cleanerName }) => {
            toast(
              action === 'clean'
                ? `Room ${roomId} marked Check Out and assigned to ${cleanerName || 'cleaning staff'}.`
                : `Room ${roomId} is Ready again.`,
              { tone: 'success' },
            )
            await Promise.all([loadBookings(), loadRoomChanges()])
          }}
        />
      </section>
    </div>
  )
}
