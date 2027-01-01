export function localWorkDate(date) {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0')].join('-')
}

export function matchesCheckout(task, room) {
  const checkout = task.daily_task_field_values?.find(
    (field) => field.field_name === '__checkout__',
  )?.field_value
  return Date.parse(checkout) === Date.parse(room.status_time)
}

export function staffTaskRun(task) {
  const runs = task.task_runs
  if (!Array.isArray(runs)) return runs
  return runs.find(run => run.state === 'in_progress') ?? runs[0]
}

export function staffTaskLocation(task) {
  const run = staffTaskRun(task)
  const field = name => task.daily_task_field_values?.find(f => f.field_name === name)?.field_value
  return {
    room_id: run?.room_id || task.room_id || field('__room__') || '',
    branch_id: run?.branch_id || task.branch_id || field('__branch__') || '',
  }
}

export function visibleStaffTask(task, state, room, cutoff) {
  if (state === 'completed') return false
  if (!task.room_id) return task.workDate > cutoff
  if (state === 'in_progress') return true
  const linked = task.daily_task_field_values?.some(field => field.field_name === '__checkout__')
  if (linked && room) return room.current_status === 'check_out' && matchesCheckout(task, room)
  // Legacy work remains visible for review. Starting still requires a matching checkout.
  return !room || ['check_out', 'clean_start'].includes(room.current_status) || task.workDate > cutoff
}

export async function loadAssignmentPages(fetchPage) {
  const data = []
  const size = 100
  while (true) {
    const page = await fetchPage(data.length, data.length + size - 1)
    if (page.error) return page
    data.push(...page.data)
    if (page.data.length < size) return { data, error: null }
  }
}

// Match the six-digit UTC format used by assign_room_clean_task, including
// PostgreSQL precision beyond the milliseconds preserved by Date.
export function checkoutStamp(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return null
  const fraction = value.match(/\.(\d+)/)?.[1] || ''
  return new Date(value).toISOString().slice(0, 19) + '.' + fraction.padEnd(6, '0').slice(0, 6) + 'Z'
}

export async function confirmRoomAssignment(orgDb, taskId, room, cleanerId) {
  const stamp = checkoutStamp(room.status_time)
  if (!taskId || !stamp) throw new Error('Missing task ID or checkout time. Refresh the room list.')

  async function readTask() {
    const [current, result] = await Promise.all([
      orgDb.from('rooms').select('current_status,status_time')
        .eq('branch_id', room.branch_id).eq('room_id', room.room_id).maybeSingle(),
      orgDb.from('daily_tasks')
        .select('task_name,branch_id,room_id,daily_assignments(cleaner_id),task_runs(id),daily_task_field_values(field_name,field_value)')
        .eq('id', taskId).maybeSingle(),
    ])
    if (current.error || result.error) throw current.error || result.error
    if (current.data?.current_status !== 'check_out' || checkoutStamp(current.data.status_time) !== stamp) {
      throw new Error('The room checkout changed. Refresh the room list.')
    }
    const task = result.data
    if (!task) throw new Error('The saved task is not visible to your account. Check task read permissions.')
    if (task.daily_assignments?.cleaner_id !== cleanerId) throw new Error('The saved assignment does not show the selected staff member.')
    if (task.task_name?.trim().toLowerCase() !== 'room clean') {
      throw new Error('The saved task is not a room cleaning task.')
    }
    if (task.room_id !== room.room_id || task.branch_id !== room.branch_id) {
      throw new Error('The saved task belongs to a different room or branch.')
    }
    // A unique daily_task_id makes PostgREST return null or one object.
    // Older schemas return an array. A missing field is not proof of no run.
    if (task.task_runs === undefined) throw new Error('Could not read the cleaning run history.')
    if (staffTaskRun(task)) throw new Error('Cleaning has already started for this task.')
    return task.daily_task_field_values.find(field => field.field_name === '__checkout__')
  }

  let link = await readTask()
  if (!link) {
    // Older RPCs return a task ID without writing the checkout marker.
    // Insert only. Never replace a link from another checkout.
    const { error } = await orgDb.from('daily_task_field_values').insert({
      daily_task_id: taskId, field_name: '__checkout__', field_value: stamp,
    })
    if (error && error.code !== '23505') {
      throw new Error('Task saved but checkout linking failed. ' + error.message)
    }
    link = await readTask()
  }
  if (!link) throw new Error('The checkout link is not visible. Check task field permissions.')
  if (checkoutStamp(link.field_value) !== stamp) throw new Error('The saved task belongs to an earlier checkout. Update the room assignment function.')
}
