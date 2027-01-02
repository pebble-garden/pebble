import { useCallback, useRef, useState } from "react";
import {
  REPORT_CONTEXT_MAX,
  ReportReasonSchema,
  type SubmitReport,
} from "../../../../shared/reports";
import { ApiRequestError } from "../../auth/authorizedRequest";
import { safetyClient } from "./safety-client";
import { useAction, useLoad } from "../../data/request-hooks";
import { ActionButton, ErrorMessage, Icon, Modal, ResourceState } from "@pebble/ui";

// A send can fail without saying whether the report arrived: no answer, an answer that is not
// the API's, or an error on the server's side. Every other failure is the API refusing it.
function outcomeUnknown(failure: unknown) {
  return (
    !(failure instanceof ApiRequestError) ||
    failure.status === 0 ||
    failure.status >= 500 ||
    failure.code === "invalid_response"
  );
}

export function SafetyActions({ id, name, iconOnly = false }: { id: string; name: string; iconOnly?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={iconOnly ? "photo-more round" : "text-link"} aria-label="Block or report" onClick={() => setOpen(true)}>
        {iconOnly ? <Icon name="More" /> : 'Block or report'}
      </button>
      {open && (
        <Modal variant="sheet" title={`Safety · ${name}`} close={() => setOpen(false)}>
          <SafetyForm id={id} />
        </Modal>
      )}
    </>
  );
}
function SafetyForm({ id }: { id: string }) {
  const state = useLoad(
      useCallback((signal) => safetyClient.blockState(id, signal), [id]),
    ),
    action = useAction();
  const [reason, setReason] =
      useState<SubmitReport["reason"]>("Harassment"),
    [context, setContext] = useState(""),
    [reported, setReported] = useState(false),
    [confirm, setConfirm] = useState(false);
  // The report last sent without success. The same words go out again under the same request
  // id, so a report that did arrive is never stored twice.
  const attempt = useRef<SubmitReport | null>(null);
  // Whether that report may have arrived all the same. Nothing else is sent until its receipt
  // has been checked.
  const [unconfirmed, setUnconfirmed] = useState(false);
  const blocked = state.value?.blocked;
  return (
    <>
      <ResourceState
        loading={state.loading}
        error={state.error}
        reload={state.reload}
      />
      <ErrorMessage>{action.error}</ErrorMessage>
      <p className="account-note">
        Blocking hides you and this account from each other and ends any
        connection or request between you. Unblocking does not bring a
        connection back.
      </p>
      {state.value && !confirm && (
        <button
          type="button"
          className={`btn light ${blocked ? '' : 'danger-outline'}`}
          disabled={action.busy}
          onClick={() => setConfirm(true)}
        >
          {blocked ? "Unblock account" : "Block account"}
        </button>
      )}
      {confirm && (
        <div className="notice safety-confirm">
          <p>
            {blocked
              ? "Allow future contact actions again?"
              : "Prevent new contact actions from this account?"}
          </p>
          <button
            type="button"
            className={`btn ${blocked ? '' : 'danger'}`}
            disabled={action.busy}
            onClick={() => {
              void action.run(async () => {
                try {
                  await (blocked
                    ? safetyClient.unblock(id)
                    : safetyClient.block(id));
                } finally {
                  setConfirm(false);
                  state.reload();
                  window.dispatchEvent(new Event("pebble:matching-changed"));
                }
              });
            }}
          >
            {blocked ? "Unblock" : "Block"}
          </button>
          <ActionButton
            secondary
            disabled={action.busy}
            onClick={() => setConfirm(false)}
          >
            Cancel
          </ActionButton>
        </div>
      )}
      <h3 className="section">Report a concern</h3>
      {reported ? (
        <p role="status">
          Your report was received. This does not guarantee a moderation action.
        </p>
      ) : (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void action.run(async () => {
              const last = attempt.current;
              const report =
                last && last.reason === reason && last.context === context
                  ? last
                  : { requestId: crypto.randomUUID(), targetId: id, reason, context };
              attempt.current = report;
              try {
                await safetyClient.report(report);
                setReported(true);
              } catch (failure) {
                if (outcomeUnknown(failure)) setUnconfirmed(true);
                throw failure;
              }
            });
          }}
        >
          <fieldset disabled={action.busy || unconfirmed}>
            <fieldset className="choice-list">
              <legend>Reason</legend>
              {ReportReasonSchema.options.map((option) => (
                <label key={option} className={reason === option ? "is-selected" : ""}>
                  <input
                    type="radio"
                    name={`report-reason-${id}`}
                    value={option}
                    checked={reason === option}
                    onChange={() => setReason(option)}
                  />
                  <span>{option}</span>
                </label>
              ))}
            </fieldset>
            <label>
              Details (optional)
              <textarea
                maxLength={REPORT_CONTEXT_MAX}
                value={context}
                onChange={(event) => setContext(event.target.value)}
              />
            </label>
            <button className="btn">Send report</button>
          </fieldset>
        </form>
      )}
      {unconfirmed && (
        <ActionButton
          secondary
          disabled={action.busy}
          onClick={() => {
            void action.run(async () => {
              const sent = attempt.current;
              if (!sent) return;
              const receipt = await safetyClient
                .receipt(sent.requestId)
                .catch((failure: unknown) => {
                  if (failure instanceof ApiRequestError && failure.code === "not_found")
                    return null;
                  throw failure;
                });
              setUnconfirmed(false);
              if (!receipt)
                throw new Error("That report was not received. You can send it again.");
              setReported(true);
            });
          }}
        >
          Check report receipt
        </ActionButton>
      )}
    </>
  );
}
export function Blocklist() {
  const state = useLoad(useCallback((signal) => safetyClient.blocks(signal), [])),
    action = useAction(),
    [confirm, setConfirm] = useState<string | null>(null);
  return (
    <section className="account-panel">
      <h3>Blocked accounts</h3>
      <ResourceState
        loading={state.loading}
        error={state.error}
        reload={state.reload}
      />
      <ErrorMessage>{action.error}</ErrorMessage>
      {state.value && !state.value.length && <p>No blocked accounts.</p>}
      {state.value?.map((block) => (
        <div key={block.userId} className="row between item">
          <span>{block.displayName ?? 'Someone'}</span>
          <ActionButton
            secondary
            disabled={action.busy}
            onClick={() => setConfirm(block.userId)}
          >
            Unblock
          </ActionButton>
        </div>
      ))}
      {confirm && (
        <Modal
          variant="sheet"
          title="Unblock this account?"
          close={() => {
            if (!action.busy) setConfirm(null);
          }}
        >
          <p>
            They can make new contact requests. Previous connections won’t be
            restored.
          </p>
          <ActionButton
            disabled={action.busy}
            onClick={() => {
              void action.run(async () => {
                try {
                  await safetyClient.unblock(confirm);
                } finally {
                  setConfirm(null);
                  state.reload();
                }
              });
            }}
          >
            Unblock
          </ActionButton>
        </Modal>
      )}
    </section>
  );
}
