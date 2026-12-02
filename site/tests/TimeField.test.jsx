import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import TimeField from '../src/components/ui/TimeField'

describe('TimeField', () => {
  it('lets each time segment be selected separately and emits a 24-hour value', () => {
    const onChange = vi.fn()
    render(<TimeField label="Finish time" value="" onChange={onChange} />)

    fireEvent.change(screen.getByLabelText('Finish time hour'), { target: { value: '04' } })
    fireEvent.change(screen.getByLabelText('Finish time minute'), { target: { value: '31' } })
    fireEvent.change(screen.getByLabelText('Finish time AM or PM'), { target: { value: 'PM' } })

    expect(onChange).toHaveBeenLastCalledWith('16:31')
  })

  it('converts midnight and noon correctly', () => {
    const onChange = vi.fn()
    render(<TimeField label="Start time" value="00:15" onChange={onChange} />)

    expect(screen.getByLabelText('Start time hour').value).toBe('12')
    expect(screen.getByLabelText('Start time AM or PM').value).toBe('AM')

    fireEvent.change(screen.getByLabelText('Start time AM or PM'), { target: { value: 'PM' } })
    expect(onChange).toHaveBeenLastCalledWith('12:15')
  })
})
