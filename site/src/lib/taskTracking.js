export function filterTasksBySearch(tasks, search) {
  const term = String(search || '').trim().toLowerCase()
  if (!term) return tasks

  return tasks.filter((task) => String(task.task_name || '').toLowerCase().includes(term))
}
