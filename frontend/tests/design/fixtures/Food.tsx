// Food sample: real Stony Brook menus for one Tuesday, seen at 11:15 AM, with the dining service's own
// photos. They load from its servers, so they are missing offline. Dining hall meal times are the
// published ones. Restaurant hours are the latest found online and may be out of date.
import { useState, type MouseEvent } from 'react'
import { Button, Icon, IconButton, MediaImage, Modal, PhotoViewer } from '@pebble/ui'
import '@fontsource-variable/dm-sans/wght-italic.css'
import menu from './menu.json'
import './food.css'

type Meal = 'Breakfast' | 'Lunch' | 'Dinner'
type Dish = { name: string; calories?: number; diets: string[]; allergens: string[]; ingredients?: string; photo?: string }
type Station = { name: string; dishes: Dish[] }
type Place = {
  name: string; building?: string; hours?: string[]; cover?: string
  meals?: Record<Meal, Station[]>; also?: Station[]; dishes?: Dish[]
}

const now = '11:15'
const periods: { meal: Meal; until: string }[] = [
  { meal: 'Breakfast', until: '11:00' }, { meal: 'Lunch', until: '16:00' }, { meal: 'Dinner', until: '21:00' },
]
const current = periods.find(({ until }) => now < until)!
const places = menu.places as Place[]
const diets = ['All', 'Vegetarian', 'Vegan', 'Halal']
const clock = (time: string) => new Date(`${menu.date}T${time}`).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })

// The kitchens type some names in lowercase. Match the rest of the menu.
const small = /^(and|with|on|in|of|a|la|w\/)$/
const tidy = (name: string) => (/[A-Z]/.test(name) ? name
  : name.split(' ').map((word, i) => i && small.test(word) ? word : word[0].toUpperCase() + word.slice(1)).join(' ')).replaceAll("'", '’').replaceAll('*', '')

// Things that go on a dish come after the dishes, and never stand for the place.
const topping = /^(sour cream|shredded|diced|sliced|flour tortilla|fried corn tortilla|potato roll|demi-glace|baby spinach|sausage pork|pork bacon$|scrambled egg whites)|(cheddar|american|swiss|cheese) (cheese|sauce)$|^[\w-]+( [\w-]+)? sauce$/i
const rank = (dish: Dish) => topping.test(dish.name) ? 2 : dish.photo ? 0 : 1

/** What a place serves at a meal, dishes with a photo first. */
function stationsOf(place: Place, meal: Meal, diet: string): Station[] {
  const all = place.meals ? [...place.meals[meal], ...(meal === 'Breakfast' ? [] : place.also ?? [])] : [{ name: '', dishes: place.dishes ?? [] }]
  return all.map(({ name, dishes }) => ({
    name, dishes: dishes.filter(dish => diet === 'All' || dish.diets.includes(diet)).sort((a, b) => rank(a) - rank(b)),
  })).filter(({ dishes }) => dishes.length)
}

/** The dishes that stand for a place: one from each station, or the first few at a restaurant. */
function highlights(place: Place, diet: string) {
  const stations = stationsOf(place, current.meal, diet)
  const picks = stations.length > 1 ? stations.map(({ dishes }) => dishes[0]) : stations[0]?.dishes ?? []
  return [...picks].sort((a, b) => Number(b.name === place.cover) - Number(a.name === place.cover))
}

const isOpen = ({ meals, hours }: Place) => !!meals || (!!hours && hours[0] <= now && now < hours[1])
const opensLater = ({ hours }: Place) => !!hours && now < hours[0]

function when(place: Place) {
  if (place.meals) return `${current.meal}, until ${clock(current.until)}`
  if (!place.hours) return place.building
  return isOpen(place) ? `${place.building}, until ${clock(place.hours[1])}` : `${place.building}, opens at ${clock(place.hours[0])}`
}

const facts = ({ calories, diets }: Dish) =>
  [calories !== undefined && `${calories} calories`, diets.includes('Vegan') ? 'Vegan' : diets[0]].filter(Boolean).join(', ')
const list = (dishes: Dish[], count: number) => dishes.slice(0, count).map(({ name }) => tidy(name)).join(', ')

/** A dish's photo, which opens larger. Without one, a place shows its first letter, as event groups do. */
function DishPhoto({ dish, letter, onZoom }: { dish?: Dish; letter?: string; onZoom: (dish: Dish) => void }) {
  const [failed, setFailed] = useState(false)
  if (!dish?.photo || failed) return letter ? <span className="food-pic" aria-hidden="true">{letter}</span> : null
  return (
    <button type="button" className="food-pic" aria-haspopup="dialog" aria-label={`Enlarge photo of ${tidy(dish.name)}`} onClick={() => onZoom(dish)}>
      <MediaImage src={dish.photo} alt="" loading="lazy" referrerPolicy="no-referrer" onError={() => setFailed(true)} />
    </button>
  )
}

/** Whether a click missed the picture. Its box is larger than it is, so measure what shows. */
function missedPhoto({ currentTarget, clientX, clientY }: MouseEvent) {
  const image = currentTarget.querySelector('img')
  if (!image?.naturalWidth) return true
  const { left, top, width, height } = image.getBoundingClientRect()
  const scale = Math.min(width / image.naturalWidth, height / image.naturalHeight)
  return Math.abs(clientX - left - width / 2) > image.naturalWidth * scale / 2
    || Math.abs(clientY - top - height / 2) > image.naturalHeight * scale / 2
}

