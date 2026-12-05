// ExcelJS is large, so load it only when an Excel action is used.
import { formatDate, formatPayment } from './format'

async function getExcelJS() {
  const module = await import('exceljs')
  return module.default || module
}

const NAME_HEADERS = new Set(['taskname', 'task', 'name', 'taskdescription'])
const START_HEADERS = new Set(['starttime', 'start', 'startby', 'begins', 'from'])
const FINISH_HEADERS = new Set(['finishtime', 'finish', 'finishby', 'end', 'endtime', 'due', 'to'])
const BRANCH_HEADERS = new Set(['branchid', 'branch', 'branchcode'])
const ROOM_HEADERS = new Set(['roomid', 'room', 'roomnumber', 'roomname'])

function headerKey(value) {
  return String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s_\-.]+/g, '')
}

function cellText(cell) {
  const value = cell?.value
  if (value == null) return ''
  if (typeof value === 'string' || typeof value === 'number') return String(value).trim()
  if (value instanceof Date) {
    return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`
  }
  if (Array.isArray(value.richText)) {
    return value.richText.map((part) => part.text || '').join('').trim()
  }
  if (value.text != null) return String(value.text).trim()
  if (value.result != null) return cellText({ value: value.result })
  return ''
}

function excelTime(cell) {
  const value = cell?.value
  if (value == null) return ''
  if (typeof value === 'number' && value >= 0 && value < 1) {
    const totalMinutes = Math.round(value * 24 * 60)
    const hours = Math.floor(totalMinutes / 60) % 24
    return `${String(hours).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`
  }
  if (value instanceof Date) {
    return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`
  }

  const text = cellText(cell).replace(/\s+/g, ' ')
  const match = text.match(/^(\d{1,2})(?::(\d{2}))?(?::\d{2})?\s*(am|pm)?$/i)
  if (!match) return ''

  let hours = Number(match[1])
  const minutes = Number(match[2] || 0)
  const meridiem = match[3]?.toLowerCase()
  if (meridiem) {
    if (hours < 1 || hours > 12) return ''
    if (meridiem === 'am' && hours === 12) hours = 0
    if (meridiem === 'pm' && hours !== 12) hours += 12
  }
  if (hours > 23 || minutes > 59) return ''
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`
}

function rowCells(row) {
  const cells = []
  for (let index = 1; index <= (row.cellCount || 0); index += 1) {
    cells.push(row.getCell(index))
  }
  return cells
}

async function loadSheet(file) {
  if (!file) throw new Error('Choose an Excel file first.')
  const ExcelJS = await getExcelJS()
  const buffer = await file.arrayBuffer()
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer)
  const sheet = workbook.worksheets.find((item) => item.rowCount > 0) || workbook.worksheets[0]
  if (!sheet) throw new Error('That workbook has no worksheets.')
  const rows = []
  sheet.eachRow((row) => rows.push(row))
  return { sheetName: sheet.name, rows }
}

function findHeader(rows, matcher) {
  for (let index = 0; index < Math.min(rows.length, 10); index += 1) {
    const cells = rowCells(rows[index])
    if (cells.some((cell) => matcher.has(headerKey(cellText(cell))))) return index
  }
  return -1
}

export async function parseTaskWorkbook(file) {
  const { sheetName, rows } = await loadSheet(file)
  const headerIndex = findHeader(rows, NAME_HEADERS)
  if (headerIndex < 0) {
    throw new Error('Add a "Task name" column. Download the sample sheet to see the expected format.')
  }

  const headers = rowCells(rows[headerIndex])
    .map((cell, offset) => ({
      index: offset + 1,
      text: cellText(cell),
      key: headerKey(cellText(cell)),
    }))
    .filter((header) => header.text)

  const nameIndex = headers.find((header) => NAME_HEADERS.has(header.key))?.index
  const startIndex = headers.find((header) => START_HEADERS.has(header.key))?.index
  const finishIndex = headers.find((header) => FINISH_HEADERS.has(header.key))?.index
  if (!finishIndex) {
    throw new Error('Add a "Finish time" column (and optionally "Start time").')
  }

  const seenHeaders = new Set()
  const extraHeaders = headers
    .filter((header) => ![nameIndex, startIndex, finishIndex].includes(header.index))
    .filter((header) => {
      const key = headerKey(header.text)
      if (seenHeaders.has(key)) return false
      seenHeaders.add(key)
      return true
    })

  const tasks = []
  const issues = []
  for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const cells = rowCells(rows[rowIndex])
    const taskName = cellText(cells[nameIndex - 1])
    if (!taskName) continue

    const finishBy = excelTime(cells[finishIndex - 1])
    if (!finishBy) issues.push(`Row ${rowIndex + 1}: finish time is missing or invalid.`)

    tasks.push({
      task_name: taskName,
      start_by: startIndex ? excelTime(cells[startIndex - 1]) : '',
      finish_by: finishBy,
      fields: extraHeaders.map((header) => ({
        field_name: header.text,
        default_value: cellText(cells[header.index - 1]),
      })),
    })
  }

  if (!tasks.length) {
    throw new Error('No task rows were found below the header row.')
  }
  return { sheetName, tasks, issues, customColumns: extraHeaders.map((header) => header.text) }
}

export async function parseRoomsWorkbook(file) {
  const { sheetName, rows } = await loadSheet(file)
  const headerIndex = findHeader(rows, BRANCH_HEADERS)
  if (headerIndex < 0) throw new Error('Add a "branch_id" column to the sheet.')

  const headers = rowCells(rows[headerIndex])
    .map((cell, offset) => ({
      index: offset + 1,
      text: cellText(cell),
      key: headerKey(cellText(cell)),
    }))
    .filter((header) => header.text)

  const branchIndex = headers.find((header) => BRANCH_HEADERS.has(header.key))?.index
  const roomIndex = headers.find((header) => ROOM_HEADERS.has(header.key))?.index
  if (!roomIndex) throw new Error('Add a "room_id" column to the sheet.')

  const parsed = []
  for (let rowIndex = headerIndex + 1; rowIndex < rows.length; rowIndex += 1) {
    const cells = rowCells(rows[rowIndex])
    const branchId = cellText(cells[branchIndex - 1])
    const roomId = cellText(cells[roomIndex - 1])
    if (branchId && roomId) parsed.push({ branch_id: branchId, room_id: roomId })
  }
  if (!parsed.length) throw new Error('No branch/room rows were found below the header row.')
  return { sheetName, rows: parsed }
}

async function downloadWorkbook(workbook, fileName) {
  const buffer = await workbook.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([buffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  }))
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export async function downloadTaskWorkbook() {
  const ExcelJS = await getExcelJS()
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Tasks')
  sheet.addRow(['Task name', 'Start time', 'Finish time', 'Room notes'])
  sheet.addRow(['Vacuum carpet', '09:00', '10:30', 'Check under the bed'])
  sheet.addRow(['Clean bathroom', '10:30', '11:15', 'Replace towels'])
  sheet.getRow(1).font = { bold: true }
  sheet.columns = [
    { width: 26 },
    { width: 14 },
    { width: 14 },
    { width: 32 },
  ]
  return downloadWorkbook(workbook, 'mercuryfm-task-template.xlsx')
}

export async function downloadRoomsWorkbook() {
  const ExcelJS = await getExcelJS()
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Rooms')
  sheet.addRow(['branch_id', 'room_id'])
  sheet.addRow(['downtown', '101'])
  sheet.getRow(1).font = { bold: true }
  sheet.columns = [{ width: 20 }, { width: 16 }]
  return downloadWorkbook(workbook, 'mercuryfm-rooms-template.xlsx')
}

function excelDate(value) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date
}

export async function downloadBookingsWorkbook(bookings, namesById = new Map()) {
  if (!bookings?.length) throw new Error('There are no bookings to export.')

  const ExcelJS = await getExcelJS()
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Bookings')
  sheet.columns = [
    { header: 'Registration No.', key: 'registrationNo', width: 22 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Room', key: 'room', width: 14 },
    { header: 'Branch', key: 'branch', width: 18 },
    { header: 'Guest Name', key: 'guestName', width: 24 },
    { header: 'NIC / Passport', key: 'idNumber', width: 20 },
    { header: 'Telephone', key: 'phone', width: 18 },
    { header: 'Address', key: 'address', width: 32 },
    { header: 'Emergency Contact', key: 'emergencyContact', width: 20 },
    { header: 'Vehicle Registration', key: 'carReg', width: 20 },
    { header: 'Reason for Visit', key: 'visitReason', width: 18 },
    { header: 'Additional Guests', key: 'additionalGuests', width: 36 },
    { header: 'Planned Check-in', key: 'plannedCheckIn', width: 22 },
    { header: 'Planned Checkout', key: 'plannedCheckout', width: 22 },
    { header: 'Actual Checkout', key: 'actualCheckout', width: 22 },
    { header: 'Amount', key: 'amount', width: 16 },
    { header: 'Currency', key: 'currency', width: 12 },
    { header: 'Payment', key: 'payment', width: 16 },
    { header: 'Terms Accepted', key: 'termsAccepted', width: 16 },
    { header: 'Terms Version', key: 'termsVersion', width: 18 },
    { header: 'Checked In By', key: 'checkedInBy', width: 22 },
    { header: 'Checked Out By', key: 'checkedOutBy', width: 22 },
    { header: 'Bill Photo', key: 'billPhoto', width: 14 },
    { header: 'ID Photo', key: 'idPhoto', width: 14 },
    { header: 'Signature', key: 'signature', width: 14 },
    { header: 'Checkout Photo', key: 'checkoutPhoto', width: 16 },
  ]

  for (const booking of bookings) {
    const guests = (booking.guests || [])
      .map((guest) => `${guest.name}${guest.id_number ? ` (${guest.id_number})` : ''}`)
      .join('; ')

    sheet.addRow({
      registrationNo: booking.registration_no || '',
      status: booking.checked_out_at ? 'Checked out' : 'In house',
      room: booking.room?.room_id || booking.room_id || '',
      branch: booking.room?.branch_id || '',
      guestName: booking.guest_name || '',
      idNumber: booking.id_number || '',
      phone: booking.phone || '',
      address: booking.address || '',
      emergencyContact: booking.emergency_contact || '',
      carReg: booking.car_reg || '',
      visitReason: booking.visit_reason || '',
      additionalGuests: guests,
      plannedCheckIn: excelDate(booking.check_in_at),
      plannedCheckout: excelDate(booking.check_out_at),
      actualCheckout: excelDate(booking.checked_out_at),
      amount: Number(booking.amount) || 0,
      currency: booking.currency || 'LKR',
      payment: formatPayment(booking.payment_status),
      termsAccepted: booking.terms_accepted ? 'Yes' : 'No',
      termsVersion: booking.terms_version || '',
      checkedInBy: namesById.get(String(booking.created_by)) || '',
      checkedOutBy: namesById.get(String(booking.checked_out_by)) || '',
      billPhoto: booking.bill_media_id ? 'Available' : 'Not available',
      idPhoto: booking.id_media_id ? 'Available' : 'Not available',
      signature: booking.signature_media_id ? 'Available' : 'Not available',
      checkoutPhoto: booking.check_out_media_id ? 'Available' : 'Not available',
    })
  }

  const header = sheet.getRow(1)
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF9B1C2E' },
  }
  header.alignment = { vertical: 'middle', wrapText: true }
  header.height = 30
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columns.length },
  }

  for (const row of sheet.getRows(2, bookings.length) || []) {
    for (const column of ['plannedCheckIn', 'plannedCheckout', 'actualCheckout']) {
      row.getCell(column).numFmt = 'dd/mm/yyyy hh:mm'
    }
    row.getCell('amount').numFmt = '"LKR" #,##0.00'
    row.alignment = { vertical: 'top', wrapText: true }
  }

  const date = new Date().toISOString().slice(0, 10)
  return downloadWorkbook(workbook, `mercuryfm-bookings-${date}.xlsx`)
}

export async function downloadTaskTrackingWorkbook(tasks) {
  if (!tasks?.length) throw new Error('There are no matching tasks to export.')

  const ExcelJS = await getExcelJS()
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Task Tracking')
  const customFields = [
    ...new Set(tasks.flatMap((task) => (task.fields || []).map((field) => field.field_name))),
  ]
  const columns = [
    { header: 'Task ID', key: 'taskId', width: 14 },
    { header: 'Assignment ID', key: 'assignmentId', width: 16 },
    { header: 'Task', key: 'taskName', width: 28 },
    { header: 'Status', key: 'status', width: 16 },
    { header: 'Staff', key: 'staffName', width: 24 },
    { header: 'Work Date', key: 'workDate', width: 16 },
    { header: 'Branch', key: 'branch', width: 20 },
    { header: 'Room', key: 'room', width: 16 },
    { header: 'Scheduled Start', key: 'scheduledStart', width: 18 },
    { header: 'Scheduled Finish', key: 'scheduledFinish', width: 18 },
    { header: 'Started At', key: 'startedAt', width: 22 },
    { header: 'Finished At', key: 'finishedAt', width: 22 },
    { header: 'Start Photo', key: 'startPhoto', width: 16 },
    { header: 'Finish Video', key: 'finishVideo', width: 16 },
    ...customFields.map((fieldName, index) => ({
      header: fieldName,
      key: `customField${index}`,
      width: 24,
    })),
  ]
  sheet.columns = columns

  for (const task of tasks) {
    const status = !task.run
      ? 'Not started'
      : task.run.state === 'completed'
        ? 'Completed'
        : 'In progress'
    const row = {
      taskId: task.id,
      assignmentId: task.assignmentId,
      taskName: task.task_name || '',
      status,
      staffName: task.staffName || '',
      workDate: task.workDate ? formatDate(task.workDate) : '',
      branch: task.branch || '',
      room: task.room || '',
      scheduledStart: task.start_by || '',
      scheduledFinish: task.finish_by || '',
      startedAt: excelDate(task.run?.started_at),
      finishedAt: excelDate(task.run?.finished_at),
      startPhoto: task.run?.start_photo_id ? 'Available' : 'Not available',
      finishVideo: task.run?.finish_video_id ? 'Available' : 'Not available',
    }

    const fieldValues = new Map((task.fields || []).map((field) => [field.field_name, field.field_value || '']))
    customFields.forEach((fieldName, index) => {
      row[`customField${index}`] = fieldValues.get(fieldName) || ''
    })
    sheet.addRow(row)
  }

  const header = sheet.getRow(1)
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF9B1C2E' },
  }
  header.alignment = { vertical: 'middle', wrapText: true }
  header.height = 30
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: columns.length },
  }

  for (const row of sheet.getRows(2, tasks.length) || []) {
    row.getCell('workDate').numFmt = '@'
    row.getCell('startedAt').numFmt = 'dd/mm/yyyy hh:mm'
    row.getCell('finishedAt').numFmt = 'dd/mm/yyyy hh:mm'
    row.alignment = { vertical: 'top', wrapText: true }
  }

  const date = new Date().toISOString().slice(0, 10)
  return downloadWorkbook(workbook, `mercuryfm-task-tracking-${date}.xlsx`)
}

export async function downloadAttendanceWorkbook(rows) {
  if (!rows?.length) throw new Error('There are no attendance records to export.')

  const ExcelJS = await getExcelJS()
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('Attendance')
  sheet.columns = [
    { header: 'Staff Name', key: 'staffName', width: 24 },
    { header: 'Role', key: 'role', width: 14 },
    { header: 'Date', key: 'date', width: 16 },
    { header: 'Check-In', key: 'checkIn', width: 20 },
    { header: 'Check-Out', key: 'checkOut', width: 20 },
    { header: 'Duration', key: 'duration', width: 14 },
    { header: 'Check-In Location', key: 'checkInLocation', width: 42 },
    { header: 'Check-Out Location', key: 'checkOutLocation', width: 42 },
    { header: 'Note', key: 'note', width: 30 },
    { header: 'Status', key: 'status', width: 24 },
  ]

  for (const row of rows) sheet.addRow(row)

  const header = sheet.getRow(1)
  header.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  header.fill = {
    type: 'pattern',
    pattern: 'solid',
    fgColor: { argb: 'FF9B1C2E' },
  }
  header.alignment = { vertical: 'middle', wrapText: true }
  header.height = 30
  sheet.views = [{ state: 'frozen', ySplit: 1 }]
  sheet.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: 1, column: sheet.columns.length },
  }

  for (const row of sheet.getRows(2, rows.length) || []) {
    row.getCell('date').numFmt = '@'
    row.getCell('checkIn').numFmt = 'dd/mm/yyyy hh:mm'
    row.getCell('checkOut').numFmt = 'dd/mm/yyyy hh:mm'
    row.alignment = { vertical: 'top', wrapText: true }
  }

  const date = new Date().toISOString().slice(0, 10)
  return downloadWorkbook(workbook, `mercuryfm-attendance-${date}.xlsx`)
}
