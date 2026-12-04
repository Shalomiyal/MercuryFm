import { describe, expect, it } from 'vitest'
import { filterTasksBySearch } from '../src/lib/taskTracking'

describe('task tracking search', () => {
  const tasks = [
    { task_name: 'Clean room', staffName: 'Alex', room: '101' },
    { task_name: 'Cleaning common area', staffName: 'Alex', room: '102' },
    { task_name: 'Room clean', staffName: 'Alex', room: '103' },
    { task_name: 'Restock supplies', staffName: 'Room staff', room: '202' },
  ]

  it('matches only the first task-name word and treats clean and cleaning as equivalent', () => {
    expect(filterTasksBySearch(tasks, 'clean')).toEqual([tasks[0], tasks[1]])
    expect(filterTasksBySearch(tasks, 'cleaning')).toEqual([tasks[0], tasks[1]])
    expect(filterTasksBySearch(tasks, 'room')).toEqual([tasks[2]])
  })

  it('does not match later task-name words or unrelated staff and room details', () => {
    expect(filterTasksBySearch(tasks, 'supplies')).toEqual([])
    expect(filterTasksBySearch(tasks, '202')).toEqual([])
    expect(filterTasksBySearch(tasks, 'staff')).toEqual([])
  })

  it('ignores surrounding whitespace and returns all tasks when the search is empty', () => {
    expect(filterTasksBySearch(tasks, '  restock  ')).toEqual([tasks[3]])
    expect(filterTasksBySearch(tasks, '  ')).toBe(tasks)
  })
})
