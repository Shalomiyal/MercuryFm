import { afterEach, describe, expect, it, vi } from 'vitest'
import ExcelJS from 'exceljs'
import { downloadTaskTrackingWorkbook } from '../src/lib/excel'

describe('task tracking workbook export', () => {
  let downloadedBlob

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('exports all matching tasks with status, schedule, run, media, and custom-field details', async () => {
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
        return 'blob:task-tracking'
      }),
      revokeObjectURL: vi.fn(),
    })
    vi.stubGlobal('document', {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => link),
    })

    await downloadTaskTrackingWorkbook([
      {
        id: 21,
        assignmentId: 31,
        task_name: 'Clean room',
        staffName: 'Front desk',
        workDate: '2026-12-02',
        branch: 'Main',
        room: '101',
        start_by: '09:00',
        finish_by: '10:00',
        run: {
          state: 'completed',
          started_at: '2026-12-02T03:05:00Z',
          finished_at: '2026-12-02T03:45:00Z',
          start_photo_id: 'photo-1',
          finish_video_id: null,
        },
        fields: [{ field_name: 'Room note', field_value: 'Replace towels' }],
      },
      {
        id: 22,
        assignmentId: 32,
        task_name: 'Inspect room',
        staffName: 'Night staff',
        workDate: '2026-12-02',
        run: null,
        fields: [{ field_name: 'Room note', field_value: 'Check the window' }],
      },
    ])

    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(downloadedBlob.parts[0])
    const sheet = workbook.getWorksheet('Task Tracking')

    expect(sheet.rowCount).toBe(3)
    expect(sheet.getCell('C2').value).toBe('Clean room')
    expect(sheet.getCell('D2').value).toBe('Completed')
    expect(sheet.getCell('E2').value).toBe('Front desk')
    expect(sheet.getCell('F2').value).toBe('02/12/2026')
    expect(sheet.getCell('K2').value).toBeInstanceOf(Date)
    expect(sheet.getCell('M2').value).toBe('Available')
    expect(sheet.getCell('N2').value).toBe('Not available')
    expect(sheet.getCell('O2').value).toBe('Replace towels')
    expect(sheet.getCell('D3').value).toBe('Not started')
    expect(sheet.getCell('O3').value).toBe('Check the window')
    expect(link.click).toHaveBeenCalledOnce()
  })

  it('rejects empty result sets instead of downloading an empty workbook', async () => {
    await expect(downloadTaskTrackingWorkbook([])).rejects.toThrow(
      'There are no matching tasks to export.',
    )
  })
})
