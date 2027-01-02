import { PersonPhoto } from '../account/PersonPhoto'
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link, useSearchParams } from "react-router";
import type { Person } from "../../../../shared/api";
import type { RelationshipMode } from "../../../../shared/connections";
import { MESSAGE_MAX_LENGTH, type Conversation, type Message } from "../../../../shared/messaging";
import type { TypingEvent } from "../../../../shared/realtime";
import { ApiRequestError } from "../../auth/authorizedRequest";
import { messaging } from "./client";
import { useMessagingRealtime } from './useMessagingRealtime';
import { useConversationTyping } from './useConversationTyping';
import { useCachedLoad } from "../../data/useCachedLoad";
import { useMessageDraft } from '../../data/message-drafts';
import { eventLinkId, eventMessageText } from '../events/picks';
import type { LiveEvent } from '../../../../shared/events';
import type { EventPickReason } from '../../../../shared/event-picks';
import { EventMessageCard, EventPickDetail, EventPicksBar } from '../events/EventPicks';
import { sharedEvents, useEventPickSend, useEventPicks } from '../events/useEventPicks';
import { useAction } from "../../data/request-hooks";
import { haptic } from '../../platform/feedback'
import { PageSkeleton } from '@pebble/ui'
import { SwipeReveal } from "./SwipeReveal";
import {
  ActionButton,
  Avatar,
  Icon,
  Empty,
  ErrorMessage,
  ResourceState,
  Modal,
} from "@pebble/ui";
import { useCurrent } from "../../auth/current";
import { SafetyActions } from "../account/Safety";
import { connections } from '../connections/client';
import { personName } from '../connections/person';
import { useOwnPhotoId } from '../account/photos-client';

