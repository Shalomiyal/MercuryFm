import { useCallback, useEffect, useMemo, useState } from 'react'
import { db } from '../lib/db'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { usePagination } from '../hooks/usePagination'
import CleanerMediaPreview from '../components/ui/CleanerMediaPreview'
import LoadMoreButton from '../components/ui/LoadMoreButton'
import PageHeader from '../components/ui/PageHeader'
import StatCard from '../components/ui/StatCard'
import StatusBadge from '../components/ui/StatusBadge'
import { downloadTaskTrackingWorkbook } from '../lib/excel'
import { formatDateTime, friendlyError } from '../lib/format'
import { filterTasksBySearch } from '../lib/taskTracking'

const TASKS_PAGE_SIZE = 250

function today() {
  return new Date().toISOString().slice(0, 10)
}

function isSchemaError(error) {
  const message = String(error?.message || '').toLowerCase()
  return (
    message.includes('start_by') ||
    message.includes('branch_id') ||
    message.includes('room_id') ||
    message.includes('daily_task_field_values')
  )
}

async function fetchTasks(orgDb, fromDate, toDate, staffId, select) {
  const tasks = []

  for (let offset = 0; ; offset += TASKS_PAGE_SIZE) {
    let query = orgDb
      .from('daily_tasks')
      .select(select)
      .order('id', { ascending: false })
      .range(offset, offset + TASKS_PAGE_SIZE - 1)

    if (fromDate) query = query.gte('daily_assignments.work_date', fromDate)
    if (toDate) query = query.lte('daily_assignments.work_date', toDate)
    if (staffId !== 'all') query = query.eq('daily_assignments.cleaner_id', staffId)

    const result = await query
    if (result.error) return result

    tasks.push(...(result.data || []))
    if ((result.data || []).length < TASKS_PAGE_SIZE) {
      return { data: tasks, error: null }
    }
  }
}

const DETAILED_ASSIGNMENTS_SELECT = `
  id,
  task_name,
  start_by,
  finish_by,
  branch_id,
  room_id,
  daily_assignments!inner(id, work_date, cleaner_id),
  daily_task_field_values(id, field_name, field_value, sort_order),
  task_runs(
    id,
    run_date,
    cleaner_id,
    started_at,
    start_photo_id,
    finished_at,
    finish_video_id,
    state,
    start_photo:media!start_photo_id(storage_path, thumb_path),
    finish_video:media!finish_video_id(storage_path, thumb_path)
  )
`

const BASIC_ASSIGNMENTS_SELECT = `
  id,
  task_name,
  finish_by,
  daily_assignments!inner(id, work_date, cleaner_id),
  task_runs(
    id,
    run_date,
    cleaner_id,
    started_at,
    start_photo_id,
    finished_at,
    finish_video_id,
    state,
    start_photo:media!start_photo_id(storage_path, thumb_path),
    finish_video:media!finish_video_id(storage_path, thumb_path)
  )
`

function getTaskRun(task, cleanerId) {
  const runs = Array.isArray(task.task_runs)
    ? task.task_runs
    : task.task_runs
      ? [task.task_runs]
      : []
  return runs.find((run) => String(run.cleaner_id) === String(cleanerId)) || null
}

