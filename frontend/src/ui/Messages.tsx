import { ActiveFriends, GroupControls, type ActiveGroup } from './ActiveFriends';
import { matchingClient } from './matching-client';
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { Link, useSearchParams } from "react-router";
import {
  ConversationsSchema,
  HistorySchema,
  MessageSchema,
  ReadStateSchema,
  MessagingActivitySchema,
  type Message,
  type TypingEvent,
} from "../../../shared/messaging";
import { messagingRequest } from "../features/messaging/client";
import { useMessagingRealtime } from '../features/messaging/useMessagingRealtime';
import { useConversationTyping } from '../features/messaging/useConversationTyping';
import { useCachedLoad } from "../data/useCachedLoad";
import { useMessageDraft } from '../data/message-drafts';
import { eventLinkId, eventMessageText } from '../features/events/picks';
import type { LiveEvent } from '../../../shared/events';
import type { EventPickReason } from '../../../shared/event-picks';
import { EventMessageCard, EventPickDetail, EventPicksBar } from './EventPicks';
import { sharedEvents, useEventPickSend, useEventPicks } from './useEventPicks';
import { useAction } from "./hooks";
import { haptic } from "./feedback";
import { SwipeReveal } from "./SwipeReveal";
import {
  ActionButton,
  Avatar,
  Icon,
  PersonPhoto,
  Empty,
  ErrorMessage,
  ResourceState,
  Modal,
} from "./common";
import { useCurrent } from "./current";
import { SafetyActions } from "./Safety";
import { connections } from '../features/connections/client';
import { PageSkeleton } from './loading/PageSkeleton';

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
    selectedGroup = search.get("group"),
    selected = selectedGroup ?? search.get("conversation"),
    [query, setQuery] = useState(''),
    [findGroup,setFindGroup] = useState(false),
    [groupSetupBusy,setGroupSetupBusy] = useState(false),
    [page, setPage] = useState(1);
  const realtime = useMessagingRealtime(current.session.user.id);
  const inbox = useCachedLoad(
    useCallback(
      (signal) =>
        messagingRequest(`?page=${page}`, ConversationsSchema, { signal }),
      [page],
    ),
    ["inbox", page], 5000,
  );
  const groups = useCachedLoad(useCallback(signal=>matchingClient(current.session.access_token).groups(signal),[current.session.access_token]),["groups"],5000)
  const activity = useCachedLoad(useCallback(signal => messagingRequest('/activity', MessagingActivitySchema, { signal }), []), ['activity'],2000);
  const reloadInbox=inbox.reload,reloadGroups=groups.reload,reloadActivity=activity.reload
  const changed=useCallback(()=>{reloadInbox();reloadGroups();reloadActivity()},[reloadInbox,reloadGroups,reloadActivity])
  useEffect(()=>{window.addEventListener('pebble:matching-changed',changed);return()=>window.removeEventListener('pebble:matching-changed',changed)},[changed])
  const rows = [
    ...(groups.value?.groups ?? []).map(group => ({ id: group.id, group: true, title: group.name || group.members.filter(person => person.id !== current.session.user.id).map(person => person.display_name).join(', ') || 'Friends group',
      people: group.members.filter(person => person.id !== current.session.user.id).map(person => ({ id: person.id, display_name: person.display_name, avatar_url: null as string | null })),
      preview: group.latestMessage?.body ?? 'Say hello', date: group.latestMessage?.created_at, unread: group.unreadCount, label: 'Friends',
    })),
    ...(inbox.value?.conversations ?? []).map(conversation => {
      const people = conversation.participants.filter(person => person.id !== current.session.user.id).map(named);
      return { id: conversation.id, group: false, title: people.map(person => person.display_name).join(', ') || 'Conversation', people,
        preview: conversation.latest_message ? eventMessageText(conversation.latest_message.body) : 'Say hello', date: conversation.latest_message?.created_at ?? conversation.created_at,
        unread: conversation.unread_count, label: conversation.kind === 'direct' ? conversation.mode === 'friends' ? 'Friends' : conversation.mode === 'dating' ? 'Dating' : '' : conversation.kind === 'event_group' ? 'Event group' : 'Friends',
      };
    }),
  ].sort((a, b) => (Date.parse(b.date ?? '') || 0) - (Date.parse(a.date ?? '') || 0) || a.id.localeCompare(b.id));
  const filtered = rows.filter(row => `${row.title} ${row.preview}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const draftKey = `${current.session.user.id}:${selectedGroup ? 'group' : 'direct'}:${selected}`;
  return (
    <section className={`messaging-page ${selected ? "chat-selected" : ""}`}>
      <div className="pagehead">
        <h2>Messages</h2>
        <div className="row messages-header-actions">
          <button type="button" className="messages-group-action" aria-label="Find a group" onClick={()=>setFindGroup(true)}><Icon name="Friends" /><span>Find a group</span></button>
          <Link className="round messages-activity" to="/activity" state={{ from: "/messages" }} aria-label="Activity inbox"><Icon name="Bell" /></Link>
        </div>
      </div>
      {realtime.error && <div><ErrorMessage>{realtime.error}</ErrorMessage><ActionButton secondary onClick={realtime.reconnect}>Reconnect live updates</ActionButton></div>}
      {findGroup&&<Modal variant="sheet" title="Find a group" close={()=>{if(!groupSetupBusy)setFindGroup(false)}}><ActiveFriends key={current.session.user.id} close={()=>setFindGroup(false)} changed={changed} onSetupBusy={setGroupSetupBusy}/></Modal>}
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
          <ResourceState loading={groups.loading && !inbox.loading && !rows.length} error={groups.error} reload={groups.reload} skeleton={<PageSkeleton view="inbox" label="Loading groups"/>}/>
          {inbox.value && groups.value && !inbox.value.conversations.length && !groups.value.groups.length && (
            <Empty title="Your next conversation starts with a hello.">
              <Link to="/matchmaking">Find people</Link>
            </Empty>
          )}
          {filtered.map(row => {
            return (
              <SwipeReveal
                key={`${row.group ? 'group' : 'direct'}:${row.id}`}
                action={!row.group && row.people[0] ? <SafetyActions id={row.people[0].id} name={row.title} /> : null}
              >
              <Link
                className={`conversation-row contact-row ${selected === row.id ? "selected" : ""}`}
                to={`/messages/chat?${row.group ? 'group' : 'conversation'}=${encodeURIComponent(row.id)}`}
              >
                {row.people.length > 1 ? <span className="group-avatar">{row.people.slice(0, 2).map(person => <MemberPhoto key={person.id} person={person} />)}</span>
                  : row.people[0] ? <MemberPhoto person={row.people[0]} /> : <Avatar name={row.title} />}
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
          {query.trim() && inbox.value?.hasMore && <p className="contact-empty">Search is limited to this page of conversations.</p>}
          {inbox.value && (page > 1 || inbox.value.hasMore) && (
            <div className="row pagination">
              <ActionButton
                secondary
                disabled={page <= 1 || inbox.loading}
                onClick={() => setPage((value) => value - 1)}
              >
                Previous
              </ActionButton>
              <ActionButton
                secondary
                disabled={!inbox.value.hasMore || inbox.loading}
                onClick={() => setPage((value) => value + 1)}
              >
                Next
              </ActionButton>
            </div>
          )}
        </aside>
        {selected ? (
          <Chat key={draftKey} draftKey={draftKey} id={selected} changed={changed} isGroup={!!selectedGroup} connectionLabel={rows.find(row => row.id === selected)?.label ?? ''} typing={realtime.typing} />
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
// The server names people it can no longer show "Account <id>"; never show that id as a name.
const unavailable = (person: { display_name: string }) => /^(Account [0-9a-f-]{36}|Unavailable account)$/i.test(person.display_name)
const named = <T extends { display_name: string }>(person: T): T => unavailable(person) ? { ...person, display_name: 'Unavailable account' } : person
function MemberPhoto({ person }: { person: { id: string; display_name: string; avatar_url?: string | null } }) {
  return unavailable(person) ? <Avatar name={person.display_name} /> : <PersonPhoto id={person.id} name={person.display_name} fallback={person.avatar_url} />
}
function Chat({ id, changed, isGroup=false, connectionLabel='', draftKey, typing }: { id: string; changed: () => void; isGroup?: boolean; connectionLabel?: string; draftKey: string; typing: TypingEvent[] }) {
  const [group,setGroup]=useState<ActiveGroup|null>(null)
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
  const current = useCurrent()
  const token = current.session.access_token
  const action = useAction(),
    history = useCachedLoad(
      useCallback(async(signal)=>{
        if(!isGroup)return messagingRequest(`/${encodeURIComponent(id)}/messages`,HistorySchema,{signal})
        const [group,value]=await Promise.all([matchingClient(token).group(id,signal),matchingClient(token).history(id,undefined,signal)])
        if(!signal.aborted)setGroup(group)
        return {kind:'friends_group' as const,canSend:true,messages:value.messages,participants:group.members,nextCursor:value.nextCursor}
      },[token,id,isGroup]),
      ["message-history", isGroup ? "group" : "direct", id], 0,
      { retainDataOnError: true },
    );
  // Display data survives a failed refresh, but never grants stale send permissions.
  const canSend = !!history.value?.canSend && !history.error && !history.refreshing;
  const historyPage=async(before:number)=>isGroup?matchingClient(token).history(id,before):messagingRequest(`/${encodeURIComponent(id)}/messages?before=${before}`,HistorySchema)

  const { draft, store } = useMessageDraft(draftKey);
  const { body, confirmed } = draft;
  const sending = draft.status === 'pending', uncertain = draft.status === 'uncertain';
  const closed = !!history.value && !history.value.canSend;
  const announceTyping = useConversationTyping(id, isGroup, !!history.value?.canSend && !history.error && !sending, current.session.user.id)
  const [older, setOlder] = useState<Message[]>([]),
    [cursor, setCursor] = useState<number | null>(null),
    [readError, setReadError] = useState("");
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
  const reloadHistory = history.reload;
  const historyVersion = useRef(0);
  const refreshHistory = useCallback(() => {
    historyVersion.current += 1;
    setOlder([]);
    setCursor(null);
    reloadHistory();
  }, [reloadHistory, setOlder, setCursor]);
  useEffect(() => {
    window.addEventListener('pebble:matching-changed', refreshHistory);
    return () => window.removeEventListener('pebble:matching-changed', refreshHistory);
  }, [refreshHistory]);
  const messages = [
    ...new Map(
      [...older, ...(history.value?.messages ?? []), ...confirmed].map(
        (message) => [message.id, message],
      ),
    ).values(),
  ].sort((a, b) => a.seq - b.seq);
  // Messages that arrive after the conversation opens animate in.
  const [openedAt] = useState(() => Date.now());
  const newest = history.value?.messages.at(-1)?.seq ?? 0;
  const acknowledgedRead = useRef(0);
  const pendingRead = useRef<{ seq: number; controller: AbortController } | null>(null);
  useEffect(() => () => { pendingRead.current?.controller.abort(); }, []);
  const lastMessage = messages.at(-1);
  useLayoutEffect(() => {
    const element = historyElement.current;
    if (!element || !lastMessage || lastVisibleMessage.current === lastMessage.id) return;
    if (!lastVisibleMessage.current || followLatest.current || lastMessage.sender_id === current.session.user.id) {
      followLatest.current = true;
      element.scrollTop = element.scrollHeight;
    }
    lastVisibleMessage.current = lastMessage.id;
  }, [lastMessage, current.session.user.id]);
  useEffect(() => {
    if (history.refreshing || history.error || history.value?.canSend === false || !newest || newest <= acknowledgedRead.current || document.visibilityState !== "visible") return;
    if (pendingRead.current && pendingRead.current.seq >= newest) return;
    pendingRead.current?.controller.abort();
    const controller = new AbortController();
    pendingRead.current = { seq: newest, controller };
    void (isGroup?matchingClient(token).read(id,newest,controller.signal):messagingRequest(`/${encodeURIComponent(id)}/read`,ReadStateSchema,{body:{seq:newest},signal:controller.signal}))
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
  }, [id, newest, changed, token, isGroup, history.refreshing, history.error, history.value?.canSend, history.updatedAt]);
  async function send(event: FormEvent) {
    event.preventDefault();
    if (action.busy) return;
    announceTyping(false)
    const saved = await store.send(draftKey, id, current.session.user.id, canSend, operation =>
      isGroup ? matchingClient(token).send(id, operation) : messagingRequest(`/${encodeURIComponent(id)}/messages`, MessageSchema, { body: operation }));
    if (saved && live.current) {
      haptic('light');
      history.reload();
      changed();
    }
  }
  const others =
    history.value?.participants.filter(
      (person) => person.id !== current.session.user.id,
    ).map(named) ?? [];
  const olderCursor = cursor ?? history.value?.nextCursor;
  const typists = history.value?.canSend && !history.error ? others.filter(person => typing.some(event => event.conversationId === id && event.isGroup === isGroup && event.userId === person.id)) : []
  const typingLabel = typists.length === 1 ? `${typists[0].display_name} is typing` : `${typists.length} people are typing`
  // Event picks: direct chats only, after the history confirms a peer.
  const me = current.session.user.id
  const direct = !isGroup && history.value?.kind === 'direct' && !!others[0]
  const peerName = others[0]?.display_name ?? 'them'
  const picks = useEventPicks(id, !isGroup)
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
        {others[0] && <MemberPhoto person={others[0]} />}
        <button className="chat-identity-button" type="button" aria-label="View conversation members" onClick={() => setPeopleOpen(true)}><h3>
          {group?.name || others.map((person) => person.display_name).join(", ") ||
            "Conversation"}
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
          <ActionButton secondary onClick={() => setPeopleOpen(true)}>View people</ActionButton>
          <ActionButton
          secondary
          disabled={action.busy}
          onClick={() => {
            history.reload();
          }}
        >
          Refresh messages
        </ActionButton>
        {history.value?.kind === "direct" && others[0] && (
          <><SafetyActions id={others[0].id} name={others[0].display_name} />
          <ActionButton secondary onClick={() => setRemoveOpen(true)}>Remove connection</ActionButton></>
        )}
          </div>
        </details>
      </header>
      {peopleOpen && <Modal variant="sheet" title={isGroup ? 'Group members' : 'Conversation members'} close={() => setPeopleOpen(false)}><div className="conversation-members">{history.value?.participants.map(named).map(person => <div className="row item" key={person.id}><MemberPhoto person={person}/><div><b>{person.id === current.session.user.id ? 'You' : person.display_name}</b></div>{person.id !== current.session.user.id && <SafetyActions id={person.id} name={person.display_name}/>}</div>)}</div></Modal>}
      {removeOpen && others[0] && <Modal variant="sheet" title="Remove connection?" close={() => setRemoveOpen(false)}>
        <p>Remove your connection with {others[0].display_name}? This does not block the account or erase saved messages.</p>
        <ErrorMessage>{action.error}</ErrorMessage>
        <ActionButton disabled={action.busy} onClick={() => { void action.run(async () => {
          await connections.remove(others[0].id);
          if (!live.current) return;
          setRemoveOpen(false); history.reload(); changed(); window.dispatchEvent(new Event('pebble:activity-changed'));
        }); }}>Remove connection</ActionButton>
        <ActionButton secondary disabled={action.busy} onClick={() => setRemoveOpen(false)}>Cancel</ActionButton>
      </Modal>}
      {isGroup&&group&&<GroupControls group={group} changed={()=>{refreshHistory();changed()}}/>}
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
        {olderCursor !== null &&
          olderCursor !== undefined &&
          olderCursor >= 0 && (
            <ActionButton
              secondary
              disabled={action.busy}
              onClick={() => {
                void action.run(async () => {
                  const version = historyVersion.current;
                  const value = await historyPage(olderCursor);
                  if (!live.current || version !== historyVersion.current) return;
                  setOlder((items) => [...value.messages, ...items]);
                  setCursor(value.nextCursor ?? -1);
                });
              }}
            >
              Load earlier messages
            </ActionButton>
          )}
        {history.value && !messages.length && (
          <p>No messages yet. Say hello.</p>
        )}
        {messages.map((message, index) => (
          <Fragment key={message.id}>
          {(index === 0 || new Date(messages[index - 1].created_at).toDateString() !== new Date(message.created_at).toDateString()) && <div className="chat-date">{new Date(message.created_at).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}</div>}
          <div
            className={`live-message ${message.sender_id === current.session.user.id ? "mine" : ""} ${Date.parse(message.created_at) > openedAt ? "is-new" : ""}`}
          >
            {isGroup && message.sender_id !== current.session.user.id && <small className="sender-name">{history.value?.participants.find(person => person.id === message.sender_id)?.display_name ?? 'Group member'}</small>}
            {eventLinkId(message.body)
              ? <EventMessageCard eventId={eventLinkId(message.body)!} body={message.body} open={openEvent} />
              : <p>{message.body}</p>}
            <time dateTime={message.created_at}>
              {new Date(message.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
              {message.sender_id === current.session.user.id && ` · ${others.length > 0 && others.every(person => person.last_read_seq >= message.seq) ? 'Read' : 'Sent'}`}
            </time>
          </div>
          </Fragment>
        ))}
        </div>
      </div>
      {!!typists.length && <div className="chat-typing" role="status" aria-label={typingLabel}>
        <span className="typing-dots" aria-hidden="true"><span/><span/><span/></span>
        <span>{typingLabel}…</span>
      </div>}
      <ErrorMessage>{action.error}</ErrorMessage>
      <ErrorMessage>{draft.error}</ErrorMessage>
      {closed && (
        <p className="account-note">This conversation is closed. You can still read earlier messages.</p>
      )}
      <form className="live-composer" onSubmit={(event) => void send(event)}>
        <label className="sr-only" htmlFor="message">
          Message
        </label>
        <textarea
          ref={composer}
          id="message"
          required
          maxLength={2000}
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
