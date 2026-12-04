import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'

const authState = vi.hoisted(() => ({
  session: { user: { id: 'cleaner-user' } },
  profile: { role: 'cleaner' },
  schemaName: 'org_example',
  loading: false,
  pageKeys: new Set(['cleaner-tasks']),
  pageAccessLoading: false,
  pageAccessError: false,
}))

vi.mock('../src/contexts/AuthContext', () => ({
  useAuth: () => authState,
}))

import ProtectedRoute from '../src/components/ProtectedRoute'

afterEach(cleanup)

beforeEach(() => {
  authState.profile = { role: 'cleaner' }
  authState.pageKeys = new Set(['cleaner-tasks'])
})

describe('page access route guard', () => {
  it('blocks a cleaner from opening an ungranted page by URL', () => {
    render(
      <MemoryRouter initialEntries={['/cleaner/history']}>
        <Routes>
          <Route element={<ProtectedRoute role="cleaner" />}>
            <Route path="/cleaner/history" element={<div>Private history</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.queryByText('Private history')).not.toBeInTheDocument()
    expect(screen.getByText('You do not have access to this page.')).toBeInTheDocument()
  })

  it('opens a cleaner page that appears in the current permissions', () => {
    authState.pageKeys = new Set(['cleaner-history'])
    render(
      <MemoryRouter initialEntries={['/cleaner/history']}>
        <Routes>
          <Route element={<ProtectedRoute role="cleaner" />}>
            <Route path="/cleaner/history" element={<div>Private history</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByText('Private history')).toBeInTheDocument()
  })

  it('blocks an org admin from opening cleaner-only pages', () => {
    authState.profile = { role: 'org_admin' }
    authState.pageKeys = new Set(['dashboard'])
    render(
      <MemoryRouter initialEntries={['/cleaner/tasks']}>
        <Routes>
          <Route element={<ProtectedRoute roles={['org_admin', 'cleaner']} />}>
            <Route path="/cleaner/tasks" element={<div>Cleaner tasks</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.queryByText('Cleaner tasks')).not.toBeInTheDocument()
    expect(screen.getByText('You do not have access to this page.')).toBeInTheDocument()
  })

  it('allows an admin to open a cleaner page when it has been granted', () => {
    authState.profile = { role: 'admin' }
    authState.pageKeys = new Set(['cleaner-tasks'])
    render(
      <MemoryRouter initialEntries={['/cleaner/tasks']}>
        <Routes>
          <Route element={<ProtectedRoute roles={['org_admin', 'admin', 'cleaner']} />}>
            <Route path="/cleaner/tasks" element={<div>Granted cleaner tasks</div>} />
          </Route>
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.getByText('Granted cleaner tasks')).toBeInTheDocument()
  })

  it('blocks an admin from opening Access Management even if the key is present', () => {
    authState.profile = { role: 'admin' }
    authState.pageKeys = new Set(['access-management'])
    render(
      <MemoryRouter initialEntries={['/admin/access-management']}>
        <Routes>
          <Route element={<ProtectedRoute role="org_admin" />}>
            <Route
              path="/admin/access-management"
              element={<div>Access Management</div>}
            />
          </Route>
          <Route path="/admin" element={<div>Admin home</div>} />
        </Routes>
      </MemoryRouter>,
    )

    expect(screen.queryByText('Access Management')).not.toBeInTheDocument()
    expect(screen.getByText('Admin home')).toBeInTheDocument()
  })
})
