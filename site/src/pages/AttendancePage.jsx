import { useCallback, useEffect, useMemo, useState } from 'react'
import { db } from '../lib/db'
import { supabase } from '../lib/supabase'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import DateInput from '../components/ui/DateInput'
import DataTable from '../components/ui/DataTable'
import EmptyState from '../components/ui/EmptyState'
import PageHeader from '../components/ui/PageHeader'
import StatCard from '../components/ui/StatCard'
import StatusBadge from '../components/ui/StatusBadge'
import { downloadAttendanceWorkbook } from '../lib/excel'
import { formatDate, formatTime, friendlyError } from '../lib/format'

function toInputDate(date) {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function todayInput() {
  return toInputDate(new Date())
}

function monthStartInput() {
  const now = new Date()
  return toInputDate(new Date(now.getFullYear(), now.getMonth(), 1))
}

function roleLabel(role) {
  if (role === 'org_admin') return 'Org Admin'
  if (role === 'admin') return 'Admin'
  if (role === 'cleaner') return 'Cleaner'
  return role || '—'
}

function durationSeconds(record) {
  if (record.duration_seconds != null) return Number(record.duration_seconds) || 0
  if (record.check_in_at && !record.check_out_at) {
    const ms = Date.now() - new Date(record.check_in_at).getTime()
    return Number.isFinite(ms) && ms > 0 ? ms / 1000 : 0
  }
  return 0
}

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(seconds))
  const hours = Math.floor(total / 3600)
  const minutes = total % 60
  return `${hours}h ${String(minutes).padStart(2, '0')}m`
}

function recordStatus(record, todayStr) {
  if (record.check_out_at) return 'completed'
  if (record.work_date === todayStr) return 'working'
  return 'open_prev'
}

function statusBadgeStatus(status) {
  if (status === 'completed') return 'completed'
  if (status === 'working') return 'active'
  return 'overdue'
}

function statusBadgeLabel(status) {
  if (status === 'completed') return 'Completed'
  if (status === 'working') return 'Working'
  return 'Open'
}

function locationCell(lat, lng) {
  if (lat == null || lng == null) return 'No location'
  return (
    <a
      href={`https://maps.google.com/?q=${lat},${lng}`}
      target="_blank"
      rel="noopener noreferrer"
      className="text-button"
    >
      📍 View
    </a>
  )
}

