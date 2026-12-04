export function filterTasksBySearch(tasks, search) {
  const term = String(search || '').trim().toLowerCase()
  if (!term) return tasks

  const searchWord = term.split(/\s+/)[0]
  const cleanSearch = searchWord === 'clean' || searchWord === 'cleaning'

  return tasks.filter((task) => {
    const firstWord = String(task.task_name || '').trim().toLowerCase().split(/\s+/)[0]
    return cleanSearch
      ? firstWord.startsWith('clean')
      : firstWord.startsWith(searchWord)
  })
}
