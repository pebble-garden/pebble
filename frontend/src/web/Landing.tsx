import { Fragment, type CSSProperties } from 'react'
import { Link } from 'react-router'
import { Avatar, Brand, Icon, IconButton, ProfileCard } from '@pebble/ui'
import { photos } from './photos'
import './landing.css'

const googlePlayUrl = 'https://play.google.com/store/apps'

// Made-up events, without dates so the page never looks out of date.
const outings = [
  { title: 'Board game night', time: 'Tuesday, 6 PM', photo: photos.boardGame },
  { title: 'Beginner climbing night', time: 'Thursday, 5 PM', photo: photos.wall },
  { title: 'Campfire and s’mores', time: 'Friday, 8 PM', photo: photos.campfire },
]

// Cards spread from the middle one, which is the only one with words on it.
function CardFan() {
  const at = (position: number) => ({ '--at': position, '--far': Math.abs(position) }) as CSSProperties
  return (
    <div className="site-fan">
      {([[photos.walk, -2], [photos.pawns, 2], [photos.noodles, -1], [photos.skaters, 1]] as const).map(([photo, position]) => (
        <div key={position} style={at(position)} aria-hidden="true">
          <ProfileCard kind="photo" src={photo} alt="" />
        </div>
      ))}
      <div style={at(0)}>
        <ProfileCard kind="prompt" prompt="We’ll get along if…" answer="You’ll cross town just for good noodles." />
      </div>
    </div>
  )
}

// Each word gets its turn as the statement scrolls to the middle of the screen.
function Statement({ id, lead, children }: { id: string; lead: string; children: string }) {
  const first = lead.split(' ')
  const words = [...first, ...children.split(' ')]
  return (
    <section className="site-say" aria-labelledby={id}>
      <h2 id={id}>
        {words.map((word, index) => (
          <Fragment key={index}>
            <span data-lead={index < first.length || undefined} style={{ '--turn': index / words.length } as CSSProperties}>{word}</span>{' '}
          </Fragment>
        ))}
      </h2>
    </section>
  )
}

// A still of Discover. Its buttons are pictures here, so keep them out of the tab order.
function DiscoverStill() {
  return (
    <div className="site-discover" role="img" aria-label="Example of Discover, showing a made-up student’s name, major and a picture they shared">
      <div inert>
        <div className="site-person">
          <div><strong>Alex, 22</strong><span>Mechanical Engineering, Senior</span></div>
          <IconButton icon="DiscoveryPreferences" label="Friends preferences" />
          <Avatar name="Alex" url="/samples/alex.jpg" />
        </div>
        <div className="site-card">
          <ProfileCard kind="photo" src={photos.climb} alt="" caption="Third try on this route. Got it." />
          <span><Icon name="More" /></span>
          <span><Icon name="Messages" /></span>
        </div>
        <div className="site-dots"><i /><i /><i /><i /><i /></div>
        <div className="site-actions">
          <IconButton icon="Skip" label="Skip" />
          <IconButton icon="AddFriend" label="Add friend" tone="primary" />
        </div>
      </div>
    </div>
  )
}

export function Landing() {
  return (
    <div className="site">
      <header className="site-bar">
        <Brand />
        <nav aria-label="Website"><Link to="/explore">Events</Link></nav>
      </header>

      <main>
        <section className="site-hero" aria-labelledby="site-title">
          <h1 id="site-title"><span>Make friends</span> <span>on campus</span></h1>
          <a className="btn large" id="install" href={googlePlayUrl} target="_blank" rel="noopener noreferrer">Get the Pebble App</a>
          <CardFan />
        </section>

        <Statement id="site-how" lead="Meet one student at a time.">
          Say something about what they love, then go do it together.
        </Statement>

        <div className="site-steps">
          <section className="site-step" aria-labelledby="site-meet">
            <div>
              <h2 id="site-meet">See what they love first</h2>
              <p>People share pictures, answers and events they want to go to. You see one person at a time.</p>
            </div>
            <DiscoverStill />
          </section>

          <section className="site-step" data-wide aria-labelledby="site-go">
            <div>
              <h2 id="site-go">Campus events give you somewhere to go</h2>
              <p>See what’s on each week, and send an event to a friend.</p>
            </div>
            <div className="site-outings" role="group" aria-label="Example events" tabIndex={0}>
              {outings.map(({ title, time, photo }) => (
                <ProfileCard key={title} kind="event" title={title} detail={time} artwork={<img src={photo} alt="" loading="lazy" />} />
              ))}
            </div>
          </section>
        </div>

        <section className="site-together" aria-labelledby="site-who">
          <div>
            <img src={photos.friends} alt="Four friends arm in arm, watching the sunset" loading="lazy" />
            <div>
              <h2 id="site-who">Only students from your campus</h2>
              <p>You join with your school email, everyone is 18 or older, and you both say yes before a chat opens.</p>
            </div>
          </div>
        </section>
      </main>

      <footer className="site-foot">
        <nav aria-label="Policies">
          <Link to="/privacy">Privacy</Link>
          <Link to="/terms">Terms</Link>
        </nav>
      </footer>
    </div>
  )
}
