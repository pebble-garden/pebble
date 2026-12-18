import { AvailabilityWindowsSchema, ScheduleSchema, type AvailabilityWindow, type SaveSchedule } from '../../../../shared/schedule'
import { authorizedRequest } from '../../auth/authorizedRequest'

/** The time zone the user's free times are in, whether a time both are free may be shown on cards, and the free times. */
export const scheduleClient = {
  schedule: (signal?: AbortSignal) => authorizedRequest('/api/schedule', ScheduleSchema, { signal }),
  saveSchedule: (value: SaveSchedule, signal?: AbortSignal) => authorizedRequest('/api/schedule', ScheduleSchema, { method: 'PUT', body: value, signal }),
  windows: (signal?: AbortSignal) => authorizedRequest('/api/schedule/windows', AvailabilityWindowsSchema, { signal }),
  saveWindows: (windows: AvailabilityWindow[], signal?: AbortSignal) =>
    authorizedRequest('/api/schedule/windows', AvailabilityWindowsSchema, { method: 'PUT', body: { windows }, signal }),
}