export default function AttendancePage() {
  const { revision } = useDataRefresh()
  const [fromDate, setFromDate] = useState(monthStartInput())
  const [toDate, setToDate] = useState(todayInput())
  const [staffId, setStaffId] = useState('all')
  const [statusFilter, setStatusFilter] = useState('all')
  const [view, setView] = useState('detail')
  const [members, setMembers] = useState([])
  const [records, setRecords] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportFeedback, setExportFeedback] = useState('')

  const todayStr = todayInput()

  const loadMembers = useCallback(async () => {
    try {
      const orgDb = await db()
      const { data } = await orgDb
        .from('members')
        .select('id, full_name, role')
        .in('role', ['admin', 'cleaner'])
        .eq('is_active', true)
        .order('full_name')
      setMembers(data || [])
    } catch {
      /* member filter is optional */
    }
  }, [])

  const loadRecords = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const { data, error: rpcError } = await supabase.rpc('get_attendance', {
        p_from: fromDate || null,
        p_to: toDate || null,
        p_member_id: staffId === 'all' ? null : staffId,
      })
      if (rpcError) throw rpcError
      if (!data?.success) throw new Error(data?.error || 'Could not load attendance')
      setRecords(data.records || [])
    } catch (loadError) {
      setError(friendlyError(loadError))
      setRecords([])
    } finally {
      setLoading(false)
    }
  }, [fromDate, toDate, staffId])

  useEffect(() => {
    loadMembers()
  }, [loadMembers, revision])

  useEffect(() => {
    loadRecords()
  }, [loadRecords, revision])

  useEffect(() => {
    setExportFeedback('')
  }, [fromDate, toDate, staffId, statusFilter])

  const filtered = useMemo(
    () => records.filter((r) => statusFilter === 'all' || recordStatus(r, todayStr) === statusFilter),
    [records, statusFilter, todayStr],
  )

  const summary = useMemo(() => {
    let totalSeconds = 0
    const days = new Set()
    const staffToday = new Set()
    for (const r of filtered) {
      totalSeconds += durationSeconds(r)
      if (r.work_date) days.add(r.work_date)
      if (recordStatus(r, todayStr) === 'working') staffToday.add(r.member_id)
    }
    const daysWorked = days.size
    const totalHours = totalSeconds / 3600
    return {
      staffToday: staffToday.size,
      totalHours,
      daysWorked,
      avgHours: daysWorked ? totalHours / daysWorked : 0,
    }
  }, [filtered, todayStr])

  const perStaff = useMemo(() => {
    const map = new Map()
    for (const r of filtered) {
      const key = r.member_id
      const entry = map.get(key) || {
        member_id: key,
        name: r.full_name,
        role: r.role_name || r.role,
        days: new Set(),
        seconds: 0,
      }
      entry.seconds += durationSeconds(r)
      if (r.work_date) entry.days.add(r.work_date)
      map.set(key, entry)
    }
    return [...map.values()].map((entry) => ({
      ...entry,
      daysWorked: entry.days.size,
      totalHours: entry.seconds / 3600,
    }))
  }, [filtered])

  const detailColumns = useMemo(
    () => [
      { key: 'fullName', label: 'Staff Name', render: (r) => r.full_name || '—' },
      { key: 'role', label: 'Role', render: (r) => roleLabel(r.role_name || r.role) },
      { key: 'workDate', label: 'Date', render: (r) => (r.work_date ? formatDate(r.work_date) : '—') },
      { key: 'checkIn', label: 'Check-In', render: (r) => (r.check_in_at ? formatTime(r.check_in_at) : '—') },
      {
        key: 'checkOut',
        label: 'Check-Out',
        render: (r) => {
          if (r.check_out_at) return formatTime(r.check_out_at)
          if (recordStatus(r, todayStr) === 'open_prev') return `Open since ${formatDate(r.work_date)}`
          return '—'
        },
      },
      { key: 'duration', label: 'Duration', render: (r) => formatDuration(durationSeconds(r)) },
      { key: 'checkInLoc', label: 'Check-In location', render: (r) => locationCell(r.check_in_lat, r.check_in_lng) },
      { key: 'checkOutLoc', label: 'Check-Out location', render: (r) => locationCell(r.check_out_lat, r.check_out_lng) },
      { key: 'note', label: 'Note', render: (r) => r.check_out_note || r.check_in_note || '—' },
      {
        key: 'status',
        label: 'Status',
        render: (r) => {
          const status = recordStatus(r, todayStr)
          return <StatusBadge status={statusBadgeStatus(status)} label={statusBadgeLabel(status)} />
        },
      },
    ],
    [todayStr],
  )

  const summaryColumns = useMemo(
    () => [
      { key: 'name', label: 'Staff Name', render: (e) => e.name || '—' },
      { key: 'role', label: 'Role', render: (e) => roleLabel(e.role) },
      { key: 'days', label: 'Days Worked', render: (e) => e.daysWorked },
      { key: 'hours', label: 'Total Hours', render: (e) => `${e.totalHours.toFixed(1)}h` },
    ],
    [],
  )

  async function exportRows() {
    setExporting(true)
    setExportFeedback('')
    try {
      const rows = filtered.map((r) => {
        const status = recordStatus(r, todayStr)
        return {
          staffName: r.full_name || '',
          role: roleLabel(r.role_name || r.role),
          date: r.work_date ? formatDate(r.work_date) : '',
          checkIn: r.check_in_at ? new Date(r.check_in_at) : null,
          checkOut: r.check_out_at ? new Date(r.check_out_at) : null,
          duration: formatDuration(durationSeconds(r)),
          checkInLocation:
            r.check_in_lat != null && r.check_in_lng != null
              ? `https://maps.google.com/?q=${r.check_in_lat},${r.check_in_lng}`
              : '',
          checkOutLocation:
            r.check_out_lat != null && r.check_out_lng != null
              ? `https://maps.google.com/?q=${r.check_out_lat},${r.check_out_lng}`
              : '',
          note: r.check_out_note || r.check_in_note || '',
          status:
            status === 'open_prev' ? `Open since ${formatDate(r.work_date)}` : statusBadgeLabel(status),
        }
      })
      await downloadAttendanceWorkbook(rows)
      setExportFeedback(`Exported ${rows.length} ${rows.length === 1 ? 'record' : 'records'}.`)
    } catch (exportError) {
      setExportFeedback(friendlyError(exportError))
    } finally {
      setExporting(false)
    }
  }

  const invalidDateRange = Boolean(fromDate && toDate && fromDate > toDate)

  return (
    <section className="content-page">
      <PageHeader
        eyebrow="Operations"
        title="Attendance"
        subtitle="Staff check-in and check-out records, hours worked, and locations."
      />

      <div className="bookings-toolbar">
        <label>
          <span>From</span>
          <DateInput value={fromDate} onChange={setFromDate} />
        </label>
        <label>
          <span>To</span>
          <DateInput value={toDate} onChange={setToDate} />
        </label>
        <label>
          <span>Staff</span>
          <select value={staffId} onChange={(e) => setStaffId(e.target.value)}>
            <option value="all">All staff</option>
            {members.map((m) => (
              <option key={m.id} value={m.id}>
                {m.full_name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Status</span>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All</option>
            <option value="working">Working</option>
            <option value="completed">Completed</option>
            <option value="open_prev">Open since previous day</option>
          </select>
        </label>
        <label>
          <span>View</span>
          <select value={view} onChange={(e) => setView(e.target.value)}>
            <option value="detail">Detailed</option>
            <option value="summary">Per-staff summary</option>
          </select>
        </label>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 12,
          marginBottom: 16,
        }}
      >
        <StatCard label="Staff checked in today" value={summary.staffToday} tone="primary" />
        <StatCard label="Total hours in range" value={Number(summary.totalHours.toFixed(1))} tone="info" />
        <StatCard label="Days worked" value={summary.daysWorked} tone="success" />
        <StatCard label="Average hours per day" value={Number(summary.avgHours.toFixed(1))} tone="warning" />
      </div>

      {invalidDateRange ? (
        <EmptyState
          tone="error"
          title="Invalid date range"
          description="The From date must be on or before the To date."
        />
      ) : (
        <div className="bookings-export-row">
          <p>
            {filtered.length} {filtered.length === 1 ? 'record' : 'records'}
          </p>
          <button
            type="button"
            className="primary-button"
            onClick={exportRows}
            disabled={loading || Boolean(error) || exporting || !filtered.length}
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

      {loading ? (
        <p className="page-subtitle bookings-loading" role="status">
          Loading attendance...
        </p>
      ) : error ? (
        <EmptyState
          tone="error"
          title="Could not load attendance"
          description={error}
          action={
            <button type="button" className="secondary-button" onClick={loadRecords}>
              Retry
            </button>
          }
        />
      ) : view === 'summary' ? (
        <DataTable
          columns={summaryColumns}
          rows={perStaff}
          rowKey={(row) => String(row.member_id)}
          emptyTitle="No attendance records for this range."
        />
      ) : (
        <DataTable
          columns={detailColumns}
          rows={filtered}
          rowKey={(row) => String(row.id)}
          emptyTitle="No attendance records for this range."
        />
      )}
    </section>
  )
}