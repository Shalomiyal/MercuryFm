export function isRoomCleaningTask(task) {
  return Boolean(task?.room_id)
}
