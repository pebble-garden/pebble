import { useCallback, useState } from "react";
import { PullToRefresh } from './PullToRefresh';
import { Link, useLocation, useNavigate } from "react-router";
import { respondToConnectionRequest } from "./request-actions";
import { connections } from "../features/connections/client";
import { useAction } from "./hooks";
import { useCachedLoad } from '../data/useCachedLoad';
import { PageSkeleton } from './loading/PageSkeleton';
import {
  ActionButton,
  PersonPhoto,
  ErrorMessage,
  ResourceState,
  Icon,
} from "./common";
import { useCurrent } from "./current";
import { SafetyActions } from "./Safety";

export function Activity() {
  const navigate = useNavigate();
  const location = useLocation();
  const fromMessages = location.state?.from === '/messages';
  const current = useCurrent();
  const people = useCachedLoad(useCallback((signal) => connections.list(signal), []), ['connections'], 0),
    action = useAction();
  const [uncertain, setUncertain] = useState(false);
  return (
    <div className="activity-page">
      <Link className="account-back" to={fromMessages ? "/messages" : "/matchmaking"}><Icon name="Back"/>{fromMessages ? "Messages" : "Discover"}</Link>
      <div className="pagehead">
        <h2>Your little updates.</h2>
        <ActionButton
          secondary
          disabled={action.busy || people.loading}
          onClick={() => {
            void action.run(async () => {
              if (uncertain) {
                await connections.list();
                setUncertain(false);
              }
              people.reload();
            });
          }}
        >
          Refresh
        </ActionButton>
      </div>
      <PullToRefresh onRefresh={people.reload} label="Refreshing activity"/>
      <ErrorMessage>{action.error}</ErrorMessage>
      {uncertain && !action.busy && <p role="status">The request response is unconfirmed. Refresh before another change.</p>}
      <section className="card" id="requests">
        <h3>Connection requests</h3>
        <ResourceState
          loading={people.loading}
          error={people.error}
          reload={people.reload}
          skeleton={<PageSkeleton view="list" label="Loading connections"/>}
        />
        {people.value && !people.value.incoming.length && (
          <p className="activity-empty-line"><Icon name="AddFriend"/><span>No pending requests.</span></p>
        )}
        {people.value?.incoming.map((person) => (
          <div className="row between item" key={person.id}>
            <div className="row">
              <PersonPhoto id={person.id} name={person.display_name} fallback={person.avatar_url} />
              <b>{person.display_name}</b>
            </div>
            <div className="row wrap">
              <ActionButton
                disabled={action.busy || uncertain || people.refreshing}
                onClick={() => {
                  void action.run(async () => {
                    try {
                      setUncertain(true);
                      const result = await respondToConnectionRequest(current.session.access_token, person, true);
                      setUncertain(false);
                      window.dispatchEvent(new Event("pebble:matching-changed"));
                      if (result.conversationId) navigate(`/messages/chat?conversation=${encodeURIComponent(result.conversationId)}`);
                    } finally {
                      people.reload();
                      window.dispatchEvent(
                        new Event("pebble:activity-changed"),
                      );
                    }
                  });
                }}
              >
                Accept
              </ActionButton>
              <ActionButton
                secondary
                disabled={action.busy || uncertain || people.refreshing}
                onClick={() => {
                  void action.run(async () => {
                    try {
                      setUncertain(true);
                      await respondToConnectionRequest(current.session.access_token, person, false);
                      setUncertain(false);
                      window.dispatchEvent(new Event("pebble:matching-changed"));
                    } finally {
                      people.reload();
                      window.dispatchEvent(new Event("pebble:activity-changed"));
                    }
                  });
                }}
              >
                Decline
              </ActionButton>
              <SafetyActions id={person.id} name={person.display_name} />
            </div>
          </div>
        ))}
      </section>
      <section className="card section">
        <h3>Your connections</h3>
        <ResourceState loading={people.loading} error={people.error} reload={people.reload} skeleton={<PageSkeleton view="list" label="Loading connections"/>}/>
        {people.value && !people.value.connected.length && (
          <p className="activity-empty-line"><Icon name="Friends"/><span>No connections yet.</span><Link className="text-link" to="/matchmaking">Discover</Link></p>
        )}
        {people.value?.connected.map((person) => (
          <div className="row between item" key={person.id}>
            <div className="row">
              <PersonPhoto id={person.id} name={person.display_name} fallback={person.avatar_url} />
              <b>{person.display_name}</b>
            </div>
            {person.conversationId && (
              <Link
                className="btn light"
                to={`/messages/chat?conversation=${encodeURIComponent(person.conversationId)}`}
              >
                Message
              </Link>
            )}
          </div>
        ))}
      </section>
    </div>
  );
}
