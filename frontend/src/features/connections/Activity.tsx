import { PersonPhoto } from '../account/PersonPhoto'
import { useCallback, useState } from "react";
import { PullToRefresh } from '../../platform/PullToRefresh';
import { Link, useLocation, useNavigate } from "react-router";
import { connections } from "./client";
import { personName } from "./person";
import { useAction } from "../../data/request-hooks";
import { useCachedLoad } from '../../data/useCachedLoad';
import { PageSkeleton } from '@pebble/ui';
import {
  ActionButton,
  ErrorMessage,
  ResourceState,
  Icon,
} from "@pebble/ui";
import { SafetyActions } from "../account/Safety";

export function Activity() {
  const navigate = useNavigate();
  const location = useLocation();
  const fromMessages = location.state?.from === '/messages';
  const people = useCachedLoad(useCallback(async (signal) => {
    const [incoming, connected] = await Promise.all([connections.incoming(signal), connections.connected(signal)]);
    return { incoming, connected };
  }, []), ['connections', 'activity'], 0),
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
                await connections.incoming();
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
        {people.value?.incoming.map(({ person }) => (
          <div className="row between item" key={person.id}>
            <div className="row">
              <PersonPhoto photoId={person.photoId} name={personName(person)} />
              <b>{personName(person)}</b>
            </div>
            <div className="row wrap">
              <ActionButton
                disabled={action.busy || uncertain || people.refreshing}
                onClick={() => {
                  void action.run(async () => {
                    try {
                      setUncertain(true);
                      const { conversationId } = await connections.accept(person.id);
                      setUncertain(false);
                      window.dispatchEvent(new Event("pebble:matching-changed"));
                      if (conversationId) navigate(`/messages/chat?conversation=${encodeURIComponent(conversationId)}`);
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
                      await connections.decline(person.id);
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
              <SafetyActions id={person.id} name={personName(person)} />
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
        {people.value?.connected.map(({ person, conversationId }) => (
          <div className="row between item" key={person.id}>
            <div className="row">
              <PersonPhoto photoId={person.photoId} name={personName(person)} />
              <b>{personName(person)}</b>
            </div>
            {conversationId && (
              <Link
                className="btn light"
                to={`/messages/chat?conversation=${encodeURIComponent(conversationId)}`}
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
