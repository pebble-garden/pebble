import { useState } from 'react'
import { useLocation } from 'react-router'
import type { Meta, StoryObj } from '@storybook/react-vite'
import {
  Badge, BottomNavigation, Button, Icon, IconButton, MediaImage, Modal, Page, PageHeader,
  PersonRow, PhotoViewer, Popover, ProfileCard, RangeSlider, Section, Stack,
} from '@pebble/ui'
import { EventExample } from './EventExample'
import { events } from './events'
import './screens.css'

const destinations = [
  { label: 'Events', href: '/events', icon: 'Events' },
  { label: 'Discover', href: '/discover', icon: 'Discover' },
  { label: 'Messages', href: '/messages', icon: 'Messages', unread: 2 },
  { label: 'Profile', href: '/profile', icon: 'Profile', photo: '/pebble/maya.jpg' },
]

function Cards({ own }: { own: boolean }) {
  const [index, setIndex] = useState(0)
  const [view, setView] = useState<'photo' | 'event' | null>(null)
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const [age, setAge] = useState<[number, number]>([18, 25])
  const name = own ? 'Maya' : 'Alex'
  const url = own ? '/pebble/maya.jpg' : '/pebble/alex.jpg'
  const event = events[own ? 0 : 3]
  return (
    <>
      <PageHeader title={name} actions={!own &&
        <IconButton label="Friends preferences" icon="DiscoveryPreferences" aria-haspopup="dialog" aria-expanded={!!anchor}
          onClick={e => setAnchor(e.currentTarget)} />} />
      <div className="example-person">
        <p>{own ? 'Biology, junior' : 'Mechanical engineering, senior'}</p>
        <button type="button" aria-label={`View ${name}’s photo`} onClick={() => setView('photo')}>
          <MediaImage alt="" src={url} />
        </button>
      </div>
      <div role="group" aria-label={`Card ${index + 1} of 3`}>
        {index === 0 && <ProfileCard kind="prompt" prompt="We’ll get along if…"
          answer={own ? 'You can teach me a board game without letting me win.' : 'You’ll take the LIRR just for good noodles.'} />}
        {index === 1 && <ProfileCard kind="event" title={event.title} detail={event.time}
          artwork={<img src={event.artwork} alt="" />} onOpen={() => setView('event')} />}
        {index === 2 && <ProfileCard kind="photo" src={url} alt={name} onOpen={() => setView('photo')} />}
        <div className="example-pager">
          <IconButton label="Previous card" icon="Back" disabled={!index} onClick={() => setIndex(index - 1)} />
          {[0, 1, 2].map(i => <span key={i} data-selected={index === i} />)}
          <IconButton label="Next card" icon="ChevronRight" disabled={index === 2} onClick={() => setIndex(index + 1)} />
        </div>
      </div>
      <Section title="About"><p>{own ? 'Ask me about the best dumplings on campus.' : 'Looking for people to climb with and someone to teach me chess.'}</p></Section>
      {anchor && <Popover title="Preferences" anchor={anchor} onClose={() => setAnchor(null)}>
        <Stack>
          <RangeSlider label="Age" min={18} max={40} minGap={2} value={age} onChange={setAge}
            format={n => n === 40 ? '40+' : String(n)} />
          <Button onClick={() => setAnchor(null)}>Done</Button>
        </Stack>
      </Popover>}
      {view === 'photo' && <PhotoViewer src={url} alt={name} onClose={() => setView(null)} />}
      {view === 'event' && <Modal title={event.title} close={() => setView(null)}><p>{event.time} · {event.place}</p></Modal>}
    </>
  )
}

function Inbox() {
  const [chat, setChat] = useState('')
  const people = [
    { name: 'Alex', url: '/pebble/alex.jpg', detail: 'See you at the climbing wall!', unread: 2 },
    { name: 'Kai', detail: 'Should I bring a chessboard?' },
    { name: 'Jordan', detail: 'What time is open mic?' },
  ]
  return <>
    <PageHeader title="Messages" />
    <Section title="Conversations">
      {people.map(person => <PersonRow key={person.name} {...person} onOpen={() => setChat(person.name)}
        trailing={person.unread ? <Badge tone="accent">{person.unread} unread</Badge> : <Icon name="ChevronRight" />} />)}
    </Section>
    {chat && <Modal title={chat} close={() => setChat('')}><p>{people.find(person => person.name === chat)?.detail}</p></Modal>}
  </>
}

function Preview() {
  const { pathname } = useLocation()
  return (
    <Page navigation={<BottomNavigation items={destinations} current={pathname} />}>
      {pathname === '/events' ? <EventExample /> : pathname === '/messages' ? <Inbox /> : <Cards key={pathname} own={pathname === '/profile'} />}
    </Page>
  )
}

export default { title: 'Screens/Mobile', render: () => <Preview /> } satisfies Meta
type Story = StoryObj
export const Events: Story = { parameters: { startPath: '/events' } }
export const Discover: Story = { parameters: { startPath: '/discover' } }
export const Messages: Story = { parameters: { startPath: '/messages' } }
export const Profile: Story = { parameters: { startPath: '/profile' } }
