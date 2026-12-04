import { afterEach, describe, expect, it, vi } from 'vitest'
import ExcelJS from 'exceljs'
import { downloadBookingsWorkbook } from '../src/lib/excel'

describe('booking workbook export', () => {
  let downloadedBlob

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('exports complete booking details and the supplied result set', async () => {
    const link = { click: vi.fn(), remove: vi.fn() }
    downloadedBlob = null
    class CapturedBlob {
      constructor(parts) {
        this.parts = parts
      }
    }

    vi.stubGlobal('Blob', CapturedBlob)
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn((blob) => {
        downloadedBlob = blob
        return 'blob:bookings'
      }),
      revokeObjectURL: vi.fn(),
    })
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => link),
    })

    await downloadBookingsWorkbook(
      [
        {
          registration_no: 'MFM-20261202-0001',
          guest_name: 'Primary guest',
          room_id: '101',
          room: { room_id: '101', branch_id: 'Main' },
          check_in_at: '2026-12-02T10:00:00Z',
          check_out_at: '2026-12-03T05:30:00Z',
          checked_out_at: '2026-12-03T06:00:00Z',
          checked_out_by: 'staff-1',
          amount: '12500.00',
          currency: 'LKR',
          payment_status: 'online_payment',
          terms_accepted: true,
          terms_version: '2026-01',
          created_by: 'staff-1',
          bill_media_id: 'bill-media',
          signature_media_id: 'signature-media',
          guests: [{ name: 'Additional guest', id_number: '987654321V' }],
        },
      ],
      new Map([['staff-1', 'Front desk']]),
    )

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(downloadedBlob.parts[0])
    const sheet = workbook.getWorksheet('Bookings')

    expect(sheet.rowCount).toBe(2)
    expect(sheet.getCell('A2').value).toBe('MFM-20261202-0001')
    expect(sheet.getCell('L2').value).toBe('Additional guest (987654321V)')
    expect(sheet.getCell('O2').value).toBeInstanceOf(Date)
    expect(sheet.getCell('O2').numFmt).toBe('dd/mm/yyyy hh:mm')
    expect(sheet.getCell('R2').value).toBe('Online payment')
    expect(sheet.getCell('V2').value).toBe('Front desk')
    expect(link.click).toHaveBeenCalledOnce()
  })

  it('rejects empty result sets instead of downloading an empty workbook', async () => {
    await expect(downloadBookingsWorkbook([])).rejects.toThrow('There are no bookings to export.')
  })
})
