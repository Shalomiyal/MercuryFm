import { expect, it, vi } from 'vitest'
import { confirmRoomAssignment, visibleStaffTask } from '../src/lib/checkout'

const room = {
  branch_id: 'Test1001', room_id: '1004', current_status: 'check_out',
  status_time: '2026-12-29T18:48:00.123456+05:30',
}
function fixture() {
  const task = {
    ...room, task_name: 'Room clean', daily_assignments: { cleaner_id: 'staff' },
    task_runs: [], daily_task_field_values: [],
  }
  const insert = vi.fn(row => {
    task.daily_task_field_values.push(row)
    return { error: null }
  })
  const db = {
    from(table) {
      return {
        select() { return this },
        eq() { return this },
        maybeSingle() { return { data: table === 'rooms' ? room : task } },
        insert,
      }
    },
  }
  return { task, insert, confirm: () => confirmRoomAssignment(db, 42, room, 'staff') }
}

it('links the legacy RPC result once and makes it visible for the current checkout', async () => {
  const { task, insert, confirm } = fixture()
  await confirm()
  await confirm()
  expect(insert).toHaveBeenCalledTimes(1)
  expect(insert).toHaveBeenCalledWith({
    daily_task_id: 42, field_name: '__checkout__', field_value: '2026-12-29T13:18:00.123456Z',
  })
  expect(visibleStaffTask(task, 'not_started', room, '2027-01-01')).toBe(true)
})

it.each([
  { task_runs: undefined },
  { task_runs: { id: 1 } },
  { task_runs: [{ id: 1 }] },
  { daily_assignments: { cleaner_id: 'other' } },
  { room_id: '1005' },
  { daily_task_field_values: [{ field_name: '__checkout__', field_value: '2026-12-28T13:18:00Z' }] },
])('refuses to link an incompatible task %j', async patch => {
  const { task, insert, confirm } = fixture()
  Object.assign(task, patch)
  await expect(confirm()).rejects.toThrow()
  expect(insert).not.toHaveBeenCalled()
})
