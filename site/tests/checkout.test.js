import { expect, it } from 'vitest'
import { loadAssignmentPages, matchesCheckout, visibleStaffTask, staffTaskLocation, staffTaskRun } from '../src/lib/checkout'

const room = { current_status: 'check_out', status_time: '2026-12-30T08:00:00Z' }
const task = { room_id: '101', workDate: '2026-12-18' }
const linked = { ...task, daily_task_field_values: [{ field_name: '__checkout__', field_value: room.status_time }] }
const visible = (item, state = 'not_started', current = room) =>
  visibleStaffTask(item, state, current, '2026-12-27')

it('keeps ongoing room work beyond three days without extending ordinary tasks', () => {
  expect(visible(linked)).toBe(true)
  expect(visible(task, 'in_progress')).toBe(true)
  expect(visible({ ...task, room_id: null })).toBe(false)
  expect(visible(linked, 'completed')).toBe(false)
})
it('shows legacy work locked and excludes previous checkout cycles', () => {
  expect(visible(task)).toBe(true)
  expect(matchesCheckout(task, room)).toBe(false)
  expect(visible(linked, 'not_started', { ...room, status_time: '2026-12-30T10:00:00Z' })).toBe(false)
})
it('loads assignments beyond the first page', async () => {
  const rows = Array.from({ length: 201 }, (_, id) => id)
  const result = await loadAssignmentPages((start, end) => ({ data: rows.slice(start, end + 1) }))
  expect(result.data).toEqual(rows)
})

it('uses the active run for a room-number task even without location on the assignment', () => {
  const item = { task_name: '322', workDate: '2026-12-09', task_runs: [
    { state: 'completed' },
    { state: 'in_progress', room_id: '322', branch_id: '103' },
  ] }
  const location = staffTaskLocation(item)
  expect(location).toEqual({ room_id: '322', branch_id: '103' })
  expect(visible({ ...item, ...location }, staffTaskRun(item).state)).toBe(true)
})

it('keeps an unstarted exchange assignment visible for review while the room says cleaning', () => {
  const exchange = { room_id: 'TEST-101', task_name: 'Clean room after guest exchange', workDate: '2026-12-09' }
  const cleaning = { current_status: 'clean_start', status_time: '2026-12-09T02:59:48Z' }
  expect(visible(exchange, 'not_started', cleaning)).toBe(true)
  expect(matchesCheckout(exchange, cleaning)).toBe(false)
  expect(visible(exchange, 'completed', cleaning)).toBe(false)
})

it('uses the local work day even when UTC is still yesterday', async () => {
  const { localWorkDate } = await import('../src/lib/checkout')
  const date = new Date(2027, 0, 1, 0, 15)
  expect(localWorkDate(date)).toBe('2027-01-01')
})

it('accepts PostgreSQL checkout precision for the same instant in Colombo', () => {
  const assignment = { ...task, daily_task_field_values: [
    { field_name: '__checkout__', field_value: '2026-12-29T13:18:00.123456Z' },
  ] }
  expect(visible(assignment, 'not_started', {
    ...room, status_time: '2026-12-29T18:48:00.123456+05:30',
  })).toBe(true)
})
