import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ApprovalReviewSchema } from "./contract";
import { ToolDispatchError } from "./errors";
import type {
  ApprovalCandidate,
  ApprovalDecisionRequest,
  ApprovalOutcome,
  ApprovalProposal,
  ApprovalReply,
  ApprovalReview,
} from "./types";

type ApprovalTurn = { sessionId: string; pending?: ApprovalProposal };
type RecordedOutcome = Exclude<ApprovalOutcome, { status: "closed" }>;
export type DecisionReceipt = {
  decision: ApprovalDecisionRequest["decision"];
  outcome: RecordedOutcome;
  title: string;
  buttonLabel: string;
  result?: string;
};
type ProposalState =
  | {
      status: "open";
      turn: ApprovalTurn;
      candidate: ApprovalCandidate;
      review: ApprovalReview;
    }
  | {
      status: "decided";
      receipt: DecisionReceipt;
      reply?: Promise<ApprovalReply>;
    };

const turns = new Map<string, ApprovalTurn>();
const proposals = new Map<
  string,
  { sessionId: string; state: ProposalState }
>();
const replyTimeoutMs = 75_000;

function getDecidedState(sessionId: string | undefined, proposalId: string) {
  const proposal = proposals.get(proposalId);
  if (
    proposal &&
    proposal.sessionId === sessionId &&
    proposal.state.status === "decided"
  ) {
    return proposal.state;
  }
}

function openProposal(
  turn: ApprovalTurn,
  candidate: ApprovalCandidate,
  review: ApprovalReview,
): ApprovalProposal {
  const proposal = { id: randomUUID(), review };
  proposals.set(proposal.id, {
    sessionId: turn.sessionId,
    state: { status: "open", turn, candidate, review },
  });
  turn.pending = proposal;
  return proposal;
}

function updatedTermsSummary(before: ApprovalReview, after: ApprovalReview) {
  const changedLabels = after.details
    .filter((row) => !before.details.some((old) => isDeepStrictEqual(row, old)))
    .map(({ label }) => label.toLowerCase());
  if (changedLabels.length === 0) {
    return "The action details changed. Review the updated terms.";
  }
  const changed = new Intl.ListFormat("en-GB").format(changedLabels);
  return `The reviewed terms changed. Check the new ${changed}.`;
}

export const approvalService = {
  beginTurn(sessionId: string) {
    const previous = turns.get(sessionId)?.pending;
    if (previous) {
      proposals.delete(previous.id);
    }
    const turn: ApprovalTurn = { sessionId };
    turns.set(sessionId, turn);
    return { turn, closedReview: previous?.review };
  },

  propose(
    turn: ApprovalTurn,
    candidate: ApprovalCandidate,
  ): { proposal: ApprovalProposal } | { reason: string } {
    if (turns.get(turn.sessionId) !== turn || turn.pending) {
      throw new ToolDispatchError(
        "This chat turn cannot open another review.",
        409,
      );
    }
    const action = candidate.review();
    return "reason" in action
      ? { reason: action.reason }
      : {
          proposal: openProposal(
            turn,
            candidate,
            ApprovalReviewSchema.parse(action.review),
          ),
        };
  },

  decide(
    sessionId: string | undefined,
    { proposalId, decision }: ApprovalDecisionRequest,
  ): ApprovalOutcome {
    const proposal = proposals.get(proposalId);
    if (!proposal || proposal.sessionId !== sessionId) {
      return {
        proposalId,
        status: "closed",
        summary: "This review is closed or unavailable. Ask for a new review.",
      };
    }

    const { state } = proposal;
    if (state.status === "decided") {
      if (state.receipt.decision === decision) {
        return state.receipt.outcome;
      }
      return {
        proposalId,
        status: "closed",
        summary: "This review already has a recorded decision.",
      };
    }

    const { turn, candidate, review } = state;
    let outcome: RecordedOutcome;
    let result: string | undefined;

    if (decision === "cancel") {
      outcome = {
        proposalId,
        status: "cancelled",
        summary: "The action was skipped.",
      };
    } else {
      const action = candidate.review();
      if ("reason" in action) {
        outcome = { proposalId, status: "unavailable", summary: action.reason };
      } else {
        const terms = ApprovalReviewSchema.parse(action.review);
        if (!isDeepStrictEqual(review, terms)) {
          const replacement = openProposal(turn, candidate, terms);
          outcome = {
            proposalId,
            status: "replaced",
            summary: updatedTermsSummary(review, terms),
            replacement,
          };
        } else {
          // Recheck, apply, and save the receipt in one synchronous operation.
          const execution = action.execute();
          result = execution.content;
          outcome = {
            proposalId,
            status: "approved",
            summary: execution.summary,
            cart: execution.cart,
          };
        }
      }
    }

    if (turn.pending?.id === proposalId) {
      turn.pending = undefined;
    }
    proposal.state = {
      status: "decided",
      receipt: {
        decision,
        outcome,
        title: review.title,
        buttonLabel: decision === "approve" ? review.approveLabel : "Cancel",
        result,
      },
    };
    return outcome;
  },

  getReceipt(sessionId: string, proposalId: string) {
    return getDecidedState(sessionId, proposalId)?.receipt;
  },

  reply(
    sessionId: string | undefined,
    proposalId: string,
    generate: (receipt: DecisionReceipt) => Promise<ApprovalReply>,
  ): Promise<ApprovalReply> {
    const state = getDecidedState(sessionId, proposalId);
    if (!state) {
      throw new ToolDispatchError(
        "This decision result could not be found.",
        404,
      );
    }
    if (!state.reply) {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        deadline = setTimeout(() => {
          reject(
            new ToolDispatchError(
              "Timed out waiting for the assistant reply.",
              504,
            ),
          );
        }, replyTimeoutMs);
      });
      const generated = Promise.resolve().then(() => generate(state.receipt));
      state.reply = Promise.race([generated, timeout])
        .catch((error) => {
          state.reply = undefined;
          throw error;
        })
        .finally(() => clearTimeout(deadline));
    }
    return state.reply;
  },
};
