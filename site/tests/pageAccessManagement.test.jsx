import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  apiGetAuthed: vi.fn(),
  apiPutAuthed: vi.fn(),
  confirm: vi.fn(),
}))

vi.mock('../src/lib/api', () => ({
  apiGetAuthed: mocks.apiGetAuthed,
  apiPutAuthed: mocks.apiPutAuthed,
}))

vi.mock('../src/components/ui/ConfirmProvider', () => ({
  useConfirm: () => mocks.confirm,
}))

import AccessManagementPage from '../src/pages/AccessManagementPage'

const users = [
  {
    id: 'admin-id',
    fullName: 'Admin One',
    role: 'admin',
    pageIds: ['admin-page'],
    pages: [{
      id: 'admin-page',
      name: 'Dashboard',
      description: 'Organization dashboard',
      assignableRoles: ['admin'],
      granted: true,
      isDefault: true,
    }, {
      id: 'optional-page',
      name: 'Cleaner History',
      description: 'Activity history',
      assignableRoles: ['admin', 'cleaner'],
      granted: false,
      isDefault: false,
    }],
  },
  {
    id: 'cleaner-id',
    fullName: 'Cleaner One',
    role: 'cleaner',
    pageIds: ['cleaner-page'],
    pages: [{
      id: 'cleaner-page',
      name: 'My Tasks',
      description: 'Cleaner daily assignments',
      assignableRoles: ['cleaner'],
      granted: true,
      isDefault: true,
    }],
  },
]

beforeEach(() => {
  vi.clearAllMocks()
  mocks.apiGetAuthed.mockImplementation(async (path) =>
    path === '/org/users' ? { users } : {
      pages: [
        { id: 'admin-page', name: 'Dashboard', description: 'Organization dashboard', assignableRoles: ['org_admin', 'admin', 'cleaner'] },
        { id: 'optional-page', name: 'Cleaner History', description: 'Activity history', assignableRoles: ['admin', 'cleaner'] },
        { id: 'cleaner-page', name: 'My Tasks', description: 'Cleaner daily assignments', assignableRoles: ['org_admin', 'admin', 'cleaner'] },
      ],
    },
  )
})

afterEach(cleanup)

describe('access management user filter', () => {
  it('keeps role defaults selected and shows other organization pages unchecked', async () => {
    render(<AccessManagementPage />)

    await screen.findByRole('heading', { name: 'Admin One' })

    expect(screen.getByRole('checkbox', { name: 'Dashboard access for Admin One' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Cleaner History access for Admin One' })).not.toBeChecked()
  })

  it('filters page access cards by the selected user', async () => {
    render(<AccessManagementPage />)

    await screen.findByRole('heading', { name: 'Admin One' })
    expect(screen.getByRole('heading', { name: 'Cleaner One' })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by user' }), {
      target: { value: 'cleaner-id' },
    })

    expect(screen.getByRole('heading', { name: 'Cleaner One' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Admin One' })).not.toBeInTheDocument()
  })

  it('resets the selected user when the role filter changes', async () => {
    render(<AccessManagementPage />)

    await screen.findByRole('heading', { name: 'Admin One' })
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter by user' }), {
      target: { value: 'cleaner-id' },
    })
    fireEvent.change(screen.getByRole('combobox', { name: 'Filter users by role' }), {
      target: { value: 'admin' },
    })

    await waitFor(() => {
      expect(screen.getByRole('combobox', { name: 'Filter by user' })).toHaveValue('all')
    })
    expect(screen.getByRole('heading', { name: 'Admin One' })).toBeInTheDocument()
  })
})
