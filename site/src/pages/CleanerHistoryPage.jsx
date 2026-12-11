import { useEffect, useMemo, useState } from 'react'
import { supabase } from '../lib/supabase'
import { db } from '../lib/db'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { usePagination } from '../hooks/usePagination'
import CleanerMediaPreview from '../components/ui/CleanerMediaPreview'
import DateInput from '../components/ui/DateInput'
import LoadMoreButton from '../components/ui/LoadMoreButton'
import PageHeader from '../components/ui/PageHeader'
import StatusBadge from '../components/ui/StatusBadge'
import { formatDateTime, friendlyError } from '../lib/format'
import TaskResetModal from '../components/TaskResetModal'
import { useToast } from '../components/ui/ToastProvider'

function today() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function localDayBounds(dateStr) {
  const [y, m, d] = String(dateStr).split('-').map(Number)
  if (!y || !m || !d) return null
  const start = new Date(y, m - 1, d, 0, 0, 0, 0)
  const end = new Date(y, m - 1, d, 23, 59, 59, 999)
  return { startIso: start.toISOString(), endIso: end.toISOString() }
}

function shiftDate(dateStr, days) {
  const [y, m, d] = String(dateStr).split('-').map(Number)
  if (!y || !m || !d) return ''
  const value = new Date(y, m - 1, d, 12, 0, 0, 0)
  value.setDate(value.getDate() + days)
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}

function formatAssignedDate(workDate) {
  if (!workDate) return ''
  const [y, m, d] = String(workDate).split('-').map(Number)
  if (!y || !m || !d) return workDate
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' }).format(
    new Date(y, m - 1, d),
  )
}

