import { useId } from "react";
import type { DisplayApproval } from "@/app/_lib/chat-transcript";
import type { ApprovalDecision } from "@/modules/chat/types";

const formatPrice = new Intl.NumberFormat("en-GB", {
  style: "currency",
  currency: "GBP",
});

type ApprovalCardProps = {
  approval: DisplayApproval;
  onDecision?: (id: string, decision: ApprovalDecision) => void;
  onRetryReply?: (id: string) => void;
};

export function ApprovalCard({
  approval,
  onDecision,
  onRetryReply,
}: ApprovalCardProps) {
  const titleId = useId();
  const { id, review } = approval.proposal;
  const outcome = approval.status === "decided" ? approval.outcome : undefined;
  const decisionStatus = outcome?.status;
  const canDecide = approval.status === "open" && onDecision !== undefined;
  const canRetryDecision = approval.status === "awaiting" && approval.retry;
  const canRetryReply =
    approval.status === "decided" && approval.reply === "failed";
  const showDecisionButtons =
    decisionStatus !== "approved" && decisionStatus !== "cancelled";

  let status: string | undefined;
  if (approval.status === "awaiting") {
    status = "Awaiting result";
  } else if (decisionStatus === "approved") {
    status = "Approved";
  } else if (decisionStatus === "cancelled") {
    status = "Cancelled";
  } else if (approval.status === "closed" || outcome) {
    status = "Closed";
  }
  const summary =
    approval.status === "closed" ? approval.summary : outcome?.summary;
  const total =
    outcome?.status === "approved" && outcome.cart
      ? formatPrice.format(outcome.cart.totalPence / 100)
      : undefined;
  const details = review.details.map(({ label, value }) => ({
    label,
    value:
      typeof value === "string" ? value : formatPrice.format(value.pence / 100),
  }));

  function approve() {
    onDecision?.(id, "approve");
  }

  function cancel() {
    onDecision?.(id, "cancel");
  }

  function retryDecision() {
    if (approval.status === "awaiting") {
      onDecision?.(id, approval.decision);
    }
  }

  function retryReply() {
    onRetryReply?.(id);
  }

  return (
    <section className="approval-card" aria-labelledby={titleId}>
      <header className="approval-heading">
        <h2 id={titleId}>{review.title}</h2>
        {status && <strong>{status}</strong>}
      </header>
      <dl className="approval-details">
        {details.map(({ label, value }) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
        {total && (
          <div className="approval-total">
            <dt>Confirmed basket total</dt>
            <dd>{total}</dd>
          </div>
        )}
      </dl>
      {summary && <p className="approval-note">{summary}</p>}
      {canRetryDecision && (
        <p className="approval-note">
          Retry to check whether your decision went through.
        </p>
      )}
      {canRetryReply && (
        <p className="approval-note">
          The decision is confirmed. The assistant reply didn’t arrive.
        </p>
      )}
      {(showDecisionButtons || canRetryReply) && (
        <div className="approval-actions">
          {showDecisionButtons && (
            <>
              <button type="button" onClick={cancel} disabled={!canDecide}>
                Cancel
              </button>
              <button
                className="approval-confirm"
                type="button"
                onClick={approve}
                disabled={!canDecide}
              >
                {review.approveLabel}
              </button>
            </>
          )}
          {canRetryDecision && (
            <button type="button" onClick={retryDecision}>
              Retry
            </button>
          )}
          {canRetryReply && (
            <button type="button" onClick={retryReply}>
              Retry reply
            </button>
          )}
        </div>
      )}
    </section>
  );
}
