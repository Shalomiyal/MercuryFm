import { describe, expect, it } from 'vitest'
import { filterTasksBySearch } from '../src/lib/taskTracking'

describe('task tracking search', () => {
  const tasks = [
    { task_name: 'Clean room', staffName: 'Alex', room: '101' },
    { task_name: 'Restock supplies', staffName: 'Room staff', room: '202' },
  ]

  it('filters task names without matching unrelated staff or room details', () => {
    expect(filterTasksBySearch(tasks, 'clean')).toEqual([tasks[0]])
    expect(filterTasksBySearch(tasks, 'room')).toEqual([tasks[0]])
  })

  it('ignores surrounding whitespace and returns all tasks when the search is empty', () => {
    expect(filterTasksBySearch(tasks, '  supplies  ')).toEqual([tasks[1]])
    expect(filterTasksBySearch(tasks, '  ')).toBe(tasks)
  })
})
