import { useEffect, useState } from 'react'

const EMPTY_TIME = { hour: '', minute: '', period: '' }
const HOURS = Array.from({ length: 12 }, (_, index) => String(index + 1).padStart(2, '0'))
const MINUTES = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'))

function parseTime(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)/.exec(String(value || ''))
  if (!match) return EMPTY_TIME

  const hour24 = Number(match[1])
  return {
    hour: String(hour24 % 12 || 12).padStart(2, '0'),
    minute: match[2],
    period: hour24 >= 12 ? 'PM' : 'AM',
  }
}

function formatTime({ hour, minute, period }) {
  if (!hour || !minute || !period) return ''

  const hour12 = Number(hour) % 12
  const hour24 = period === 'PM' ? hour12 + 12 : hour12
  return `${String(hour24).padStart(2, '0')}:${minute}`
}

export default function TimeField({ label, value, onChange }) {
  const [time, setTime] = useState(() => parseTime(value))

  useEffect(() => {
    setTime(parseTime(value))
  }, [value])

  function updatePart(part, nextValue) {
    const nextTime = { ...time, [part]: nextValue }
    setTime(nextTime)
    onChange(formatTime(nextTime))
  }

  return (
    <div className="time-field" role="group" aria-label={label}>
      <select
        aria-label={`${label} hour`}
        value={time.hour}
        onChange={(event) => updatePart('hour', event.target.value)}
      >
        <option value="">Hr</option>
        {HOURS.map((hour) => <option key={hour} value={hour}>{hour}</option>)}
      </select>
      <select
        aria-label={`${label} minute`}
        value={time.minute}
        onChange={(event) => updatePart('minute', event.target.value)}
      >
        <option value="">Min</option>
        {MINUTES.map((minute) => <option key={minute} value={minute}>{minute}</option>)}
      </select>
      <select
        aria-label={`${label} AM or PM`}
        value={time.period}
        onChange={(event) => updatePart('period', event.target.value)}
      >
        <option value="">AM/PM</option>
        <option value="AM">AM</option>
        <option value="PM">PM</option>
      </select>
    </div>
  )
}