type PlaceProps = { place: Place; diet: string; onOpen: () => void; onZoom: (dish: Dish) => void }

function LeadCard({ place, diet, onOpen, onZoom }: PlaceProps) {
  const dishes = highlights(place, diet)
  return (
    <div className="food-lead">
      <div className="food-strip">
        {dishes.filter(({ photo }) => photo).slice(0, 3).map(dish => <DishPhoto key={dish.name} dish={dish} onZoom={onZoom} />)}
      </div>
      <button type="button" className="food-copy" aria-haspopup="dialog" onClick={onOpen}>
        <strong>{place.name}</strong><em>{when(place)}</em><span>{list(dishes, 3)}</span>
      </button>
    </div>
  )
}

function PlaceRow({ place, diet, onOpen, onZoom }: PlaceProps) {
  const dishes = highlights(place, diet)
  return (
    <div className="food-row">
      <DishPhoto dish={dishes.find(({ photo }) => photo)} letter={place.name[0]} onZoom={onZoom} />
      <button type="button" className="food-copy" aria-haspopup="dialog" onClick={onOpen}>
        <strong>{place.name}</strong><i>{when(place)}</i><span>{list(dishes, 2)}</span>
      </button>
    </div>
  )
}

/** One place's full menu. A dish opens in place to show what is in it. */
function PlaceMenu({ place, diet, onClose, onZoom }: { place: Place; diet: string; onClose: () => void; onZoom: (dish: Dish) => void }) {
  const [meal, setMeal] = useState(current.meal)
  const stations = stationsOf(place, meal, diet)
  return (
    <Modal title={place.name} backLabel="Back" className="food-menu" close={onClose}>
      {place.meals ? <div className="food-tabs" role="group" aria-label="Meal">
        {periods.map(period => <button key={period.meal} type="button" aria-pressed={period.meal === meal} onClick={() => setMeal(period.meal)}>{period.meal}</button>)}
      </div> : <p>{when(place)}</p>}
      {stations.map(({ name, dishes }) => (
        <section key={meal + name} aria-label={name || 'Menu'}>
          {name && <h3>{tidy(name)}</h3>}
          {dishes.map(dish => (
            <div key={dish.name} className="food-dish">
              <details>
                <summary>
                  <span className="food-copy"><strong>{tidy(dish.name)}</strong><span>{facts(dish)}</span></span>
                  <Icon name="ChevronDown" />
                </summary>
                <p>{dish.allergens.length ? `Contains ${dish.allergens.join(', ').toLowerCase()}` : 'No allergens listed'}</p>
                {dish.ingredients && <p>Ingredients: {dish.ingredients.replaceAll('^', '')}</p>}
              </details>
              <DishPhoto dish={dish} onZoom={onZoom} />
            </div>
          ))}
        </section>
      ))}
      {!stations.length && <p>Nothing marked {diet.toLowerCase()} for {meal.toLowerCase()}.</p>}
    </Modal>
  )
}

/** The Food tab's one filter, in the same box as Friends preferences. */
export function DietFilter({ value, onChange }: { value: string; onChange: (diet: string) => void }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null)
  const close = () => setAnchor(null)
  return <>
    <IconButton icon="DiscoveryPreferences" label="Diet" aria-haspopup="dialog" aria-expanded={!!anchor} onClick={event => setAnchor(event.currentTarget)} />
    {anchor && <Modal anchor={anchor} title="Diet" className="food-diet" close={close}>
      <Button variant="ghost" onClick={close}>Done</Button>
      <div role="group" aria-label="Show dishes that are">
        {diets.map(diet => <button key={diet} type="button" aria-pressed={diet === value} onClick={() => onChange(diet)}>{diet}</button>)}
      </div>
    </Modal>}
  </>
}

export function Food({ diet }: { diet: string }) {
  const [picked, setPicked] = useState<Place | null>(null)
  const [zoomed, setZoomed] = useState<Dish | null>(null)
  const serving = places.filter(place => highlights(place, diet).length)
  const [lead, ...rest] = serving
  const groups = [
    { title: 'Open now', items: rest.filter(isOpen) },
    { title: 'Opening later', items: rest.filter(opensLater) },
    { title: 'Hours not listed', items: rest.filter(({ meals, hours }) => !meals && !hours) },
  ]
  return (
    <div className="food">
      <p className="example-filters" role="status">{diet !== 'All' && `${diet} dishes`}</p>
      <LeadCard key={diet} place={lead} diet={diet} onOpen={() => setPicked(lead)} onZoom={setZoomed} />
      {groups.map(({ title, items }) => items.length > 0 && (
        <section key={title}>
          <h2>{title}</h2>
          {items.map(place => <PlaceRow key={diet + place.name} place={place} diet={diet} onOpen={() => setPicked(place)} onZoom={setZoomed} />)}
        </section>
      ))}
      <p className="food-credit">Menus and photos from Stony Brook Campus Dining</p>
      {picked && <PlaceMenu place={picked} diet={diet} onClose={() => setPicked(null)} onZoom={setZoomed} />}
      {zoomed && <div className="food-zoom" onClick={event => { if (missedPhoto(event)) setZoomed(null) }}>
        <PhotoViewer src={zoomed.photo!} alt={tidy(zoomed.name)} onClose={() => setZoomed(null)}
          actions={<p className="food-caption"><strong>{tidy(zoomed.name)}</strong>{facts(zoomed)}</p>} />
      </div>}
    </div>
  )
}
