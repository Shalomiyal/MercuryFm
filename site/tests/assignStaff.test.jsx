import { fireEvent, render, screen, within } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import RoomStatusPage from '../src/pages/RoomStatusPage'

const { rpc, toast } = vi.hoisted(() => ({ rpc: vi.fn(), toast: vi.fn() }))
vi.mock('../src/lib/supabase', () => ({ supabase: { rpc } }))
vi.mock('../src/contexts/AuthContext', () => ({ useAuth: () => ({ profile: { role: 'org_admin' } }) }))
vi.mock('../src/contexts/DataRefreshContext', () => ({ useDataRefresh: () => ({ revision: 1 }) }))
vi.mock('../src/components/ui/ToastProvider', () => ({ useToast: () => ({ toast }) }))
vi.mock('../src/lib/db', () => ({ db: async () => ({ from }) }))

const room = {
  branch_id: 'Test1001', room_id: '1004', current_status: 'check_out',
  status_time: '2026-12-29T18:48:00+05:30',
}
const member = { id: 'cleaner-1', full_name: 'shalo', role: 'cleaner', is_active: true }
const rows = {
  branches: [{ branch_id: room.branch_id }], rooms: [room], members: [member],
  daily_tasks: [], daily_assignments: [],
}
function from(table) {
  return {
    data: rows[table] || [],
    select() { return this },
    order() { return this },
    eq() { return this },
    range() { return this },
    maybeSingle() { return { data: this.data[0] } },
    insert(row) {
      expect(table).toBe('daily_task_field_values')
      rows.daily_tasks[0].daily_task_field_values.push(row)
      return { error: null }
    },
  }
}

it('assigns the selected cleaner on Go and shows the confirmed worker on the room row', async () => {
  rpc.mockImplementationOnce(async (_, args) => {
    const assignment = { id: 5, cleaner_id: args.p_cleaner_id }
    rows.daily_assignments.push(assignment)
    rows.daily_tasks.push({
      id: 42, assignment_id: 5, daily_assignments: assignment, task_name: 'Room clean',
      branch_id: args.p_branch_id, room_id: args.p_room_id, task_runs: null, daily_task_field_values: [],
    })
    return { data: 42 }
  })
  render(<RoomStatusPage />)
  fireEvent.click(await screen.findByRole('button', { name: 'Assign staff' }))
  const dialog = within(screen.getByRole('dialog'))
  fireEvent.change(dialog.getByRole('combobox'), { target: { value: member.id } })
  fireEvent.click(dialog.getByRole('button', { name: 'Go' }))
  await screen.findByRole('button', { name: 'Reassign' })
  expect(rpc).toHaveBeenCalledWith('assign_room_clean_task', expect.objectContaining({
    p_cleaner_id: member.id, p_branch_id: room.branch_id, p_room_id: room.room_id,
  }))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('shalo')).toBeTruthy()
  expect(toast).toHaveBeenCalledWith(expect.stringContaining('shalo'), { tone: 'success' })
})
