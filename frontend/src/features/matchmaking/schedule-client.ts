import { ScheduleSchema, type SaveSchedule } from '../../../../shared/schedule'
import { authorizedRequest } from '../../auth/authorizedRequest'

/** The time zone the user's free times are in, and whether a time both are free may be shown on cards. */
export const scheduleClient = {
  schedule: (signal?: AbortSignal) => authorizedRequest('/api/schedule', ScheduleSchema, { signal }),
  saveSchedule: (value: SaveSchedule, signal?: AbortSignal) => authorizedRequest('/api/schedule', ScheduleSchema, { method: 'PUT', body: value, signal }),
}
