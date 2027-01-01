// Catalog fixtures from the offline prototype, with fixed local dates for repeatable reviews.
import type { DateSelection } from '@pebble/ui'
import dice from './art/dice.svg'
import skate from './art/skate.svg'
import mic from './art/mic.svg'
import climb from './art/climb.svg'
import piano from './art/piano.svg'
import chess from './art/chess.svg'
import stars from './art/stars.svg'

export const events = [
  { title: 'Board game night', date: '2027-01-05', time: 'Tue, Jan 5 · 6 PM', place: 'Student Union', organizer: 'Board Game Club', artwork: dice, type: 'Games', tags: ['Free', 'Come alone'] },
  { title: 'Ice skating under the stars', date: '2027-01-08', time: 'Fri, Jan 8 · 7 PM', place: 'Recreation Center', organizer: 'Campus Recreation', artwork: skate, type: 'Sports', tags: ['Beginner friendly'] },
  { title: 'Open mic night', date: '2027-01-09', time: 'Sat, Jan 9 · 8 PM', place: 'University Café', organizer: 'Open Mic Collective', artwork: mic, type: 'Music', tags: ['Free', 'Come alone'] },
  { title: 'Beginner climbing night', date: '2027-01-10', time: 'Sun, Jan 10 · 5 PM', place: 'Bouldering wall', organizer: 'Climbing Club', artwork: climb, type: 'Sports', tags: ['Beginner friendly', 'Free'] },
  { title: 'Jazz in the lobby', date: '2027-01-14', time: 'Thu, Jan 14 · 4 PM', place: 'Staller Center', organizer: 'Jazz Ensemble', artwork: piano, type: 'Music', tags: ['Free'] },
  { title: 'Casual chess and cocoa', date: '2027-01-15', time: 'Fri, Jan 15 · 6 PM', place: 'Melville Library', organizer: 'Chess Club', artwork: chess, type: 'Games', tags: ['Free', 'Beginner friendly'] },
  { title: 'Stargazing night', date: '2027-01-18', time: 'Mon, Jan 18 · 8 PM', place: 'Physics roof', organizer: 'Astronomy Club', artwork: stars, type: 'Outdoors', tags: ['Come alone'] },
]

export type Filters = { dates: DateSelection; types: string[]; tags: string[] }
export const emptyFilters: Filters = { dates: [], types: [], tags: [] }

export function matches(query: string, { dates, types, tags }: Filters) {
  const words = query.toLowerCase().trim().split(/\s+/)
  return events.filter(event => {
    const text = [event.title, event.place, event.organizer, event.type, event.time, ...event.tags].join(' ').toLowerCase()
    return words.every(word => text.includes(word)) &&
      (!dates.length || (event.date >= dates[0] && event.date <= (dates[1] ?? dates[0]))) &&
      (!types.length || types.includes(event.type)) && tags.every(tag => event.tags.includes(tag))
  })
}
