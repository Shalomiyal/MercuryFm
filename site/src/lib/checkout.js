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
