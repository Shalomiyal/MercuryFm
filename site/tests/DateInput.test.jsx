import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import DateInput from '../src/components/ui/DateInput'

afterEach(cleanup)

describe('DateInput', () => {
  it('displays and emits dates as DD/MM/YYYY while keeping ISO values', () => {
    const onChange = vi.fn()
    render(<DateInput value="2026-12-04" onChange={onChange} />)

    const input = screen.getByPlaceholderText('DD/MM/YYYY')
    expect(input).toHaveValue('04/12/2026')

    fireEvent.change(input, { target: { value: '13/11/2026' } })
    expect(onChange).toHaveBeenCalledWith('2026-11-13')
  })

  it('marks impossible dates invalid without changing the saved value', () => {
    const onChange = vi.fn()
    render(<DateInput value="2026-12-04" onChange={onChange} />)

    const input = screen.getByPlaceholderText('DD/MM/YYYY')
    fireEvent.change(input, { target: { value: '31/02/2026' } })

    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(onChange).not.toHaveBeenCalled()
  })
})
