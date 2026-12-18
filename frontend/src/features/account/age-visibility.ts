import { adultOn, datingCampusDate } from '../../../../shared/dating'

// Presentation guards only: the API decides who is admitted. Age is judged on the campus date, as
// the API judges it, and an unknown birthday never counts as an adult's.
export function canShowDating(birthdate: unknown) {
  return meetsMinimumAge(birthdate)
}

export function meetsMinimumAge(birthdate: unknown) {
  const today = datingCampusDate(new Date())
  return today !== null && adultOn(birthdate, today)
}
