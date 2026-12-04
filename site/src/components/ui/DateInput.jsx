import { useEffect, useRef, useState } from 'react'
import { formatDate, parseDateInput } from '../../lib/format'

function displayDate(value) {
  return value ? formatDate(value).replace(/^Not set$/, '') : ''
}

function validationMessage(value, min, max) {
  if (!value) return ''
  const parsedDate = parseDateInput(value)
  if (!parsedDate) return 'Enter a valid date in DD/MM/YYYY format.'
  if (min && parsedDate < min) return `Date must be on or after ${displayDate(min)}.`
  if (max && parsedDate > max) return `Date must be on or before ${displayDate(max)}.`
  return ''
}

export default function DateInput({
  value = '',
  onChange,
  onValidityChange,
  min,
  max,
  disabled = false,
  required = false,
  className = '',
  ...inputProps
}) {
  const [text, setText] = useState(() => displayDate(value))
  const textInputRef = useRef(null)
  const pickerRef = useRef(null)
  const lastValueRef = useRef(value)

  useEffect(() => {
    if (value !== lastValueRef.current) {
      setText(displayDate(value))
      lastValueRef.current = value
    }
  }, [value])

  useEffect(() => {
    const message = validationMessage(text, min, max)
    textInputRef.current?.setCustomValidity(message)
    onValidityChange?.(!message)
  }, [max, min, onValidityChange, text])

  function updateFromIsoDate(isoDate) {
    setText(displayDate(isoDate))
    lastValueRef.current = isoDate
    onChange?.(isoDate)
  }

  function handleTextChange(event) {
    const nextText = event.target.value
    const isoDate = parseDateInput(nextText)
    const message = validationMessage(nextText, min, max)
    setText(nextText)
    event.target.setCustomValidity(message)
    onValidityChange?.(!message)
    if (!nextText || (isoDate && !message)) {
      lastValueRef.current = isoDate
      onChange?.(isoDate)
    }
  }

  function handleBlur() {
    const isoDate = parseDateInput(text)
    if (isoDate && !validationMessage(text, min, max)) {
      setText(displayDate(isoDate))
    }
  }

  function openCalendar() {
    const picker = pickerRef.current
    if (typeof picker?.showPicker === 'function') {
      picker.showPicker()
    } else {
      picker?.focus()
    }
  }

  return (
    <span className={`date-input-control ${className}`.trim()}>
      <input
        {...inputProps}
        ref={textInputRef}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="DD/MM/YYYY"
        pattern="\d{1,2}/\d{1,2}/\d{4}"
        maxLength={10}
        value={text}
        min={undefined}
        max={undefined}
        required={required}
        disabled={disabled}
        aria-invalid={Boolean(validationMessage(text, min, max))}
        className="date-input-text"
        onChange={handleTextChange}
        onBlur={handleBlur}
      />
      <button
        type="button"
        className="date-input-calendar-button"
        aria-label="Choose date from calendar"
        disabled={disabled}
        onClick={openCalendar}
      >
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.5" y="5" width="17" height="16" rx="2" />
          <path d="M7.5 3.5v3M16.5 3.5v3M4 9.5h16M8 13h2M14 13h2M8 17h2" />
        </svg>
      </button>
      <input
        ref={pickerRef}
        className="date-input-native"
        type="date"
        lang="en-GB"
        value={value || ''}
        min={min}
        max={max}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => updateFromIsoDate(event.target.value)}
      />
    </span>
  )
}