function inboxTime(value: string | undefined) {
  if (!value) return '';
  const date = new Date(value), now = new Date();
  if (Number.isNaN(date.getTime())) return '';
  if (date.toDateString() === now.toDateString()) return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  const yesterday = new Date(now); yesterday.setDate(now.getDate() - 1);
  return date.toDateString() === yesterday.toDateString() ? 'Yesterday' : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function Messages() {
  const current = useCurrent(),
    [search] = useSearchParams(),
    selected = search.get("conversation"),
    [query, setQuery] = useState(''),
    // The cursor each page so far was read with; the first page has none. Previous steps back through them.
    [pages, setPages] = useState<(string | null)[]>([null]);
  const cursor = pages[pages.length - 1];
  const realtime = useMessagingRealtime(current.session.user.id);
  const inbox = useCachedLoad(
    useCallback((signal) => messaging.inbox(cursor, signal), [cursor]),
    ["inbox", cursor], 5000,
  );
  const activity = useCachedLoad(useCallback(signal => messaging.activity(signal), []), ['activity'],2000);
  const reloadInbox=inbox.reload,reloadActivity=activity.reload
  const changed=useCallback(()=>{reloadInbox();reloadActivity()},[reloadInbox,reloadActivity])
  useEffect(()=>{window.addEventListener('pebble:matching-changed',changed);return()=>window.removeEventListener('pebble:matching-changed',changed)},[changed])
  const rows = (inbox.value?.items ?? []).map(conversation => ({
    id: conversation.id, title: personName(conversation.person), person: conversation.person,
    preview: conversation.latestMessage ? eventMessageText(conversation.latestMessage.body) : 'Say hello', date: conversation.latestMessage?.createdAt ?? conversation.createdAt,
    unread: conversation.unreadCount, label: modeLabel(conversation.mode),
  }));
  const filtered = rows.filter(row => `${row.title} ${row.preview}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const draftKey = `${current.session.user.id}:${selected}`;
  return (
    <section className={`messaging-page ${selected ? "chat-selected" : ""}`}>
      <div className="pagehead">
        <h2>Messages</h2>
        <Link className="round messages-activity" to="/activity" state={{ from: "/messages" }} aria-label="Activity inbox"><Icon name="Bell" /></Link>
      </div>
      {realtime.error && <div><ErrorMessage>{realtime.error}</ErrorMessage><ActionButton secondary onClick={realtime.reconnect}>Reconnect live updates</ActionButton></div>}
      <div className="live-messages">
        <aside className="live-inbox">
          <div className="inbox-search">
            <label className="sr-only" htmlFor="chat-search">Search conversations</label>
            <input id="chat-search" type="search" placeholder="Search" value={query} onChange={event => setQuery(event.target.value)} />
          </div>
          <Link className="requests-link requests-row" to="/messages/requests"><span className="requests-row-icon" aria-hidden="true"><Icon name="AddFriend"/></span><span className="requests-row-copy"><b>Message requests</b><small>{activity.value && activity.value.incomingRequests > 0 ? `${activity.value.incomingRequests} waiting for you` : 'People who want to connect'}</small></span>{activity.value && activity.value.incomingRequests > 0 && <span className="request-count" aria-label={`${activity.value.incomingRequests} requests`}>{activity.value.incomingRequests}</span>}<span className="requests-row-chevron" aria-hidden="true">›</span></Link>
          <ResourceState
            loading={inbox.loading && !rows.length}
            error={inbox.error}
            reload={inbox.reload}
            skeleton={<PageSkeleton view="inbox" label="Loading conversations"/>}
          />
          {inbox.value && !inbox.value.items.length && (
            <Empty title="Your next conversation starts with a hello.">
              <Link to="/matchmaking">Find people</Link>
            </Empty>
          )}
          {filtered.map(row => {
            return (
              <SwipeReveal
                key={row.id}
                action={<SafetyActions id={row.person.id} name={row.title} />}
              >
              <Link
                className={`conversation-row contact-row ${selected === row.id ? "selected" : ""}`}
                to={`/messages/chat?conversation=${encodeURIComponent(row.id)}`}
              >
                <MemberPhoto person={row.person} />
                <span className="contact-copy">
                  <span className="contact-top"><b>{row.title}</b><small><time dateTime={row.date}>{inboxTime(row.date)}</time></small></span>
                  <span className="contact-bottom"><span className={`contact-preview ${row.unread ? 'unread' : ''}`}>{row.preview}</span>
                    {row.unread > 0 && <span className="unread-count" aria-label={`${row.unread} unread messages`}>{row.unread}</span>}
                  </span>
                  {row.label && <span className={`connection-kind ${row.label === 'Dating' ? 'dating' : ''}`}>{row.label}</span>}
                </span>
              </Link>
              </SwipeReveal>
            );
          })}
          {query.trim() && rows.length > 0 && !filtered.length && <p className="contact-empty">No conversations match “{query.trim()}”.</p>}
          {query.trim() && inbox.value?.nextCursor && <p className="contact-empty">Search is limited to this page of conversations.</p>}
          {inbox.value && (pages.length > 1 || inbox.value.nextCursor) && (
            <div className="row pagination">
              <ActionButton
                secondary
                disabled={pages.length <= 1 || inbox.loading}
                onClick={() => setPages(pages.slice(0, -1))}
              >
                Previous
              </ActionButton>
              <ActionButton
                secondary
                disabled={!inbox.value.nextCursor || inbox.loading}
                onClick={() => setPages([...pages, inbox.value!.nextCursor])}
              >
                Next
              </ActionButton>
            </div>
          )}
        </aside>
        {selected ? (
          <Chat key={draftKey} draftKey={draftKey} id={selected} changed={changed} typing={realtime.typing} />
        ) : (
          <div className="chat-empty">
            <Icon name="Messages"/>
            <p>Select a conversation</p>
          </div>
        )}
      </div>
    </section>
  );
}
const modeLabel = (mode: RelationshipMode | null) => mode === 'friends' ? 'Friends' : mode === 'dating' ? 'Dating' : ''
// Someone whose name the user may not see has no photo to show either.
function MemberPhoto({ person }: { person: Person }) {
  return person.displayName === null ? <Avatar name={personName(person)} /> : <PersonPhoto photoId={person.photoId} name={person.displayName} />
}
// What a chat has loaded: the conversation, and a run of its messages without gaps, oldest
// first, that ends with the newest. `olderCursor` reads the page before the run, if there is one.
type History = { conversation: Conversation | null; messages: Message[]; olderCursor: string | null }
// A conversation the user cannot open: the two are no longer in contact, or it was never theirs.
const UNAVAILABLE: History = { conversation: null, messages: [], olderCursor: null }
function Chat({ id, changed, draftKey, typing }: { id: string; changed: () => void; draftKey: string; typing: TypingEvent[] }) {
  const [removeOpen, setRemoveOpen] = useState(false);
  const [peopleOpen, setPeopleOpen] = useState(false);
  const historyElement = useRef<HTMLDivElement>(null), lastVisibleMessage = useRef<string | null>(null);
  const historyContent = useRef<HTMLDivElement>(null), followLatest = useRef(true);
  const historySize = useRef<{ height: number; viewport: number } | null>(null);
  // Event cards and images grow after the message arrives. Keep following that
  // growth only while the reader is at the bottom of the conversation.
  useEffect(() => {
    const element = historyElement.current, content = historyContent.current;
    if (!element || !content || typeof ResizeObserver === 'undefined') return;
    historySize.current = { height: element.scrollHeight, viewport: element.clientHeight };
    const observer = new ResizeObserver(() => {
      historySize.current = { height: element.scrollHeight, viewport: element.clientHeight };
      if (followLatest.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element); observer.observe(content);
    return () => observer.disconnect();
  }, []);
  const current = useCurrent(), me = current.session.user.id, ownPhotoId = useOwnPhotoId()
  const cache = useQueryClient()
  const action = useAction(),
    history = useCachedLoad(
      useCallback(async (signal): Promise<History> => {
        const read = await Promise.all([messaging.conversation(id, signal), messaging.messages(id, null, signal)]).catch((error: unknown) => {
          if (error instanceof ApiRequestError && error.code === 'not_found') return null
          throw error
        })
        if (!read) return UNAVAILABLE
        const [conversation, page] = read
        const newest = [...page.items].reverse()
        // A new message pushes the oldest one off the newest page. What was loaded before stays
        // when that page continues it, so that nothing the reader has on screen goes missing.
        const loaded = cache.getQueryData<History>(["message-history", id])
        const earlier = newest.length ? loaded?.messages.filter(message => message.seq < newest[0].seq) ?? [] : []
        const continues = earlier.length > 0 && earlier[earlier.length - 1].seq === newest[0].seq - 1
        return { conversation, messages: continues ? [...earlier, ...newest] : newest, olderCursor: continues ? loaded!.olderCursor : page.nextCursor }
      }, [id, cache]),
      ["message-history", id], 0,
      { retainDataOnError: true },
    );
  const conversation = history.value?.conversation ?? null, peer = conversation?.person ?? null;
  // Display data survives a failed refresh, but never grants stale send permissions.
  const canSend = !!conversation && !history.error && !history.refreshing;

  const { draft, store } = useMessageDraft(draftKey);
  const { body, confirmed } = draft;
  const sending = draft.status === 'pending', uncertain = draft.status === 'uncertain';
  const closed = !!history.value && !conversation;
  const announceTyping = useConversationTyping(id, !!conversation && !history.error && !sending, me)
  const [readError, setReadError] = useState("");
  const composer = useRef<HTMLTextAreaElement>(null),
    focusAfterSend = useRef(false);
  useEffect(() => {
    if (focusAfterSend.current && !action.busy && !sending && canSend) {
      composer.current?.focus();
      focusAfterSend.current = false;
    }
  }, [action.busy, sending, canSend]);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  // A message the user just sent shows from the API's answer, before the next read brings it.
  const messages = conversation ? [
    ...new Map(
      [...(history.value?.messages ?? []), ...confirmed].map(
        (message) => [message.id, message],
      ),
    ).values(),
  ].sort((a, b) => a.seq - b.seq) : [];
  // Messages that arrive after the conversation opens animate in.
  const [openedAt] = useState(() => Date.now());
  const newest = history.value?.messages.at(-1)?.seq ?? 0;
  const available = !!conversation, readSeq = conversation?.lastReadSeq ?? 0, peerReadSeq = conversation?.peerLastReadSeq ?? 0;
  const acknowledgedRead = useRef(0);
  const pendingRead = useRef<{ seq: number; controller: AbortController } | null>(null);
  useEffect(() => () => { pendingRead.current?.controller.abort(); }, []);
  const lastMessage = messages.at(-1);
  useLayoutEffect(() => {
    const element = historyElement.current;
    if (!element || !lastMessage || lastVisibleMessage.current === lastMessage.id) return;
    if (!lastVisibleMessage.current || followLatest.current || lastMessage.senderId === me) {
      followLatest.current = true;
      element.scrollTop = element.scrollHeight;
    }
    lastVisibleMessage.current = lastMessage.id;
  }, [lastMessage, me]);
  useEffect(() => {
    // Nothing to record when the API already has this position: the user's own message, or one read elsewhere.
    if (history.refreshing || history.error || !available || newest <= Math.max(readSeq, acknowledgedRead.current) || document.visibilityState !== "visible") return;
    if (pendingRead.current && pendingRead.current.seq >= newest) return;
    pendingRead.current?.controller.abort();
    const controller = new AbortController();
    pendingRead.current = { seq: newest, controller };
    void messaging.markRead(id, newest, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) {
          acknowledgedRead.current = newest;
          setReadError("");
          window.dispatchEvent(new Event("pebble:activity-changed"));
          changed();
        }
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setReadError(
            "Read status could not be saved. Refresh messages to check again.",
          );
      }).finally(() => {
        if (pendingRead.current?.controller === controller) pendingRead.current = null;
      });
  }, [id, newest, changed, history.refreshing, history.error, available, readSeq, history.updatedAt]);
  async function send(event: FormEvent) {
    event.preventDefault();
    if (action.busy) return;
    announceTyping(false)
    const saved = await store.send(draftKey, id, me, canSend, operation => messaging.send(id, operation));
    if (saved && live.current) {
      haptic('light');
      history.reload();
      changed();
    }
  }
  const olderCursor = history.value?.olderCursor ?? null;
  const peerName = peer ? personName(peer) : 'them'
  const connectionLabel = modeLabel(conversation?.mode ?? null)
  const peerTyping = !!peer && !history.error && typing.some(event => event.conversationId === id && event.userId === peer.id)
  // Event picks wait until the history confirms a peer.
  const direct = !!peer
  const picks = useEventPicks(id)
  const shared = sharedEvents(messages, me)
  const [picksSignal, setPicksSignal] = useState(0)
  const [eventDetail, setEventDetail] = useState<{ event: LiveEvent; reason: EventPickReason | null } | null>(null)
  const optionsMenu = useRef<HTMLDetailsElement>(null)
  const focusOptions = () => optionsMenu.current?.querySelector('summary')?.focus()
  const focusAfterEvent = useRef(false)
  useEffect(() => {
    if (focusAfterEvent.current && !eventDetail && canSend) {
      composer.current?.focus(); focusAfterEvent.current = false
    }
  }, [eventDetail, canSend])
  const reloadAfterEvent = history.reload
  const eventSender = useEventPickSend(id, canSend && direct, useCallback(() => {
    haptic('light'); setEventDetail(null); focusAfterEvent.current = true; void reloadAfterEvent(); changed()
  }, [reloadAfterEvent, changed]))
  const openEvent = (event: LiveEvent) => setEventDetail({ event, reason: picks.find(pick => pick.event.id === event.id)?.reason ?? null })
  return (
    <section className="live-chat">
      <header className="chat-header">
        <Link className="chat-back" to="/messages" aria-label="Back to conversations">
          <Icon name="Back" />
        </Link>
        {peer && <MemberPhoto person={peer} />}
        <button className="chat-identity-button" type="button" aria-label="View conversation members" disabled={!peer} onClick={() => setPeopleOpen(true)}><h3>
          {peer ? peerName : "Conversation"}
        </h3>{connectionLabel && <span className={`connection-kind ${connectionLabel === 'Dating' ? 'dating' : ''}`}>{connectionLabel}</span>}</button>
        <details className="chat-options" ref={optionsMenu} onKeyDown={event => {
          if (event.key === 'Escape') {
            event.currentTarget.open = false;
            event.currentTarget.querySelector('summary')?.focus();
          }
        }}>
          <summary className="round" aria-label="Conversation options and safety"><Icon name="More" /></summary>
          <div className="chat-options-menu">
          {direct && picks.some(pick => !shared.has(pick.event.id)) && <ActionButton secondary onClick={() => {
            if (optionsMenu.current) optionsMenu.current.open = false
            setPicksSignal(value => value + 1)
          }}>Event ideas</ActionButton>}
          {peer && <ActionButton secondary onClick={() => setPeopleOpen(true)}>View people</ActionButton>}
          <ActionButton
          secondary
          disabled={action.busy}
          onClick={() => {
            history.reload();
          }}
        >
          Refresh messages
        </ActionButton>
        {peer && (
          <><SafetyActions id={peer.id} name={peerName} />
          <ActionButton secondary onClick={() => setRemoveOpen(true)}>Remove connection</ActionButton></>
        )}
          </div>
        </details>
      </header>
      {peopleOpen && peer && <Modal variant="sheet" title="Conversation members" close={() => setPeopleOpen(false)}><div className="conversation-members">
        <div className="row item"><PersonPhoto photoId={ownPhotoId} name={current.account.profile?.displayName ?? 'You'}/><div><b>You</b></div></div>
        <div className="row item"><MemberPhoto person={peer}/><div><b>{peerName}</b></div><SafetyActions id={peer.id} name={peerName}/></div>
      </div></Modal>}
      {removeOpen && peer && <Modal variant="sheet" title="Remove connection?" close={() => setRemoveOpen(false)}>
        <p>Remove your connection with {peerName}? This does not block the account or erase saved messages.</p>
        <ErrorMessage>{action.error}</ErrorMessage>
        <ActionButton disabled={action.busy} onClick={() => { void action.run(async () => {
          await connections.disconnect(peer.id);
          if (!live.current) return;
          setRemoveOpen(false); history.reload(); changed(); window.dispatchEvent(new Event('pebble:activity-changed'));
        }); }}>Remove connection</ActionButton>
        <ActionButton secondary disabled={action.busy} onClick={() => setRemoveOpen(false)}>Cancel</ActionButton>
      </Modal>}
      {direct && <EventPicksBar conversationId={id} me={me} peerName={peerName} dating={connectionLabel === 'Dating'} picks={picks} messages={messages}
        canSend={canSend} sender={eventSender} openSignal={picksSignal} openPick={pick => setEventDetail({ event: pick.event, reason: pick.reason })} focusOptions={focusOptions} />}
      {eventDetail && <EventPickDetail event={eventDetail.event} reason={eventDetail.reason} peerName={peerName} shared={shared.get(eventDetail.event.id)}
        canSend={canSend && direct} sender={eventSender} close={() => setEventDetail(null)} />}
      <div className="chat-history" aria-label="Message history" role="log" aria-live="polite" ref={historyElement}
        onScroll={event => {
          const element = event.currentTarget, size = historySize.current;
          // Layout changes also fire scroll events. Let the resize observer
          // settle those before interpreting scrolling as the reader's choice.
          if (!size || (size.height === element.scrollHeight && size.viewport === element.clientHeight)) {
            followLatest.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120;
          }
        }}>
        <div className="chat-history-content" ref={historyContent}>
        <ResourceState
          loading={history.loading}
          error={history.error}
          reload={history.reload}
          skeleton={<PageSkeleton view="chat" label="Loading conversation"/>}
        />
        <ErrorMessage>{readError}</ErrorMessage>
        {olderCursor !== null && (
            <ActionButton
              secondary
              disabled={action.busy}
              onClick={() => {
                void action.run(async () => {
                  const page = await messaging.messages(id, olderCursor);
                  // Unless a read in between started the run over.
                  cache.setQueryData<History>(["message-history", id], loaded => loaded?.olderCursor === olderCursor
                    ? { ...loaded, messages: [...[...page.items].reverse(), ...loaded.messages], olderCursor: page.nextCursor }
                    : loaded);
                });
              }}
            >
              Load earlier messages
            </ActionButton>
          )}
        {conversation && !messages.length && (
          <p>No messages yet. Say hello.</p>
        )}
        {messages.map((message, index) => (
          <Fragment key={message.id}>
          {(index === 0 || new Date(messages[index - 1].createdAt).toDateString() !== new Date(message.createdAt).toDateString()) && <div className="chat-date">{new Date(message.createdAt).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}</div>}
          <div
            className={`live-message ${message.senderId === me ? "mine" : ""} ${Date.parse(message.createdAt) > openedAt ? "is-new" : ""}`}
          >
            {eventLinkId(message.body)
              ? <EventMessageCard eventId={eventLinkId(message.body)!} body={message.body} open={openEvent} />
              : <p>{message.body}</p>}
            <time dateTime={message.createdAt}>
              {new Date(message.createdAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              {message.senderId === me && ` · ${peerReadSeq >= message.seq ? 'Read' : 'Sent'}`}
            </time>
          </div>
          </Fragment>
        ))}
        </div>
      </div>
      {peerTyping && <div className="chat-typing" role="status" aria-label={`${peerName} is typing`}>
        <span className="typing-dots" aria-hidden="true"><span/><span/><span/></span>
        <span>{peerName} is typing…</span>
      </div>}
      <ErrorMessage>{action.error}</ErrorMessage>
      <ErrorMessage>{draft.error}</ErrorMessage>
      {closed && (
        <p className="account-note">This conversation is unavailable.</p>
      )}
      <form className="live-composer" onSubmit={(event) => void send(event)}>
        <label className="sr-only" htmlFor="message">
          Message
        </label>
        <textarea
          ref={composer}
          id="message"
          required
          maxLength={MESSAGE_MAX_LENGTH}
          rows={1}
          placeholder="Message…"
          value={body}
          onChange={(event) => { store.edit(draftKey, event.target.value); announceTyping(!!event.target.value.trim()) }}
          onBlur={() => announceTyping(false)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
            event.preventDefault();
            if (event.repeat || !body.trim() || !canSend || action.busy || sending) return;
            focusAfterSend.current = true;
            event.currentTarget.form?.requestSubmit();
          }}
          aria-describedby="message-keyboard-help"
          disabled={!history.value || closed || action.busy || sending}
        />
        <button
          className={`btn message-send ${uncertain ? 'retry' : ''}`}
          aria-label={sending || action.busy ? 'Sending…' : uncertain ? 'Retry same message' : 'Send'}
          disabled={!canSend || action.busy || sending || !body.trim()}
        >
          {sending || action.busy ? "…" : uncertain ? "Retry" : <Icon name="Send" />}
        </button>
      </form>
      <p id="message-keyboard-help" className="sr-only">
        Enter to send · Shift+Enter for a new line.
      </p>
      {uncertain && (
        <div className="row">
          <p className="account-note">Edit it, or</p>
          <ActionButton secondary onClick={() => store.discard(draftKey)}>Discard</ActionButton>
        </div>
      )}
    </section>
  );
}
