import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import CleanerTasksPage from '../src/pages/CleanerTasksPage'

vi.mock('../src/lib/supabase', () => ({
  supabase: { auth: { getUser: async () => ({ data: { user: { id: 'staff' } } }) } },
}))
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ profile: { id: 'staff' } }) }))
vi.mock('../src/contexts/DataRefreshContext', () => ({ useDataRefresh: () => ({ revision: 1 }) }))
vi.mock('../src/components/ui/ToastProvider', () => ({ useToast: () => ({}) }))
vi.mock('../src/components/ShiftBanner', () => ({ default: () => null }))
vi.mock('../src/lib/db', () => ({ db: async () => ({ from }) }))

const room = { room_id: '1004', branch_id: 'Test1001', current_status: 'check_out', status_time: '2026-12-29T13:18:00Z' }
const assignments = []
function from(table) {
  const data = { branches: [], rooms: [room], daily_assignments: assignments }[table]
  return {
    data,
    select() { return this },
    order() { return this },
    eq(key, value) {
      expect([key, value]).toEqual(['cleaner_id', 'staff'])
      return this
    },
    range() { return { data } },
  }
}

it('receives a checkout assignment without realtime and removes it after reassignment', async () => {
  vi.useFakeTimers()
  try {
    await act(async () => { render(<CleanerTasksPage />) })
    expect(screen.queryByText('Room clean')).toBeNull()
    assignments.push({ id: 1, work_date: '2026-12-29', daily_tasks: [{
      id: 42, task_name: 'Room clean', room_id: room.room_id, branch_id: room.branch_id,
      finish_by: '20:00', task_runs: [],
      daily_task_field_values: [{ field_name: '__checkout__', field_value: room.status_time }],
    }] })
    await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
    expect(screen.getByRole('button', { name: 'Start task' }).disabled).toBe(false)
    assignments.pop()
    await act(async () => { await vi.advanceTimersByTimeAsync(30000) })
    expect(screen.queryByText('Room clean')).toBeNull()
  } finally {
    vi.useRealTimers()
  }
})
