import { useState } from 'react'
import {
  AvatarGroup, Button, Chip, DatePicker, EmptyState, EventRow, FilterPanel, IconButton,
  Modal, SearchBar, Section, SegmentedControl, Stack,
} from '@pebble/ui'
import { emptyFilters, events, matches, type Filters } from './events'
import eggs from './art/eggs.svg'
import bowl from './art/bowl.svg'
import cup from './art/cup.svg'
import slice from './art/slice.svg'

const types = [...new Set(events.map(event => event.type))]
const tags = [...new Set(events.flatMap(event => event.tags))]
const dates = events.map(event => event.date)

function Options({ label, choices, selected, onChange }: {
  label: string; choices: string[]; selected: string[]; onChange: (values: string[]) => void
}) {
  return (
    <details>
      <summary>{label}</summary>
      {choices.map(choice => (
        <Chip key={choice} selected={selected.includes(choice)} onClick={() => onChange(
          selected.includes(choice) ? selected.filter(item => choice !== item) : [...selected, choice],
        )}>{choice}</Chip>
      ))}
    </details>
  )
}

function summarize({ dates, types, tags }: Filters) {
  return [dates.join(' – '), ...types, ...tags].filter(Boolean).join(' · ')
}

function Food() {
  return (
    <>
      <div className="example-food">
        <img alt="" src={eggs} />
        <h2>East Side Dining</h2>
        <p>Breakfast until 11 AM</p>
      </div>
      <Section title="Open now">
        <EventRow title="West Side Dining" time="Until 10:30 AM" place="West Campus"
          organizer="Oats and breakfast burritos" artwork={<img alt="" src={bowl} />} />
        <EventRow title="Library café" time="Until 8 PM" place="Melville Library"
          organizer="Coffee, bagels and muffins" artwork={<img alt="" src={cup} />} />
      </Section>
      <Section title="Opening later">
        <EventRow title="Student Union" time="Opens at 11 AM" place="Union lobby"
          organizer="Pizza and salads" artwork={<img alt="" src={slice} />} />
      </Section>
    </>
  )
}

export function EventExample() {
  const [tab, setTab] = useState('Events')
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [committed, setCommitted] = useState(emptyFilters)
  const [draft, setDraft] = useState(emptyFilters)
  const [picked, setPicked] = useState<typeof events[number] | null>(null)
  const visible = matches(query, committed)
  const count = matches(query, draft).length
  const weeks = [
    { title: 'Next week', through: '2027-01-10' },
    { title: 'Jan 11 to 17', through: '2027-01-17' },
    { title: 'Jan 18 to 24', through: '2027-01-24' },
  ]
  return (
    <>
      <h1 className="sr-only">{tab}</h1>
      <div className="example-tools">
        {searching ? <SearchBar autoFocus label="Search events" value={query} onChange={setQuery} />
          : <SegmentedControl label="Campus" value={tab} onChange={setTab}
            options={['Events', 'Food'].map(label => ({ label, value: label }))} />}
        {tab === 'Events' && <>
          <IconButton icon={searching ? 'Skip' : 'Search'} label={searching ? 'Close search' : 'Search'}
            onClick={() => { setSearching(!searching); setQuery('') }} />
          <IconButton icon="DiscoveryPreferences" label="Filter events" aria-expanded={!!anchor} aria-haspopup="dialog"
            onClick={event => { setDraft(committed); setAnchor(event.currentTarget) }} />
        </>}
      </div>
      {tab === 'Food' ? <Food /> : <>
        {summarize(committed) && <p className="example-filters">{summarize(committed)}</p>}
        {weeks.map(({ title, through }, i) => {
          const items = visible.filter(item => item.date > (weeks[i - 1]?.through ?? '') && item.date <= through)
          return items.length ? <Section title={title} key={title}>
            {items.map(item => <EventRow key={item.title} {...item} artwork={<img alt="" src={item.artwork} />} onOpen={() => setPicked(item)} />)}
          </Section> : null
        })}
        {!visible.length && <EmptyState icon="Search" title="No events match" action={
          <Button variant="secondary" onClick={() => { setQuery(''); setCommitted(emptyFilters) }}>Clear search and filters</Button>
        } />}
      </>}
      {anchor && <FilterPanel title="Filters" anchor={anchor} onClose={() => setAnchor(null)}
        onClear={summarize(draft) ? () => setDraft(emptyFilters) : undefined}
        onApply={() => { setCommitted(draft); setAnchor(null) }} applyLabel={`Show ${count} event${count === 1 ? '' : 's'}`}>
        <Stack gap="sm" className="example-options">
          <details>
            <summary>Date</summary>
            <DatePicker initialDay={dates[0]} value={draft.dates} marked={dates} onChange={dates => setDraft({ ...draft, dates })} />
          </details>
          <Options label="Event types" choices={types} selected={draft.types} onChange={types => setDraft({ ...draft, types })} />
          <Options label="Event tags" choices={tags} selected={draft.tags} onChange={tags => setDraft({ ...draft, tags })} />
        </Stack>
      </FilterPanel>}
      {picked && <Modal title={picked.title} close={() => setPicked(null)}>
        <Stack>
          <img className="example-cover" src={picked.artwork} alt="" />
          <AvatarGroup count={7} people={[{ name: 'Alex', url: '/samples/alex.jpg' }, { name: 'Kai' }]} />
          <strong>{picked.time}</strong><span>{picked.place}</span><span>{picked.organizer}</span>
        </Stack>
      </Modal>}
    </>
  )
}
