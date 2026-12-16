import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { Link, useLocation, useNavigate, useParams, useSearchParams } from "react-router";
import { EventSchema, type LiveEvent } from "../../shared/events";
import { eventRequest, calendarLink, sourceLink } from "../features/events/client";
import {
  detailTime, eventPlace, eventType, eventTypes, eventsQueryKey, groupByDay, isLongRunning, loadAllEvents, matchesSearch,
  matchesWhen, parseType, parseWhen, posterUrl, rowTime, sourceName, typeLabel, whenOptions, type When,
} from "../features/events/directory";
import { EventThumb, Glyph } from "../features/events/EventArt";
import { useCachedLoad } from "../data/useCachedLoad";
import { PullToRefresh } from './PullToRefresh';
import { PageSkeleton } from './loading/PageSkeleton';
import { MediaImage } from './loading/MediaImage';
import { Brand, Modal, ResourceState } from "./common";
import '../features/events/events.css';

/** Re-render once a minute so "Happening now" and today's window stay true. */
function useNow() {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

// Older links used ?category=<source label>; keep them working as a type.
const legacyType = (category: string | null) => {
  const type = category ? eventType(category) : null;
  return type && type !== 'other' ? type : null;
};

export function Events({ publicView = false }: { publicView?: boolean }) {
  const [params, setParams] = useSearchParams();
  const when = parseWhen(params.get("when"));
  const type = parseType(params.get("type")) ?? legacyType(params.get("category"));
  const query = params.get("q") ?? "";
  const [draft, setDraft] = useState(query);
  const [urlQuery, setUrlQuery] = useState(query);
  // Back/Forward can change the URL underneath the field; typing keeps its spaces.
  if (urlQuery !== query) {
    setUrlQuery(query);
    if (draft.trim() !== query) setDraft(query);
  }
  const now = useNow();
  const resource = useCachedLoad(useCallback((signal: AbortSignal) => loadAllEvents(signal), []), eventsQueryKey, 30_000);
  const all = useMemo(() => resource.value?.events ?? [], [resource.value]);
  const types = eventTypes.filter(item => item.key === type || all.some(event => eventType(event.category) === item.key));
  const matches = (event: LiveEvent, window: When) =>
    (!type || eventType(event.category) === type) && matchesWhen(event, window, now) && matchesSearch(event, query);
  const visible = all.filter(event => matches(event, when));
  const groups = groupByDay(visible, now);
  const filtered = when !== "any" || !!type || !!query;
  const base = publicView ? "/explore" : "/events";
  const countId = useId();

  // Navigation commits asynchronously; a second tap before it lands must build on the first.
  const pending = useRef<URLSearchParams | null>(null);
  useEffect(() => { pending.current = null; }, [params]);

  function update(changes: Record<string, string | null>, replace = false) {
    const current = pending.current ?? params;
    const next = new URLSearchParams(current);
    for (const [key, value] of Object.entries(changes)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    next.delete("category");
    next.delete("page");
    if (next.toString() === current.toString()) return;
    pending.current = next;
    setParams(next, { replace });
  }
  const clear = () => { setDraft(""); update({ when: null, type: null, q: null }); };

  const content = (
    <section className="ev-page events-page" aria-labelledby="events-title">
      <header className="ev-head">
        <div>
          <h2 id="events-title">Events</h2>
          <p className="ev-lede">{publicView
            ? "What's on around campus. Get Pebble to find people to go with."
            : "What's on around campus. Open one to find a group to go with."}</p>
        </div>
      </header>
      {!publicView && <PullToRefresh onRefresh={resource.reload} label="Refreshing events" />}

      <div className="ev-controls">
        <label className="ev-search">
          <Glyph name="search" />
          <input
            type="search"
            value={draft}
            placeholder="Search events, clubs, places"
            aria-label="Search events"
            aria-describedby={resource.value ? countId : undefined}
            onChange={event => { setDraft(event.target.value); update({ q: event.target.value.trim() || null }, true); }}
          />
          {draft && <button type="button" className="ev-search-clear" aria-label="Clear search" onClick={() => { setDraft(""); update({ q: null }, true); }}><Glyph name="close" /></button>}
        </label>
        <div className="ev-chips" role="group" aria-label="When">
          {whenOptions.map(option => (
            <button key={option.key} type="button" className="ev-chip" aria-pressed={when === option.key}
              onClick={() => update({ when: option.key === "any" ? null : option.key })}>{option.label}</button>
          ))}
        </div>
        {types.length > 1 && <div className="ev-chips ev-chips-types" role="group" aria-label="Type">
          <button type="button" className="ev-chip" aria-pressed={!type} onClick={() => update({ type: null })}>All types</button>
          {types.map(option => (
            <button key={option.key} type="button" className={`ev-chip ev-type-${option.key}`} aria-pressed={type === option.key}
              onClick={() => update({ type: type === option.key ? null : option.key })}>
              <Glyph name={option.key} />{option.label}
            </button>
          ))}
        </div>}
      </div>

      <ResourceState
        loading={resource.loading}
        error={resource.error}
        reload={resource.reload}
        skeleton={<PageSkeleton view="events" label="Loading events" />}
      />

      {resource.value && <p id={countId} className="ev-count" aria-live="polite">
        {visible.length === 1 ? "1 event" : `${visible.length} events`}
        {filtered && <button type="button" className="ev-text-button" onClick={clear}>Clear filters</button>}
      </p>}

      {resource.value && !visible.length && <EmptyDirectory
        hasEvents={all.length > 0}
        when={when}
        next={when === "any" ? null : groupByDay(all.filter(event => matches(event, "any")), now)[0] ?? null}
        onShowAll={() => update({ when: null })}
        onClear={clear}
      />}

      {groups.map(group => (
        <section className="ev-day" key={group.key} aria-labelledby={`ev-day-${group.key}`}>
          <h3 id={`ev-day-${group.key}`} className={group.key === "now" ? "ev-day-live" : undefined}>
            {group.key === "now" && <span className="ev-live-dot" aria-hidden="true" />}
            {group.label}
            {group.detail && <span>{group.detail}</span>}
          </h3>
          <ul className="ev-list">
            {group.events.map(event => (
              <li key={event.id}>
                <EventRow event={event} now={now} to={`${base}/${event.id}${params.size ? `?${params}` : ""}`} />
              </li>
            ))}
          </ul>
        </section>
      ))}

      {resource.value?.truncated && <p className="ev-count">Showing the first {all.length} events. Search or filter to narrow them down.</p>}
    </section>
  );
  return publicView ? (
    <div className="public-page ev-public">
      <header className="welcome-header">
        <Brand />
        <a className="btn" href="/#install">Get Pebble</a>
      </header>
      <main>{content}</main>
    </div>
  ) : content;
}

function EventRow({ event, now, to }: { event: LiveEvent; now: number; to: string }) {
  const type = eventType(event.category);
  const place = eventPlace(event);
  const live = Date.parse(event.starts_at ?? "") <= now && !isLongRunning(event, now);
  return (
    <Link className="ev-row" to={to} viewTransition state={{ fromEventDirectory: true }}>
      <EventThumb event={event} className="ev-row-art" />
      <span className="ev-row-main">
        <span className="ev-row-meta">
          {live && <span className="ev-badge-live">Now</span>}
          <span className="ev-row-time">{rowTime(event, now)}</span>
          <span className={`ev-row-type ev-type-${type}`}>{type === "other" ? event.category ?? "Event" : typeLabel(type)}</span>
        </span>
        <h4 className="ev-row-title">{event.title}</h4>
        {place && <span className="ev-row-place"><Glyph name="pin" /><span>{place}</span></span>}
      </span>
      <Glyph name="back" className="ev-row-chevron" />
    </Link>
  );
}

function EmptyDirectory({ hasEvents, when, next, onShowAll, onClear }: {
  hasEvents: boolean; when: When; next: { label: string; detail: string | null } | null; onShowAll: () => void; onClear: () => void;
}) {
  if (!hasEvents) return (
    <div className="ev-empty">
      <span className="ev-art ev-type-other ev-empty-art" aria-hidden="true"><Glyph name="calendar" /></span>
      <h3>Quiet on campus right now</h3>
      <p>New events show up here as clubs post them. Check back soon.</p>
    </div>
  );
  const window = whenOptions.find(option => option.key === when)!;
  return (
    <div className="ev-empty">
      <span className="ev-art ev-type-other ev-empty-art" aria-hidden="true"><Glyph name="search" /></span>
      {next ? <>
        <h3>Nothing {window.empty}</h3>
        <p>The next one is {next.label === "Happening now" ? "happening now" : `${next.label}${next.detail ? `, ${next.detail}` : ""}`}.</p>
        <button type="button" className="btn" onClick={onShowAll}>Show all upcoming</button>
      </> : <>
        <h3>No events match</h3>
        <p>Try a different search or type.</p>
        <button type="button" className="btn light" onClick={onClear}>Clear filters</button>
      </>}
    </div>
  );
}

// Shared image name lets the poster grow into the detail cover.
function eventImageTransition(id: string) {
  return `event-image-${id.replace(/[^a-zA-Z0-9-]/g, '')}`;
}

// Permanent failures (cancelled, ended, unknown or malformed id) can't be fixed by retrying.
function EventUnavailable({ directory, onClose }: { directory: string; onClose: (event: MouseEvent<HTMLAnchorElement>) => void }) {
  return (
    <div className="ev-empty">
      <span className="ev-art ev-type-other ev-empty-art" aria-hidden="true"><Glyph name="calendar" /></span>
      <h3>This event is no longer available</h3>
      <p>It may have ended or been cancelled.</p>
      <Link className="btn" to={directory} onClick={onClose} replace>Browse events</Link>
    </div>
  );
}
const permanentEventErrors = ['This event is no longer available.', 'Invalid event ID.'];

export function EventDetail({ publicView = false, renderGroup }: { publicView?: boolean; renderGroup?: (id: string, available: boolean) => ReactNode }) {
  const location = useLocation();
  const directory = `${publicView ? "/explore" : "/events"}${location.search}`;
  const navigate = useNavigate();
  function closeEvent(event: MouseEvent<HTMLAnchorElement>) {
    // Back restores the directory entry and its filters when a row opened this detail.
    if (location.state?.fromEventDirectory && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      void navigate(-1);
    }
  }
  const { id = "" } = useParams(),
    resource = useCachedLoad(
      useCallback((signal: AbortSignal) => eventRequest(`/${encodeURIComponent(id)}`, EventSchema, { signal }), [id]),
      ["event", id], 30_000,
    );
  const event = resource.value;
  const [now, setNow] = useState(Date.now);
  const startsAt = Date.parse(event?.starts_at ?? "");
  useEffect(() => {
    if (!Number.isFinite(startsAt) || startsAt <= now) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(Math.max(0, startsAt - Date.now()), 2_147_483_647));
    return () => clearTimeout(timer);
  }, [startsAt, now]);
  const groupAvailable = !!event && ["active", "rescheduled"].includes(event.status) && startsAt > now;
  const back = <Link className="ev-back" to={directory} onClick={closeEvent} replace><Glyph name="back" />All events</Link>;

  return (
    <article className={`event-detail ev-detail${publicView ? " ev-detail-public" : ""}`}>
      {!event && back}
      {permanentEventErrors.includes(resource.error) && <EventUnavailable directory={directory} onClose={closeEvent} />}
      <ResourceState
        loading={resource.loading}
        error={permanentEventErrors.includes(resource.error) ? '' : resource.error}
        reload={resource.reload}
        skeleton={<PageSkeleton view="event" label="Loading event details" />}
      />
      {event && <EventBody event={event} back={back} groupAvailable={groupAvailable} publicView={publicView} renderGroup={renderGroup} />}
    </article>
  );
}

function EventBody({ event, back, groupAvailable, publicView, renderGroup }: {
  event: LiveEvent; back: ReactNode; groupAvailable: boolean; publicView: boolean; renderGroup?: (id: string, available: boolean) => ReactNode;
}) {
  const [posterOpen, setPosterOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const type = eventType(event.category);
  const poster = posterUrl(event.image_url);
  const place = eventPlace(event);
  const time = detailTime(event);
  const calendar = groupAvailable ? calendarLink(event) : null;
  const source = sourceLink(event.source_url);
  const description = event.description?.trim() ?? "";
  const long = description.length > 360 || description.split("\n").length > 7;
  const address = event.address && event.address !== place ? event.address : null;

  return (
    <>
      <div className="ev-detail-bar">{back}</div>
      <div className={`ev-hero ev-type-${type}${poster ? "" : " ev-hero-art"}`}>
        {poster ? <>
          {/* The blurred copy fills the frame so posters of any shape show uncropped. */}
          <img className="ev-hero-backdrop" src={poster} alt="" aria-hidden="true" referrerPolicy="no-referrer" />
          <button type="button" className="ev-hero-poster" onClick={() => setPosterOpen(true)} aria-label="View poster full size">
            <MediaImage style={{ viewTransitionName: eventImageTransition(event.id) }} className="ev-hero-image" src={poster} alt="" referrerPolicy="no-referrer" />
            <span className="ev-hero-expand" aria-hidden="true"><Glyph name="expand" /></span>
          </button>
        </> : <Glyph name={type} />}
      </div>

      <header className="ev-detail-head">
        <span className={`ev-type-pill ev-type-${type}`}><Glyph name={type} />{event.category ?? typeLabel(type)}</span>
        <h1>{event.title}</h1>
      </header>

      <ul className="ev-facts">
        <li>
          <span className="ev-fact-icon"><Glyph name="calendar" /></span>
          <span className="ev-fact-text"><strong>{time.day}</strong>{time.hours && <span>{time.hours}</span>}</span>
          {calendar && <a className="ev-fact-action" href={calendar} target="_blank" rel="noreferrer">Add to calendar</a>}
        </li>
        {place && <li>
          <span className="ev-fact-icon"><Glyph name="pin" /></span>
          <span className="ev-fact-text"><strong>{place}</strong>{address && <span>{address}</span>}</span>
        </li>}
        {source && <li>
          <span className="ev-fact-icon"><Glyph name="link" /></span>
          <span className="ev-fact-text"><strong>Listed on {sourceName(event.source)}</strong><span>RSVP details and updates</span></span>
          <a className="ev-fact-action" href={source} target="_blank" rel="noreferrer">View listing</a>
        </li>}
      </ul>

      {publicView ? (
        <section className="ev-cta" aria-label="Find people to go with">
          {groupAvailable ? <>
            <span className="ev-cta-icon" aria-hidden="true"><Glyph name="people" /></span>
            <div><h2>Don't go alone</h2><p>Pebble matches you with a small group heading to the same event.</p></div>
            <a className="btn" href="/#install">Get Pebble to find a group</a>
          </> : <p>Group matching is closed for this event.</p>}
        </section>
      ) : renderGroup?.(event.id, groupAvailable)}

      {description && <section className="ev-about" aria-labelledby="ev-about-title">
        <h2 id="ev-about-title">About</h2>
        <p className={`ev-description${long && !expanded ? " ev-clamped" : ""}`}>{description}</p>
        {long && <button type="button" className="ev-text-button" aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>
          {expanded ? "Show less" : "Show more"}
        </button>}
      </section>}

      {posterOpen && poster && <Modal title={event.title} close={() => setPosterOpen(false)} className="ev-poster-dialog">
        <img className="ev-poster-full" src={poster} alt={`Poster for ${event.title}`} referrerPolicy="no-referrer" />
      </Modal>}
    </>
  );
}
