import { useEffect, useMemo, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { db } from '../lib/db'
import { supabase } from '../lib/supabase'
import { useDataRefresh } from '../contexts/DataRefreshContext'
import { useConfirm } from '../components/ui/ConfirmProvider'
import DataTable from '../components/ui/DataTable'
import DateInput from '../components/ui/DateInput'
import './DailyTasksPage.css'
import StatusBadge from '../components/ui/StatusBadge'
import TaskDetailsDrawer from '../components/ui/TaskDetailsDrawer'
import TimeField from '../components/ui/TimeField'
import TemplatesManager from '../components/tasks/TemplatesManager'
import { formatDate } from '../lib/format'

function today() {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function yesterday() {
  const now = new Date()
  now.setDate(now.getDate() - 1)
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

function isTaskOverdue(task, workDateStr, now = new Date()) {
  if (!workDateStr || task?.isCompleted) return false
  const todayStr = today()
  const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
  const finishBy = String(task.finish_by || '').slice(0, 5)
  const startBy = String(task.start_by || '').slice(0, 5)
  const isOvernight = Boolean(startBy && finishBy && startBy > finishBy)

  if (workDateStr < todayStr) {
    if (isOvernight && workDateStr === yesterday()) {
      return Boolean(finishBy && nowHHMM > finishBy)
    }
    return true
  }
  if (workDateStr === todayStr && finishBy && !isOvernight) {
    return nowHHMM > finishBy
  }
  return false
}

function isSchemaError(error) {
  const message = String(error?.message || '').toLowerCase()
  return message.includes('start_by') || message.includes('daily_task_field_values')
}

function sortFields(fields = []) {
  return [...fields].sort((left, right) => (left.sort_order || 0) - (right.sort_order || 0))
}

function sortTasks(tasks = []) {
  return [...tasks].sort((left, right) => {
    const startLeft = left.start_by || '99:99'
    const startRight = right.start_by || '99:99'
    return startLeft.localeCompare(startRight) || String(left.finish_by).localeCompare(right.finish_by)
  })
}

function emptyDraft() {
  return {
    task_name: '',
    start_by: '',
    finish_by: '',
    branch_id: '',
    room_id: '',
    fields: [],
  }
}

export default function DailyTasksPage() {
  const [searchParams, setSearchParams] = useSearchParams()
  const activeView = searchParams.get('view') === 'templates' ? 'templates' : 'assign'
  const { revision } = useDataRefresh()
  const confirm = useConfirm()
  const [assignments, setAssignments] = useState([])
  const [templates, setTemplates] = useState([])
  const [branches, setBranches] = useState([])
  const [rooms, setRooms] = useState([])
  const [cleaners, setCleaners] = useState([])
  const [tasks, setTasks] = useState([])
  const [selectedAssignment, setSelectedAssignment] = useState(null)
  const [workDate, setWorkDate] = useState(today())
  const [finishDate, setFinishDate] = useState(today())
  const [workDateValid, setWorkDateValid] = useState(true)
  const [finishDateValid, setFinishDateValid] = useState(true)
  const [templateId, setTemplateId] = useState('')
  const [cleanerId, setCleanerId] = useState('')
  const [assignmentSearch, setAssignmentSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [locationLookupError, setLocationLookupError] = useState('')
  const [saving, setSaving] = useState(false)
  const [removingAssignmentId, setRemovingAssignmentId] = useState(null)
  const cleanerById = useMemo(
    () => Object.fromEntries((cleaners || []).map((c) => [c.id, c.full_name])),
    [cleaners],
  )
  const templateById = useMemo(
    () => Object.fromEntries((templates || []).map((t) => [String(t.id), t.name])),
    [templates],
  )
  const [taskDraft, setTaskDraft] = useState(null)
  const [drawerTask, setDrawerTask] = useState(null)
  const [taskViewMode, setTaskViewMode] = useState('cards')
  const [formError, setFormError] = useState('')
  const [schemaReady, setSchemaReady] = useState(true)

  const [creating, setCreating] = useState(false)
  const [filter, setFilter] = useState('All')
  const [opening, setOpening] = useState(false)
  const request = useRef(0)
  const lookup = useRef(0)
  const term = assignmentSearch.trim().toLowerCase()
  const rows = assignments.map((assignment) => {
    const name = cleanerById[assignment.cleaner_id] || 'Cleaner'
    const template = templateById[assignment.template_id] || 'Daily assignment'
    const items = (assignment.daily_tasks || []).map((task) => {
      const done = [task.task_runs].flat().some(run => run?.state === 'completed')
      return { ...task, done, late: !done && isTaskOverdue(task, assignment.work_date) }
    })
    const remaining = items.filter(item => !item.done).length
    const late = items.filter(item => item.late).length
    const status = late ? 'Overdue' : remaining || !items.length ? 'Open' : 'Done'
    return { assignment, name, template, items, remaining, late, status }
  })
  const matches = rows.filter(({ name, template, items }) =>
    [name, template, ...items.flatMap(t => [t.task_name, t.branch_id, t.room_id])]
      .join(' ').toLowerCase().includes(term))
  const visibleAssignments = matches.filter(row => filter === 'All' || row.status === filter)
  const dailyTasks = rows.flatMap(row => row.items)
  const overview = visibleAssignments.flatMap(({ assignment, name, template, items }) =>
    items.filter(t => [name, template, t.task_name, t.room_id, t.branch_id].join(' ').toLowerCase().includes(term))
      .map(item => ({ assignment, name, item })))
    .sort((a, b) => Number(a.item.done) - Number(b.item.done) || Number(b.item.late) - Number(a.item.late) ||
      String(a.item.finish_by).localeCompare(String(b.item.finish_by)))

  const layout = useRef(null)
  function chooseAssignment(assignment) {
    openTasks(assignment)
    if (layout.current?.getBoundingClientRect().top < 0) {
      layout.current.scrollIntoView({ block: 'start' })
    }
  }

  function showList() {
    request.current++
    setOpening(false)
    setSelectedAssignment(null)
    setTasks([])
  }

  function changeDate(value) {
    showList()
    setWorkDate(value)
    if (!creating || finishDate === workDate || finishDate < value) setFinishDate(value)
  }

  async function loadLookups() {
    const version = ++lookup.current
    setLoading(true)
    setError('')
    let orgDb
    try {
      orgDb = await db()
    } catch (tenantError) {
      if (version !== lookup.current) return
      setError(tenantError.message)
      setLoading(false)
      return
    }
    let [templateResult, cleanerResult, assignmentResult, branchResult, roomResult] = await Promise.all([
      orgDb.from('task_templates').select('id, name').order('name'),
      orgDb.from('members').select('id, full_name').eq('role', 'cleaner').eq('is_active', true).order('full_name'),
      workDate
        ? orgDb
            .from('daily_assignments')
            .select('id, work_date, template_id, cleaner_id, daily_tasks(task_name, branch_id, room_id, start_by, finish_by, task_runs(state))')
            .eq('work_date', workDate)
            .order('id')
        : Promise.resolve({ data: [], error: null }),
      orgDb.from('branches').select('branch_id').order('branch_id'),
      orgDb.from('rooms').select('room_id, branch_id').order('branch_id').order('room_id'),
    ])
    if (assignmentResult.error && isSchemaError(assignmentResult.error)) {
      assignmentResult = await orgDb.from('daily_assignments')
        .select('id, work_date, template_id, cleaner_id, daily_tasks(task_name, finish_by)')
        .eq('work_date', workDate).order('id')
    }
    if (version !== lookup.current) return
    const locationErrors = [branchResult.error, roomResult.error].filter(Boolean)
    setLocationLookupError(locationErrors.map((lookupError) => lookupError.message).join('; '))
    setBranches(branchResult.error ? [] : branchResult.data || [])
    setRooms(roomResult.error ? [] : roomResult.data || [])
    if (templateResult.error || cleanerResult.error || assignmentResult.error) {
      setError(
        templateResult.error?.message ||
        cleanerResult.error?.message ||
        assignmentResult.error?.message,
      )
    } else {
      setTemplates(templateResult.data || [])
      setCleaners(cleanerResult.data || [])
      setAssignments(assignmentResult.data || [])
      showList()
    }
    setLoading(false)
  }

  useEffect(() => {
    loadLookups()
  }, [workDate, revision])

  async function openTasks(assignment) {
    const version = ++request.current
    setCreating(false)
    setOpening(true)
    setTasks([])
    setSelectedAssignment(assignment)
    setError('')
    let orgDb
    try {
      orgDb = await db()
    } catch (err) {
      if (version === request.current) {
        setOpening(false)
        setError(err.message)
      }
      return
    }
    let result = await orgDb
      .from('daily_tasks')
      .select('id, task_name, start_by, finish_by, branch_id, room_id, daily_task_field_values(id, field_name, field_value, sort_order), task_runs(state)')
      .eq('assignment_id', assignment.id)
      .order('start_by', { ascending: true, nullsFirst: false })
      .order('finish_by')
    if (result.error && isSchemaError(result.error)) {
      setSchemaReady(false)
      result = await orgDb
        .from('daily_tasks')
        .select('id, task_name, finish_by')
        .eq('assignment_id', assignment.id)
        .order('finish_by')
    } else {
      setSchemaReady(true)
    }
    if (version !== request.current) return
    setOpening(false)
    if (result.error) {
      setError(result.error.message)
      setTasks([])
      return
    }
    setAssignments(previous => previous.map(row => row.id === assignment.id
      ? { ...row, daily_tasks: result.data || [] } : row))
    setTasks(
      sortTasks(
        (result.data || []).map((task) => {
          const runs = Array.isArray(task.task_runs)
            ? task.task_runs
            : task.task_runs
              ? [task.task_runs]
              : []
          const allFields = sortFields(task.daily_task_field_values || [])
          // Extract reserved branch/room fields — show as task details, not custom fields
          const branch = allFields.find((f) => f.field_name === '__branch__')?.field_value || task.branch_id || ''
          const room   = allFields.find((f) => f.field_name === '__room__')?.field_value   || task.room_id   || ''
          const isCompleted = runs.some((run) => run.state === 'completed')
          return {
            ...task,
            branch,
            room,
            isCompleted,
            isOverdue: !isCompleted && isTaskOverdue(task, assignment.work_date),
            fields: allFields.filter((f) => f.field_name !== '__branch__' && f.field_name !== '__room__' && f.field_name !== '__checkout__'),
          }
        }),
      ),
    )
  }

  async function findAssignment(orgDb, template) {
    return orgDb
      .from('daily_assignments')
      .select('id, work_date, template_id, cleaner_id')
      .eq('work_date', workDate)
      .eq('cleaner_id', cleanerId)
      .eq('template_id', template)
      .order('id')
      .limit(1)
      .maybeSingle()
  }

  function isDuplicate(error) {
    return error?.code === '23505' || /duplicate key|unique constraint/i.test(String(error?.message || ''))
  }

  function isMissingRpc(error) {
    const message = String(error?.message || '')
    return error?.code === 'PGRST202' ||
      (message.includes('assign_template_tasks') && /not found|does not exist|schema cache/i.test(message))
  }

  function isPermissionDenied(error) {
    const message = String(error?.message || '')
    return error?.code === '42501' || /permission denied/i.test(message)
  }

  async function assignTemplate(event) {
    event.preventDefault()
    setFormError('')
    if (!workDateValid || !finishDateValid) {
      setFormError('Enter valid dates in DD/MM/YYYY format.')
      return
    }
    if (!workDate || !finishDate || !templateId || !cleanerId) {
      setFormError('Choose a date, template, and cleaner.')
      return
    }
    if (finishDate < workDate) {
      setFormError('Finish date cannot be before start date.')
      return
    }
    setSaving(true)

    // Build list of dates in range
    const dates = []
    const cursor = new Date(workDate)
    const end = new Date(finishDate)
    while (cursor <= end) {
      dates.push(cursor.toISOString().slice(0, 10))
      cursor.setDate(cursor.getDate() + 1)
    }

    try {
      const orgDb = await db()
      const template = Number(templateId)
      let lastAssignment = null

      for (const date of dates) {
        let assignment = null

        const rpcResult = await supabase.rpc('assign_template_tasks', {
          p_work_date: date,
          p_cleaner_id: cleanerId,
          p_template_id: template,
        })
        if (!rpcResult.error && rpcResult.data) {
          assignment = {
            id: Number(rpcResult.data),
            work_date: date,
            template_id: template,
            cleaner_id: cleanerId,
          }
        } else if (rpcResult.error && !isMissingRpc(rpcResult.error) && !isPermissionDenied(rpcResult.error)) {
          setFormError(rpcResult.error.message)
          setSaving(false)
          return
        }

        // Fallback for databases where the new migration has not been applied,
        // or when the RPC exists but fails due to permission checks (e.g. has_page_access).
        if (!assignment) {
          const existing = await orgDb
            .from('daily_assignments')
            .select('id, work_date, template_id, cleaner_id')
            .eq('work_date', date)
            .eq('cleaner_id', cleanerId)
            .eq('template_id', template)
            .order('id').limit(1).maybeSingle()
          if (existing.error) {
            setFormError(existing.error.message)
            setSaving(false)
            return
          }
          if (existing.data) {
            assignment = existing.data
          } else {
            const inserted = await orgDb
              .from('daily_assignments')
              .insert({ work_date: date, template_id: template, cleaner_id: cleanerId })
              .select('id, work_date, template_id, cleaner_id')
              .single()
            if (inserted.error && !isDuplicate(inserted.error)) {
              setFormError(inserted.error.message)
              setSaving(false)
              return
            }
            if (inserted.data) {
              const { error: loadError } = await orgDb.rpc('load_template_tasks', {
                p_assignment: inserted.data.id,
              })
              if (loadError) {
                setFormError(loadError.message)
                setSaving(false)
                return
              }
              assignment = inserted.data
            } else {
              const raced = await orgDb
                .from('daily_assignments')
                .select('id, work_date, template_id, cleaner_id')
                .eq('work_date', date)
                .eq('cleaner_id', cleanerId)
                .eq('template_id', template)
                .order('id').limit(1).maybeSingle()
              if (raced.data) assignment = raced.data
            }
          }
        }

        if (assignment) lastAssignment = assignment
      }

      setSaving(false)
      await loadLookups()
      setAssignmentSearch('')
      setFilter('All')
      // Open tasks for the first date in the range
      if (lastAssignment) {
        const firstAssignment = dates.length === 1
          ? lastAssignment
          : (await (await db())
              .from('daily_assignments')
              .select('id, work_date, template_id, cleaner_id')
              .eq('work_date', workDate)
              .eq('cleaner_id', cleanerId)
              .eq('template_id', template)
              .order('id').limit(1).maybeSingle()).data || lastAssignment
        await openTasks(firstAssignment)
      }
    } catch (requestError) {
      setFormError(requestError.message)
      setSaving(false)
    }
  }
  function openTaskDraft(task = null) {
    setFormError('')
    setTaskDraft(
      task
        ? {
            ...task,
            branch_id: task.branch_id || task.branch || '',
            room_id: task.room_id || task.room || '',
            fields: sortFields(task.fields).map((field) => ({ ...field })),
          }
        : emptyDraft(),
    )
  }

  function addField() {
    setTaskDraft((current) => ({
      ...current,
      fields: [...current.fields, { field_name: '', field_value: '' }],
    }))
  }

  function updateField(index, field, value) {
    setTaskDraft((current) => ({
      ...current,
      fields: current.fields.map((item, itemIndex) =>
        itemIndex === index ? { ...item, [field]: value } : item,
      ),
    }))
  }

  function removeField(index) {
    setTaskDraft((current) => ({
      ...current,
      fields: current.fields.filter((_, itemIndex) => itemIndex !== index),
    }))
  }

  async function saveFields(orgDb, dailyTaskId) {
    if (!schemaReady || taskDraft?.isCompleted) return null
    const { error: deleteError } = await orgDb
      .from('daily_task_field_values')
      .delete()
      .eq('daily_task_id', dailyTaskId)
      .neq('field_name', '__checkout__')
    if (deleteError) return deleteError
    const rows = taskDraft.fields
      .filter((field) => field.field_name.trim())
      .map((field, index) => ({
        daily_task_id: dailyTaskId,
        field_name: field.field_name.trim(),
        field_value: field.field_value || '',
        sort_order: index,
      }))
    if (!rows.length) return null
    const { error: insertError } = await orgDb.from('daily_task_field_values').insert(rows)
    return insertError
  }

  async function saveTask(event) {
    event.preventDefault()
    setFormError('')
    if (!taskDraft.task_name.trim() || !taskDraft.finish_by) {
      setFormError('Task name and finish time are required.')
      return
    }
    const isOvernightRoomClean =
      taskDraft.task_name === 'Room clean' &&
      taskDraft.room_id &&
      taskDraft.start_by &&
      taskDraft.finish_by &&
      taskDraft.start_by > taskDraft.finish_by
    if (
      schemaReady &&
      taskDraft.start_by &&
      taskDraft.start_by > taskDraft.finish_by &&
      !isOvernightRoomClean
    ) {
      setFormError('Start time cannot be after finish time.')
      return
    }
    if (
      taskDraft.branch_id &&
      taskDraft.room_id &&
      !rooms.some((room) =>
        room.room_id === taskDraft.room_id && room.branch_id === taskDraft.branch_id,
      )
    ) {
      setFormError('Choose a room that belongs to the selected branch.')
      return
    }
    if (schemaReady) {
      const names = taskDraft.fields.map((field) => field.field_name.trim())
      if (names.some((name) => !name)) {
        setFormError('Every custom field needs a name.')
        return
      }
      if (new Set(names.map((name) => name.toLowerCase())).size !== names.length) {
        setFormError('Custom field names must be unique for this task.')
        return
      }
    }

    setSaving(true)
    let orgDb
    try {
      orgDb = await db()
    } catch (tenantError) {
      setSaving(false)
      setFormError(tenantError.message)
      return
    }

    const payload = {
      task_name: taskDraft.task_name.trim(),
      finish_by: taskDraft.finish_by,
      branch_id: taskDraft.branch_id || null,
      room_id: taskDraft.room_id || null,
      ...(schemaReady ? { start_by: taskDraft.start_by || null } : {}),
    }

    let dailyTaskId = taskDraft.id
    let saveError = null
    if (dailyTaskId) {
      const result = await orgDb.from('daily_tasks').update(payload).eq('id', dailyTaskId)
      saveError = result.error
    } else {
      const result = await orgDb
        .from('daily_tasks')
        .insert({ assignment_id: selectedAssignment.id, ...payload })
        .select('id')
        .single()
      saveError = result.error
      dailyTaskId = result.data?.id
    }
    if (!saveError && dailyTaskId) saveError = await saveFields(orgDb, dailyTaskId)

    setSaving(false)
    if (saveError) {
      setFormError(saveError.message)
      return
    }
    setTaskDraft(null)
    await openTasks(selectedAssignment)
  }

  async function removeTask(task) {
    const accepted = await confirm(`Remove "${task.task_name}" from this day?`, {
      title: 'Remove task',
      confirmLabel: 'Remove task',
    })
    if (!accepted) return
    const orgDb = await db()
    const { error: deleteError } = await orgDb.from('daily_tasks').delete().eq('id', task.id)
    if (deleteError) setError(deleteError.message)
    else await openTasks(selectedAssignment)
  }

  async function removeAssignment(assignment) {
    const cleanerName = cleanerById[assignment.cleaner_id] || 'this cleaner'
    const templateName = templateById[String(assignment.template_id)] || 'Daily assignment'
    const accepted = await confirm(
      `Remove "${templateName}" from ${cleanerName} on ${formatDate(assignment.work_date)}? This permanently removes its daily tasks and recorded task progress. The reusable template will remain available.`,
      {
        title: 'Remove assignment',
        confirmLabel: 'Remove assignment',
      },
    )
    if (!accepted) return

    setRemovingAssignmentId(assignment.id)
    setError('')
    try {
      const orgDb = await db()
      const { error: deleteError } = await orgDb
        .from('daily_assignments')
        .delete()
        .eq('id', assignment.id)
      if (deleteError) throw deleteError

      setAssignments((current) => current.filter((item) => item.id !== assignment.id))
      if (selectedAssignment?.id === assignment.id) {
        setSelectedAssignment(null)
        setTasks([])
      }
      await loadLookups()
    } catch (removeError) {
      setError(removeError?.message || 'Unable to remove assignment.')
    } finally {
      setRemovingAssignmentId(null)
    }
  }

  function setView(nextView) {
    if (nextView === 'templates') {
      setSearchParams({ view: 'templates' })
    } else {
      setSearchParams({})
    }
  }

  return (
    <section className={`content-page tasks-home ${selectedAssignment ? 'has-selection' : ''}`}>
      <div className="tasks-nav">
      <div className="segmented-tabs" role="tablist" aria-label="Daily tasks views">
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'assign'}
          className={`segmented-tab ${activeView === 'assign' ? 'active' : ''}`}
          onClick={() => setView('assign')}
        >
          Assignments
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeView === 'templates'}
          className={`segmented-tab ${activeView === 'templates' ? 'active' : ''}`}
          onClick={() => setView('templates')}
        >
          Templates
        </button>
      </div>

      {activeView === 'assign' && (
        <button className="primary-button" type="button" aria-expanded={creating}
          onClick={() => {
            showList()
            setCreating(!creating)
            setFormError('')
            setFinishDate(workDate)
            setCleanerId('')
            setTemplateId('')
          }}>
          {creating ? 'Cancel' : '+ Assign tasks'}
        </button>
      )}
      </div>

      {activeView === 'templates' ? (
        <TemplatesManager embedded onTemplatesChanged={loadLookups} />
      ) : (
        <>
      {!schemaReady && (
        <div className="notice warning" role="status">
          Run <code>supabase/task-fields-and-start-times.sql</code> in the Supabase SQL Editor to
          edit start times and custom field values.
        </div>
      )}
      {error && (
        <div className="empty-state error" role="alert">
          <p>{error}</p>
          <button type="button" className="secondary-button" onClick={loadLookups}>Retry</button>
        </div>
      )}

      <div className="tasks-tools">
        <label className="search-field">
          <span className="sr-only">Search staff, templates, tasks, branches or rooms</span>
          <input type="search" placeholder="Search staff, tasks, rooms..." value={assignmentSearch}
            onChange={event => { showList(); setAssignmentSearch(event.target.value) }} />
        </label>
        <div className="tasks-date">
          <label htmlFor="work-date">{creating ? 'Start date' : 'Date'}</label>
          <DateInput id="work-date" value={workDate} onValidityChange={setWorkDateValid} onChange={changeDate} />
          <button className="text-button" type="button" onClick={() => changeDate(today())}>Today</button>
        </div>
      </div>

      {creating && <div className="assignment-panel tasks-create">
          <h3>Assign a template</h3>
          <form className="assignment-form" onSubmit={assignTemplate} noValidate>
              <label>
                <span className="field-label">Finish date</span>
                <DateInput
                  id="finish-date"
                  value={finishDate}
                  min={workDate}
                  onValidityChange={setFinishDateValid}
                  onChange={setFinishDate}
                />
              </label>
            <div className="field-block">
              <div className="field-label-row">
                <label className="field-label" htmlFor="template-select">Template</label>
                <button
                  type="button"
                  className="text-button inline-action"
                  onClick={() => setView('templates')}
                >
                  Manage templates
                </button>
              </div>
              <select id="template-select" value={templateId} onChange={(event) => setTemplateId(event.target.value)}>
                <option value="">Select template</option>
                {templates.map((template) => (
                  <option key={template.id} value={template.id}>{template.name}</option>
                ))}
              </select>
              {!loading && templates.length === 0 && (
                <p className="field-hint">
                  No templates yet?{' '}
                  <button
                    type="button"
                    className="text-button inline-action"
                    onClick={() => setView('templates')}
                  >
                    Create one
                  </button>
                </p>
              )}
            </div>
            <label>
              <span className="field-label">Cleaning staff</span>
              <select id="cleaner-select" value={cleanerId} onChange={(event) => setCleanerId(event.target.value)}>
                <option value="">Select cleaner</option>
                {cleaners.map((cleaner) => (
                  <option key={cleaner.id} value={cleaner.id}>{cleaner.full_name}</option>
                ))}
              </select>
            </label>
            {formError && !taskDraft && <p className="form-error" role="alert">{formError}</p>}
            <button type="submit" className="primary-button" disabled={saving || !templateId || !cleanerId}>
              {saving ? 'Assigning...' : workDate === finishDate ? 'Assign template' : `Assign ${Math.round((new Date(finishDate) - new Date(workDate)) / 86400000) + 1} days`}
            </button>
          </form>

      </div>}
      <div ref={layout} className={`assignment-layout ${error ? 'is-muted' : ''}`}>
        <aside className="assignment-panel">
          <div className="tasks-summary" aria-live="polite">
            <strong>Assignments</strong>
            {!loading && <span>{dailyTasks.filter(t => t.done).length} of {dailyTasks.length} tasks done</span>}
          </div>
          <div className="tasks-filters" aria-label="Filter assignments" role="group">
            {['All', 'Open', 'Overdue', 'Done'].map(label => (
              <button key={label} type="button" aria-pressed={filter === label}
                onClick={() => { showList(); setFilter(label) }}>
                {label} {loading ? '...' : matches.filter(row => label === 'All' || row.status === label).length}
              </button>
            ))}
          </div>
          <div className="assignment-list">
            {loading ? (
              <p className="muted">Loading assignments...</p>
            ) : assignments.length === 0 ? (
              <div className="empty-state compact"><p>No assignments for this date.</p></div>
            ) : visibleAssignments.length === 0 ? (
              <div className="empty-state compact">
                <p>No matching assignments.</p>
                <button className="text-button" onClick={() => { setAssignmentSearch(''); setFilter('All') }}>Clear filters</button>
              </div>
            ) : visibleAssignments.map(({ assignment, name, template, items, remaining, late, status }) => (
              <button type="button" className="tasks-person" key={assignment.id}
                aria-pressed={selectedAssignment?.id === assignment.id} onClick={() => chooseAssignment(assignment)}>
                <span className="tasks-avatar" aria-hidden="true">{name.split(/\s+/).slice(0,2).map(part => part[0]).join('').toUpperCase()}</span>
                <span><strong>{name}</strong><small>{templateById[assignment.template_id] || items[0]?.task_name || template}
                  {items[0]?.room_id && ` · Room ${items[0].room_id}`}</small></span>
                <small data-status={status}>{late ? `${late} overdue` : remaining ? `${remaining} left` : items.length ? 'Done' : 'No tasks'}</small>
              </button>
            ))}
          </div>
        </aside>

        <div className="task-panel">
          {selectedAssignment && <button type="button" className="text-button tasks-back" onClick={showList}>← All assignments</button>}
          {opening ? <p role="status">Loading tasks...</p> : selectedAssignment ? (
            <>
              <div className="panel-heading">
                <div>
                  <p className="eyebrow">{formatDate(workDate)}</p>
                  <h3>{cleanerById[selectedAssignment.cleaner_id] || 'Cleaner'}</h3>
                  <p className="field-hint">{templateById[String(selectedAssignment.template_id)] || 'Daily assignment'}</p>
                </div>
                <div className="toolbar-actions">
                  <div className="wt-theme-switch" role="group" aria-label="Task display mode">
                    <button
                      type="button"
                      className={`wt-theme-btn ${taskViewMode === 'cards' ? 'active' : ''}`}
                      style={{ width: 'auto', padding: '0 10px', fontSize: '12px', fontWeight: 600 }}
                      onClick={() => setTaskViewMode('cards')}
                    >
                      Cards
                    </button>
                    <button
                      type="button"
                      className={`wt-theme-btn ${taskViewMode === 'table' ? 'active' : ''}`}
                      style={{ width: 'auto', padding: '0 10px', fontSize: '12px', fontWeight: 600 }}
                      onClick={() => setTaskViewMode('table')}
                    >
                      Table
                    </button>
                  </div>
                  <span className="count-badge">
                    {tasks.length} {tasks.length === 1 ? 'task' : 'tasks'}
                  </span>
                  <button
                    type="button"
                    className="text-button tasks-remove"
                    disabled={removingAssignmentId === selectedAssignment.id}
                    onClick={() => removeAssignment(selectedAssignment)}
                  >
                    {removingAssignmentId === selectedAssignment.id ? 'Removing...' : 'Remove assignment'}
                  </button>
                  <button type="button" className="primary-button page-button" onClick={() => openTaskDraft()}>
                    Add task
                  </button>
                </div>
              </div>
              {tasks.length === 0 ? (
                <div className="empty-state"><p>No daily tasks for this assignment yet.</p></div>
              ) : taskViewMode === 'table' ? (
                <DataTable
                  rows={tasks}
                  onRowClick={(task) => setDrawerTask(task)}
                  columns={[
                    {
                      key: 'task_name',
                      label: 'Task',
                      render: (task) => (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <strong>{task.task_name}</strong>
                            {task.isCompleted && <StatusBadge status="completed" label="Completed" />}
                            {!task.isCompleted && task.isOverdue && (
                              <span
                                className="task-state state-overdue"
                                style={{
                                  background: 'rgba(220, 38, 38, 0.14)',
                                  color: '#dc2626',
                                  border: '1px solid rgba(220, 38, 38, 0.3)',
                                }}
                              >
                                Overdue
                              </span>
                            )}
                          </div>
                          {(task.branch || task.room) && (
                            <span style={{ fontSize: 12, color: 'var(--color-text-muted)' }}>
                              {[task.branch, task.room].filter(Boolean).join(' · ')}
                            </span>
                          )}
                        </div>
                      ),
                    },
                    {
                      key: 'start_by',
                      label: 'Window',
                      render: (task) =>
                        task.start_by ? `${task.start_by} – ${task.finish_by}` : `By ${task.finish_by}`,
                    },
                    {
                      key: 'actions',
                      label: 'Actions',
                      align: 'right',
                      render: (task) => (
                        <div className="card-actions" style={{ justifyContent: 'flex-end' }} onClick={(e) => e.stopPropagation()}>
                          <button type="button" className="text-button" onClick={() => setDrawerTask(task)}>Details</button>
                          <button
                            type="button"
                            className="secondary-button"
                            disabled={task.isCompleted}
                            title={task.isCompleted ? 'Completed by staff' : undefined}
                            onClick={() => openTaskDraft(task)}
                          >
                            Edit
                          </button>
<button type="button" className="text-button danger" disabled={task.isCompleted} title={task.isCompleted ? 'Completed by staff' : undefined} onClick={() => removeTask(task)}>Remove</button>
                        </div>
                      ),
                    },
                  ]}
                />
              ) : (
                <div className="daily-task-list">
                  {tasks.map((task) => (
                    <article className="daily-task-row" key={task.id}>
                      <div className="daily-task-main">
                        <div className="daily-task-title">
                          <strong>{task.task_name}</strong>
                          <div className="time-chip-group">
                            {task.isCompleted && <StatusBadge status="completed" label="Completed" />}
                            {!task.isCompleted && task.isOverdue && (
                              <span
                                className="task-state state-overdue"
                                style={{
                                  background: 'rgba(220, 38, 38, 0.14)',
                                  color: '#dc2626',
                                  border: '1px solid rgba(220, 38, 38, 0.3)',
                                }}
                              >
                                Overdue
                              </span>
                            )}
                            {schemaReady && task.start_by && <span className="time-chip start">Starts {task.start_by}</span>}
                            <span className="time-chip">Finish {task.finish_by}</span>
                            {task.branch && <span className="time-chip">📍 {task.branch}{task.room ? ` · ${task.room}` : ''}</span>}
                          </div>
                        </div>
                        {schemaReady && task.fields.length > 0 && (
                          <div className="daily-task-fields">
                            {task.fields.map((field) => (
                              <div className="daily-task-field" key={field.id}>
                                <span>{field.field_name}</span>
                                <strong>{field.field_value || '—'}</strong>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                      <div className="card-actions">
                        <button type="button" className="text-button" onClick={() => setDrawerTask(task)}>Details</button>
                        <button
                          type="button"
                          className="secondary-button"
                          disabled={task.isCompleted}
                          title={task.isCompleted ? 'Completed by staff' : undefined}
                          onClick={() => openTaskDraft(task)}
                        >
                          Edit
                        </button>
                        <button type="button" className="text-button danger" disabled={task.isCompleted} title={task.isCompleted ? 'Completed by staff' : undefined} onClick={() => removeTask(task)}>Remove</button>
                      </div>
                    </article>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="tasks-overview">
              <h3>{term || filter !== 'All' ? 'Matching tasks' : 'Daily tasks'}</h3>
              <p className="field-hint">
                {loading ? 'Loading tasks...' : overview.length ? 'Select a task to open its assignment.'
                  : term || filter !== 'All' ? 'No tasks match these filters.'
                  : 'No tasks for this date. Use Assign tasks to get started.'}
              </p>
              {!loading && overview.map(({ assignment, name, item }, index) => (
                  <button className="tasks-person" key={index} onClick={() => chooseAssignment(assignment)}>
                    <span><strong>{item.task_name}</strong><small>{[name, item.branch_id, item.room_id && `Room ${item.room_id}`].filter(Boolean).join(' · ')}</small></span>
                    <small data-status={item.done ? 'Done' : item.late ? 'Overdue' : 'Open'}>
                      {item.done ? 'Done' : `${item.late ? 'Overdue' : 'Due'} ${item.finish_by?.slice(0,5) || ''}`}
                    </small>
                  </button>
                ))}
            </div>
          )}
        </div>
      </div>

      {taskDraft && (
        <div className="modal-backdrop" role="presentation" onMouseDown={() => setTaskDraft(null)}>
          <section
            className="modal-sheet template-sheet"
            role="dialog"
            aria-modal="true"
            aria-labelledby="task-title"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">{taskDraft.id ? 'Edit' : 'Add'} daily task</p>
                <h2 id="task-title">Task details</h2>
              </div>
              <button type="button" className="icon-button" aria-label="Close" onClick={() => setTaskDraft(null)}>×</button>
            </div>
            <form className="status-form" onSubmit={saveTask} noValidate>
              <div className="field-grid three">
                <label>
                  <span className="field-label">Task name</span>
                  <input value={taskDraft.task_name} onChange={(event) => setTaskDraft((current) => ({ ...current, task_name: event.target.value }))} />
                </label>
                {schemaReady && (
                  <label>
                    <span className="field-label">Start time</span>
                    <TimeField
                      label="Start time"
                      value={taskDraft.start_by}
                      onChange={(value) => setTaskDraft((current) => ({ ...current, start_by: value }))}
                    />
                  </label>
                )}
                <label>
                  <span className="field-label">Finish time</span>
                  <TimeField
                    label="Finish time"
                    value={taskDraft.finish_by}
                    onChange={(value) => setTaskDraft((current) => ({ ...current, finish_by: value }))}
                  />
                </label>
              </div>

              <div className="field-grid two" style={{ marginTop: 10 }}>
                <label>
                  <span className="field-label">Branch (optional)</span>
                  <select
                    value={taskDraft.branch_id}
                    onChange={(event) => {
                      const branchId = event.target.value
                      setTaskDraft((current) => ({
                        ...current,
                        branch_id: branchId,
                        room_id: branchId && current.room_id && !rooms.some(
                          (room) => room.room_id === current.room_id && room.branch_id === branchId,
                        )
                          ? ''
                          : current.room_id,
                      }))
                    }}
                  >
                    <option value="">— None —</option>
                    {branches.map((branchItem) => (
                      <option key={branchItem.branch_id} value={branchItem.branch_id}>
                        {branchItem.branch_id}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  <span className="field-label">Room ID (optional)</span>
                  <select
                    value={taskDraft.room_id}
                    onChange={(event) => setTaskDraft((current) => ({
                      ...current,
                      room_id: event.target.value,
                    }))}
                  >
                    <option value="">— None —</option>
                    {rooms
                      .filter((room) =>
                        !taskDraft.branch_id || room.branch_id === taskDraft.branch_id,
                      )
                      .map((room) => (
                        <option key={room.room_id} value={room.room_id}>
                          {room.room_id}{room.branch_id && !taskDraft.branch_id
                            ? ` (${room.branch_id})`
                            : ''}
                        </option>
                      ))}
                  </select>
                </label>
                {locationLookupError && (
                  <p className="field-error" role="alert" style={{ gridColumn: '1 / -1' }}>
                    Branch and room options could not be loaded: {locationLookupError}
                  </p>
                )}
              </div>

              {schemaReady && (
                <div className="task-custom-fields">
                  <div className="field-list-heading">
                    <span className="field-label">Custom field values</span>
                    {!taskDraft.isCompleted && (
                      <button type="button" className="text-button" onClick={addField}>+ Add field</button>
                    )}
                  </div>
                  {taskDraft.isCompleted && (
                    <p className="field-hint">
                      Completed by staff — recorded custom field values are locked and read-only.
                    </p>
                  )}
                  {taskDraft.fields.length === 0 ? (
                    <p className="field-hint">No extra fields for this task. Add one if you need to record more detail.</p>
                  ) : (
                    <div className="custom-field-list">
                      {taskDraft.fields.map((field, index) => (
                        <div className="custom-field-row" key={field.id || `new-${index}`}>
                          <input
                            aria-label={`Field ${index + 1} name`}
                            placeholder="Field name"
                            value={field.field_name}
                            disabled={Boolean(taskDraft.isCompleted)}
                            readOnly={Boolean(taskDraft.isCompleted)}
                            onChange={(event) => updateField(index, 'field_name', event.target.value)}
                          />
                          <input
                            aria-label={`Value for ${field.field_name || `field ${index + 1}`}`}
                            placeholder="Value"
                            value={field.field_value || ''}
                            disabled={Boolean(taskDraft.isCompleted)}
                            readOnly={Boolean(taskDraft.isCompleted)}
                            onChange={(event) => updateField(index, 'field_value', event.target.value)}
                          />
                          {!taskDraft.isCompleted && (
                            <button type="button" className="text-button danger" onClick={() => removeField(index)}>Remove</button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {formError && <p className="form-error" role="alert">{formError}</p>}
              <div className="modal-actions">
                <button type="button" className="secondary-button" onClick={() => setTaskDraft(null)}>Cancel</button>
                <button type="submit" className="primary-button" disabled={saving}>
                  {saving ? 'Saving...' : 'Save task'}
                </button>
              </div>
            </form>
          </section>
        </div>
      )}
        </>
      )}
      <TaskDetailsDrawer
        open={Boolean(drawerTask)}
        onClose={() => setDrawerTask(null)}
        task={drawerTask}
        cleanerName={selectedAssignment ? cleanerById[selectedAssignment.cleaner_id] : ''}
        templateName={selectedAssignment ? templateById[String(selectedAssignment.template_id)] : ''}
        workDate={workDate}
        onEdit={drawerTask && !drawerTask.isCompleted ? (task) => openTaskDraft(task) : undefined}
      />
    </section>
  )
}
