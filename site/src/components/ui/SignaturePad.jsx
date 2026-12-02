import { useCallback, useEffect, useRef, useState } from 'react'
import SignatureCanvas from 'react-signature-canvas'

function createTrimmedPng(canvas) {
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Unable to read the signature canvas.')

  const { width, height } = canvas
  const pixels = context.getImageData(0, 0, width, height).data
  let minX = width
  let minY = height
  let maxX = -1
  let maxY = -1

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] === 0) continue
      minX = Math.min(minX, x)
      minY = Math.min(minY, y)
      maxX = Math.max(maxX, x)
      maxY = Math.max(maxY, y)
    }
  }

  if (maxX < minX || maxY < minY) {
    throw new Error('Please sign inside the box before saving.')
  }

  const pixelRatio = Math.max(canvas.width / canvas.clientWidth || 1, 1)
  const padding = Math.round(12 * pixelRatio)
  const left = Math.max(0, minX - padding)
  const top = Math.max(0, minY - padding)
  const right = Math.min(width, maxX + padding + 1)
  const bottom = Math.min(height, maxY + padding + 1)
  const output = document.createElement('canvas')
  output.width = right - left
  output.height = bottom - top

  const outputContext = output.getContext('2d')
  if (!outputContext) throw new Error('Unable to prepare the signature image.')
  outputContext.fillStyle = '#fff'
  outputContext.fillRect(0, 0, output.width, output.height)
  outputContext.drawImage(canvas, left, top, output.width, output.height, 0, 0, output.width, output.height)

  return new Promise((resolve, reject) => {
    output.toBlob((blob) => {
      if (blob) resolve(blob)
      else reject(new Error('Unable to export the signature image.'))
    }, 'image/png')
  })
}

export default function SignaturePad({ open, onSave, onClose }) {
  const signatureRef = useRef(null)
  const canvasContainerRef = useRef(null)
  const previewUrlRef = useRef(null)
  const [hasSignature, setHasSignature] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const [saveError, setSaveError] = useState('')

  const resizeCanvas = useCallback((preserve = true) => {
    const signature = signatureRef.current
    const container = canvasContainerRef.current
    if (!signature || !container) return

    const canvas = signature.getCanvas()
    const { width, height } = container.getBoundingClientRect()
    if (!width || !height) return

    const points = preserve && !signature.isEmpty() ? signature.toData() : []
    const pixelRatio = Math.max(window.devicePixelRatio || 1, 1)
    canvas.width = Math.round(width * pixelRatio)
    canvas.height = Math.round(height * pixelRatio)
    canvas.getContext('2d')?.scale(pixelRatio, pixelRatio)
    if (points.length > 0) signature.fromData(points)
  }, [])

  useEffect(() => {
    if (!open) return undefined

    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    const onResize = () => resizeCanvas(true)
    const animationFrame = window.requestAnimationFrame(() => {
      signatureRef.current?.clear()
      setHasSignature(false)
      setSaveError('')
      resizeCanvas(false)
    })
    window.addEventListener('resize', onResize)

    const observer = typeof ResizeObserver === 'undefined'
      ? null
      : new ResizeObserver(onResize)
    if (observer && canvasContainerRef.current) {
      observer.observe(canvasContainerRef.current)
    }

    return () => {
      window.cancelAnimationFrame(animationFrame)
      window.removeEventListener('resize', onResize)
      observer?.disconnect()
      document.body.style.overflow = previousOverflow
    }
  }, [open, resizeCanvas])

  useEffect(() => () => {
    if (previewUrlRef.current) URL.revokeObjectURL(previewUrlRef.current)
  }, [])

  const handleSave = async () => {
    const signature = signatureRef.current
    if (!signature || signature.isEmpty() || isSaving) return

    setIsSaving(true)
    setSaveError('')
    let previewUrl = null
    try {
      const blob = await createTrimmedPng(signature.getCanvas())
      previewUrl = URL.createObjectURL(blob)
      await onSave(blob, previewUrl)

      const previousPreviewUrl = previewUrlRef.current
      previewUrlRef.current = previewUrl
      previewUrl = null
      if (previousPreviewUrl) URL.revokeObjectURL(previousPreviewUrl)
      onClose()
    } catch (error) {
      if (previewUrl) URL.revokeObjectURL(previewUrl)
      setSaveError(error instanceof Error ? error.message : 'Unable to save the signature.')
    } finally {
      setIsSaving(false)
    }
  }

  if (!open) return null

  return (
    <div className="signature-pad-overlay">
      <section
        className="signature-pad-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="signature-pad-title"
        aria-describedby="signature-pad-hint"
        tabIndex={-1}
      >
        <div className="signature-pad-heading">
          <div>
            <h2 id="signature-pad-title">Customer Signature</h2>
            <p id="signature-pad-hint">Please sign inside the box</p>
          </div>
          <button
            className="icon-button"
            type="button"
            aria-label="Close signature pad"
            data-dialog-close
            onClick={onClose}
          >
            X
          </button>
        </div>

        <div className="signature-pad-canvas-wrap" ref={canvasContainerRef}>
          <SignatureCanvas
            ref={signatureRef}
            clearOnResize={false}
            penColor="#172033"
            canvasProps={{
              className: 'signature-pad-canvas',
              'aria-label': 'Signature drawing area',
            }}
            onEnd={() => {
              setHasSignature(true)
              setSaveError('')
            }}
          />
        </div>

        {saveError && <p className="signature-pad-error" role="alert">{saveError}</p>}

        <div className="signature-pad-actions">
          <button
            className="secondary-button"
            type="button"
            onClick={() => {
              signatureRef.current?.clear()
              setHasSignature(false)
              setSaveError('')
            }}
            disabled={!hasSignature || isSaving}
          >
            Clear
          </button>
          <button
            className="secondary-button"
            type="button"
            data-dialog-close
            onClick={onClose}
            disabled={isSaving}
          >
            Close
          </button>
          <button
            className="primary-button"
            type="button"
            onClick={handleSave}
            disabled={!hasSignature || isSaving}
          >
            {isSaving ? 'Saving...' : 'Save'}
          </button>
        </div>
      </section>
    </div>
  )
}