export default function CleanerHistoryPage() {
  const { toast } = useToast()
  const { revision } = useDataRefresh()
  const [date, setDate] = useState(today())
  const [search, setSearch] = useState('')
  const [tasks, setTasks] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [resetTask, setResetTask] = useState(null)

  async function loadHistory() {
    setLoading(true)
    setError('')
    const { data: sessionData } = await supabase.auth.getSession()
    const cleanerId = sessionData.session?.user.id
    if (!cleanerId) {
      setError('Could not identify the signed-in cleaner.')
      setLoading(false)
      return
    }
    const bounds = localDayBounds(date)
    if (!bounds) {
      setTasks([])
      setLoading(false)
      return
    }
    let orgDb
    try {
      orgDb = await db()
    } catch (tenantError) {
      setError(tenantError.message)
      setLoading(false)
      return
    }
    const expiredWorkDate = shiftDate(date, -3)
    const [completedResult, expiredResult] = await Promise.all([
      orgDb
        .from('task_runs')
        .select(
          'id, run_date, cleaner_id, started_at, start_photo_id, finished_at, finish_video_id, state, daily_tasks(id, task_name, start_by, finish_by, daily_assignments(work_date)), start_photo:media!start_photo_id(storage_path, thumb_path), finish_video:media!finish_video_id(storage_path, thumb_path)',
        )
        .eq('cleaner_id', cleanerId)
        .eq('state', 'completed')
        .gte('finished_at', bounds.startIso)
        .lte('finished_at', bounds.endIso)
        .order('finished_at', { ascending: false }),
      orgDb
        .from('daily_assignments')
        .select('id, work_date, daily_tasks(id, task_name, start_by, finish_by, task_runs(id, cleaner_id, started_at, start_photo_id, finished_at, finish_video_id, state, start_photo:media!start_photo_id(storage_path, thumb_path), finish_video:media!finish_video_id(storage_path, thumb_path)))')
        .eq('cleaner_id', cleanerId)
        .eq('work_date', expiredWorkDate),
    ])

    const data = completedResult.data
    const loadError = completedResult.error || expiredResult.error

    if (loadError) {
      setError(friendlyError(loadError))
      setTasks([])
    } else {
      const normalized = (data || []).map((run) => {
        const task = Array.isArray(run.daily_tasks) ? run.daily_tasks[0] : run.daily_tasks
        const assignment = Array.isArray(task?.daily_assignments)
          ? task.daily_assignments[0]
          : task?.daily_assignments
        return {
          id: run.id,
          task_id: task?.id || run.id,
          task_name: task?.task_name || 'Task',
          finish_by: task?.finish_by || '',
          workDate: assignment?.work_date || '',
          run,
        }
      })
      const expired = (expiredResult.data || []).flatMap((assignment) =>
        (assignment.daily_tasks || [])
          .filter((task) => {
            const run = Array.isArray(task.task_runs) ? task.task_runs[0] : task.task_runs
            return run?.state !== 'completed'
          })
          .map((task) => ({
            id: `expired-${task.id}`,
            task_id: task.id,
            task_name: task.task_name || 'Task',
            finish_by: task.finish_by || '',
            workDate: assignment.work_date || '',
            run: Array.isArray(task.task_runs) ? task.task_runs[0] : task.task_runs,
            historyStatus: 'not_finished',
          })),
      )
      setTasks([...normalized.map((task) => ({ ...task, historyStatus: 'completed' })), ...expired])
    }
    setLoading(false)
  }

  useEffect(() => {
    loadHistory()
  }, [date, revision])

  const visibleTasks = useMemo(() => {
    const term = search.trim().toLowerCase()
    if (!term) return tasks
    return tasks.filter((task) => String(task.task_name || '').toLowerCase().includes(term))
  }, [tasks, search])

  const taskPagination = usePagination(visibleTasks.length, 12, 12)

  return (
    <section className="content-page cleaner-page">
      <PageHeader
        eyebrow="Work log"
        title="Activity History"
        subtitle="Review completed tasks and work that expired unfinished after three days."
        actions={
          <>
            <label className="search-field">
              <span className="sr-only">Search task name</span>
              <input
                type="search"
                placeholder="Search task name..."
                value={search}
                onChange={(event) => setSearch(event.target.value)}
              />
            </label>
            <label className="branch-filter">
              <span>Date</span>
              <DateInput value={date} onChange={setDate} />
            </label>
          </>
        }
      />
      {loading ? (
        <div className="page-state-inline">Loading history...</div>
      ) : error ? (
        <div className="empty-state error" role="alert"><p>{error}</p><button type="button" className="secondary-button" onClick={loadHistory}>Retry</button></div>
      ) : tasks.length === 0 ? (
        <div className="empty-state"><p>No completed or expired tasks for this date.</p></div>
      ) : visibleTasks.length === 0 ? (
        <div className="empty-state"><p>No tasks match &ldquo;{search.trim()}&rdquo;.</p></div>
      ) : (
        <div className="cleaner-task-grid">
          {taskPagination.visible(visibleTasks).map((task) => {
            const { run } = task
            const assignedLabel = formatAssignedDate(task.workDate)
            return (
              <article className="cleaner-task-card" key={task.id}>
                <div className="cleaner-task-heading">
                  <div>
                    <p className="eyebrow">
                      {task.finish_by ? `Finish by ${task.finish_by}` : 'Completed task'}
                      {assignedLabel ? ` · Assigned ${assignedLabel}` : ''}
                    </p>
                    <h3>{task.task_name}</h3>
                  </div>
                  <StatusBadge
                    status={task.historyStatus === 'not_finished' ? 'check_out' : 'completed'}
                    label={task.historyStatus === 'not_finished' ? 'Not finished' : 'Completed'}
                  />
                </div>
                {run?.started_at && <p className="task-meta">Started: {formatDateTime(run.started_at)}</p>}
                {run?.finished_at && <p className="task-meta">Finished: {formatDateTime(run.finished_at)}</p>}
                {task.historyStatus === 'not_finished' && (
                  <p className="task-meta">Expired unfinished three days after assignment.</p>
                )}
                {task.historyStatus === 'completed' && (
                  <div className="card-actions">
                    <button type="button" className="secondary-button" onClick={() => setResetTask(task)}>Reset</button>
                  </div>
                )}
                {(run?.start_photo_id || run?.finish_video_id) && (
                  <div className="cleaner-media-grid">
                    {run?.start_photo_id && (
                      <CleanerMediaPreview
                        mediaId={run.start_photo_id}
                        storagePath={run.start_photo?.storage_path}
                        thumbPath={run.start_photo?.thumb_path}
                        kind="photo"
                        label="Start photo"
                        timestamp={run.started_at}
                      />
                    )}
                    {run?.finish_video_id && (
                      <CleanerMediaPreview
                        mediaId={run.finish_video_id}
                        storagePath={run.finish_video?.storage_path}
                        thumbPath={run.finish_video?.thumb_path}
                        kind="video"
                        label="Finish video"
                        timestamp={run.finished_at}
                      />
                    )}
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
      <LoadMoreButton
        remaining={taskPagination.remaining}
        onClick={taskPagination.showMore}
      />
      <TaskResetModal
        task={resetTask}
        currentState="completed"
        onClose={() => setResetTask(null)}
        onReset={async () => {
          toast('Task returned to In progress.', { tone: 'success' })
          await loadHistory()
        }}
      />
    </section>
  )
}