export default function TaskTrackingPage() {
  const { revision } = useDataRefresh()
  const [fromDate, setFromDate] = useState(today())
  const [toDate, setToDate] = useState(today())
  const [selectedStaffId, setSelectedStaffId] = useState('all')
  const [search, setSearch] = useState('')
  const [staff, setStaff] = useState([])
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [exporting, setExporting] = useState(false)
  const [exportFeedback, setExportFeedback] = useState('')

  const loadTasks = useCallback(async () => {
    if (fromDate && toDate && fromDate > toDate) {
      setTasks([])
      setError('The From date must be on or before the To date.')
      setLoading(false)
      return
    }

    setLoading(true)
    setError('')

    try {
      const orgDb = await db()
      const [staffResult, taskResult] = await Promise.all([
        orgDb.from('members').select('id, full_name').eq('role', 'cleaner').order('full_name'),
        fetchTasks(orgDb, fromDate, toDate, selectedStaffId, DETAILED_ASSIGNMENTS_SELECT),
      ])

      let tasksResult = taskResult
      if (tasksResult.error && isSchemaError(tasksResult.error)) {
        tasksResult = await fetchTasks(
          orgDb,
          fromDate,
          toDate,
          selectedStaffId,
          BASIC_ASSIGNMENTS_SELECT,
        )
      }

      if (staffResult.error) throw staffResult.error
      if (tasksResult.error) throw tasksResult.error

      const staffRows = staffResult.data || []
      const staffById = new Map(staffRows.map((member) => [String(member.id), member.full_name]))
      const taskRows = (tasksResult.data || []).map((task) => {
        const assignment = Array.isArray(task.daily_assignments)
          ? task.daily_assignments[0]
          : task.daily_assignments
        const fields = [...(task.daily_task_field_values || [])].sort(
          (left, right) => (left.sort_order || 0) - (right.sort_order || 0),
        )
        const branchField = fields.find((field) => field.field_name === '__branch__')
        const roomField = fields.find((field) => field.field_name === '__room__')
        const run = getTaskRun(task, assignment.cleaner_id)

        return {
          ...task,
          assignmentId: assignment.id,
          workDate: assignment.work_date,
          staffName: staffById.get(String(assignment.cleaner_id)) || 'Unknown staff member',
          run,
          branch: task.branch_id || branchField?.field_value || '',
          room: task.room_id || roomField?.field_value || '',
          fields: fields.filter(
            (field) => field.field_name !== '__branch__' && field.field_name !== '__room__',
          ),
        }
      })

      taskRows.sort((left, right) =>
        String(right.workDate || '').localeCompare(String(left.workDate || '')) ||
        String(left.start_by || '99:99').localeCompare(String(right.start_by || '99:99')) ||
        String(left.finish_by || '').localeCompare(String(right.finish_by || '')),
      )

      setStaff(staffRows)
      setTasks(taskRows)
    } catch (loadError) {
      setError(friendlyError(loadError))
      setTasks([])
    } finally {
      setLoading(false)
    }
  }, [fromDate, selectedStaffId, toDate])

  useEffect(() => {
    loadTasks()
  }, [loadTasks, revision])

  useEffect(() => {
    setExportFeedback('')
  }, [fromDate, search, selectedStaffId, toDate])

  const filteredTasks = useMemo(() => filterTasksBySearch(tasks, search), [tasks, search])

  const taskPagination = usePagination(filteredTasks.length, 12, 12)
  const completedCount = filteredTasks.filter((task) => task.run?.state === 'completed').length
  const inProgressCount = filteredTasks.filter((task) => task.run && task.run.state !== 'completed').length
  const notStartedCount = filteredTasks.length - completedCount - inProgressCount
  const dateRangeDescription = fromDate && toDate
    ? `from ${fromDate} to ${toDate}`
    : fromDate
      ? `from ${fromDate} onward`
      : toDate
        ? `through ${toDate}`
        : 'across all dates'

  async function exportTasks() {
    setExporting(true)
    setExportFeedback('')
    try {
      await downloadTaskTrackingWorkbook(filteredTasks)
      setExportFeedback(
        `Exported ${filteredTasks.length} ${filteredTasks.length === 1 ? 'task' : 'tasks'} matching the selected filters.`,
      )
    } catch (exportError) {
      setExportFeedback(friendlyError(exportError))
    } finally {
      setExporting(false)
    }
  }

  return (
    <section className="content-page task-tracking-page">
      <PageHeader
        eyebrow="Operations"
        title="Task Tracking"
        subtitle="Track every assigned task, including tasks without a room, with completion status and submitted photos or videos."
        actions={
          <div className="task-tracking-filters">
            <label>
              Staff member
              <select
                aria-label="Filter by staff member"
                value={selectedStaffId}
                onChange={(event) => setSelectedStaffId(event.target.value)}
              >
                <option value="all">All staff</option>
                {staff.map((member) => (
                  <option key={member.id} value={member.id}>{member.full_name}</option>
                ))}
              </select>
            </label>
            <label>
              From
              <input
                type="date"
                aria-label="Filter from date"
                value={fromDate}
                onChange={(event) => setFromDate(event.target.value)}
              />
            </label>
            <label>
              To
              <input
                type="date"
                aria-label="Filter to date"
                value={toDate}
                onChange={(event) => setToDate(event.target.value)}
              />
            </label>
            <label>
              Search tasks
              <input
                type="search"
                aria-label="Search tasks"
                placeholder="Search task name..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
          </div>
        }
      />

      <div className="task-tracking-export-row">
        <p>
          {filteredTasks.length
            ? `${filteredTasks.length} ${filteredTasks.length === 1 ? 'task matches' : 'tasks match'} the current filters`
            : 'No tasks match the selected filters'}
        </p>
        <button
          type="button"
          className="primary-button"
          onClick={exportTasks}
          disabled={loading || Boolean(error) || exporting || !filteredTasks.length}
        >
          {exporting ? 'Preparing Excel...' : 'Export to Excel'}
        </button>
      </div>
      {exportFeedback ? (
        <p
          className={`task-tracking-export-feedback ${exportFeedback.startsWith('Exported ') ? 'is-success' : 'is-error'}`}
          role={exportFeedback.startsWith('Exported ') ? 'status' : 'alert'}
        >
          {exportFeedback}
        </p>
      ) : null}

      <div className="wt-kpi-grid task-tracking-stats">
        <StatCard label="Assigned tasks" value={filteredTasks.length} sublabel="Matching selected filters" tone="primary" />
        <StatCard label="Completed" value={completedCount} sublabel="Tasks finished" tone="success" />
        <StatCard label="In progress" value={inProgressCount} sublabel="Tasks started" tone="info" />
        <StatCard label="Not started" value={notStartedCount} sublabel="Awaiting start" tone="warning" />
      </div>

      {loading ? (
        <div className="page-state-inline">Loading task records...</div>
      ) : error ? (
        <div className="empty-state error" role="alert">
          <p>{error}</p>
          <button type="button" className="secondary-button" onClick={loadTasks}>Retry</button>
        </div>
      ) : filteredTasks.length === 0 ? (
        <div className="empty-state">
          <p>
            {tasks.length === 0
              ? `No tasks found ${dateRangeDescription}.`
              : `No tasks match "${search.trim()}".`}
          </p>
        </div>
      ) : (
        <>
          <div className="task-tracking-grid">
            {taskPagination.visible(filteredTasks).map((task) => {
              const status = !task.run
                ? 'not_started'
                : task.run.state === 'completed'
                  ? 'completed'
                  : 'in_progress'

              return (
                <article className="task-tracking-card" key={`${task.assignmentId}:${task.id}`}>
                  <div className="task-tracking-heading">
                    <div className="task-tracking-title">
                      <p className="eyebrow">
                        {task.start_by
                          ? `${task.start_by} – ${task.finish_by || 'No due time'}`
                          : task.finish_by
                            ? `Due ${task.finish_by}`
                            : 'No schedule set'}
                      </p>
                      <h3>{task.task_name}</h3>
                    </div>
                    <StatusBadge
                      status={status}
                      label={status === 'not_started' ? 'Not started' : status === 'completed' ? 'Completed' : 'In progress'}
                    />
                  </div>

                  <div className="task-tracking-detail-grid">
                    <div><span>Staff</span><strong>{task.staffName}</strong></div>
                    <div><span>Work date</span><strong>{task.workDate || 'Not set'}</strong></div>
                    <div><span>Branch</span><strong>{task.branch || 'No branch assigned'}</strong></div>
                    <div><span>Room</span><strong>{task.room || 'No room assigned'}</strong></div>
                  </div>

                  {(task.run?.started_at || task.run?.finished_at) ? (
                    <div className="task-tracking-times">
                      {task.run.started_at ? <p>Started: {formatDateTime(task.run.started_at)}</p> : null}
                      {task.run.finished_at ? <p>Finished: {formatDateTime(task.run.finished_at)}</p> : null}
                    </div>
                  ) : null}

                  {task.fields.length > 0 ? (
                    <dl className="task-tracking-fields">
                      {task.fields.map((field) => (
                        <div key={field.id}>
                          <dt>{field.field_name}</dt>
                          <dd>{field.field_value || '—'}</dd>
                        </div>
                      ))}
                    </dl>
                  ) : null}

                  <div className="task-tracking-media">
                    {task.run?.start_photo_id ? (
                      <CleanerMediaPreview
                        mediaId={task.run.start_photo_id}
                        storagePath={task.run.start_photo?.storage_path}
                        thumbPath={task.run.start_photo?.thumb_path}
                        kind="photo"
                        label="Start photo"
                      />
                    ) : null}
                    {task.run?.finish_video_id ? (
                      <CleanerMediaPreview
                        mediaId={task.run.finish_video_id}
                        storagePath={task.run.finish_video?.storage_path}
                        thumbPath={task.run.finish_video?.thumb_path}
                        kind="video"
                        label="Finish video"
                      />
                    ) : null}
                    {!task.run?.start_photo_id && !task.run?.finish_video_id ? (
                      <p className="task-tracking-no-media">No task photos or videos uploaded.</p>
                    ) : null}
                  </div>
                </article>
              )
            })}
          </div>
          <LoadMoreButton remaining={taskPagination.remaining} onClick={taskPagination.showMore} />
        </>
      )}
    </section>
  )
}
