import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import CountryCodeSelect from '../src/components/CountryCodeSelect'

describe('CountryCodeSelect', () => {
  it('shows a real flag and lets the user search and select a calling code', () => {
    render(<CountryCodeSelect id="phone-country-code" label="Phone" />)

    const trigger = screen.getByRole('button', { name: 'Phone country code: Sri Lanka +94' })
    expect(trigger.querySelector('img')).toHaveAttribute('src', expect.stringContaining('lk'))

    fireEvent.click(trigger)
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search Phone country codes' }), {
      target: { value: 'portugal' },
    })

    const options = screen.getByRole('listbox', { name: 'Phone country calling codes' })
    const portugal = within(options).getByRole('option', { name: /Portugal.*\+351/ })
    expect(portugal.querySelector('img')).toHaveAttribute('src', expect.stringContaining('pt'))
    fireEvent.click(portugal)

    expect(screen.getByRole('button', { name: 'Phone country code: Portugal +351' })).toBeVisible()
  })
})
