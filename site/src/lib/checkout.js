export function matchesCheckout(task, room) {
  const checkout = task.daily_task_field_values?.find(
    (field) => field.field_name === '__checkout__',
  )?.field_value
  return Date.parse(checkout) === Date.parse(room.status_time)
}
