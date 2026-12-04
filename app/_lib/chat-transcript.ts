import type {
  ActivityLabel,
  ApprovalDecision,
  ApprovalOutcome,
  ApprovalProposal,
  ApprovalReply,
  ChatMessage,
  ChatSuccessResponse,
} from "@/modules/chat/types";

export type DisplayApproval = { proposal: ApprovalProposal } & (
  | { status: "open" }
  | { status: "closed"; summary?: string }
  | { status: "awaiting"; decision: ApprovalDecision; retry: boolean }
  | {
      status: "decided";
      outcome: Exclude<ApprovalOutcome, { status: "closed" }>;
      reply: "pending" | "failed" | "complete";
    }
);

export type DisplayMessage = ChatMessage & {
  id: number;
  isPending?: boolean;
  activity?: ActivityLabel[];
  products?: ChatSuccessResponse["products"];
  productView?: ChatSuccessResponse["productView"];
  recommendedProductIds?: ChatSuccessResponse["recommendedProductIds"];
  cart?: ChatSuccessResponse["cart"];
  approval?: DisplayApproval;
  approvalReplyFor?: string;
};

export function getChatPause(
  messages: DisplayMessage[],
): "decision" | "reply" | undefined {
  if (messages.some(({ approval }) => approval?.status === "awaiting")) {
    return "decision";
  }
  if (
    messages.some(
      ({ isPending, approvalReplyFor }) => isPending && !approvalReplyFor,
    )
  ) {
    return "reply";
  }
  return undefined;
}

export function beginChatTurn(
  messages: DisplayMessage[],
  content: string,
  shopperId: number,
  replyId: number,
): DisplayMessage[] {
  if (getChatPause(messages)) {
    return messages;
  }
  return [
    ...messages.map((message): DisplayMessage => {
      const approval = message.approval;
      if (approval?.status !== "open") {
        return message;
      }
      return {
        ...message,
        approval: { proposal: approval.proposal, status: "closed" },
      };
    }),
    { id: shopperId, role: "user", content },
    { id: replyId, role: "assistant", content: "", isPending: true },
  ];
}

export function toChatHistory(messages: DisplayMessage[]): ChatMessage[] {
  return messages.flatMap(({ role, content, products, approvalProposalId }) => {
    if (role === "assistant" && products?.length) {
      const shown = products.map(({ name, id }) => `${name} (ID: ${id})`);
      return [
        {
          role,
          content: `${content}\nCatalog products shown: ${shown.join(", ")}.`,
        },
      ];
    }
    if (role === "user" && approvalProposalId) {
      return [{ role, content, approvalProposalId }];
    }
    return content ? [{ role, content }] : [];
  });
}

export function completeChatTurn(
  messages: DisplayMessage[],
  replyId: number,
  {
    content,
    products,
    productView,
    recommendedProductIds,
    cart,
    proposal,
  }: ChatSuccessResponse,
): DisplayMessage[] {
  return messages.map((message) =>
    message.id === replyId
      ? {
          ...message,
          isPending: false,
          content,
          products,
          productView,
          recommendedProductIds,
          cart,
          approval: proposal ? { proposal, status: "open" } : undefined,
        }
      : message,
  );
}

function getApproval(messages: DisplayMessage[], proposalId: string) {
  return messages.find(({ approval }) => approval?.proposal.id === proposalId)
    ?.approval;
}

function updateApproval(
  messages: DisplayMessage[],
  approval: DisplayApproval,
): DisplayMessage[] {
  return messages.map((message) =>
    message.approval?.proposal.id === approval.proposal.id
      ? { ...message, approval }
      : message,
  );
}

export function beginDecision(
  messages: DisplayMessage[],
  proposalId: string,
  decision: ApprovalDecision,
  shopperId: number,
): DisplayMessage[] {
  const approval = getApproval(messages, proposalId);
  if (
    approval?.status === "awaiting" &&
    approval.retry &&
    approval.decision === decision
  ) {
    return updateApproval(messages, { ...approval, retry: false });
  }
  if (approval?.status !== "open" || getChatPause(messages)) {
    return messages;
  }
  const { proposal } = approval;
  const label =
    decision === "approve" ? proposal.review.approveLabel : "Cancel";
  return [
    ...updateApproval(messages, {
      proposal,
      status: "awaiting",
      decision,
      retry: false,
    }),
    {
      id: shopperId,
      role: "user",
      content: label,
      approvalProposalId: proposalId,
    },
  ];
}

export function failDecision(messages: DisplayMessage[], proposalId: string) {
  const approval = getApproval(messages, proposalId);
  return approval?.status === "awaiting"
    ? updateApproval(messages, { ...approval, retry: true })
    : messages;
}

export function completeDecision(
  messages: DisplayMessage[],
  outcome: ApprovalOutcome,
  replyId: number,
): DisplayMessage[] {
  const approval = getApproval(messages, outcome.proposalId);
  if (approval?.status !== "awaiting") {
    return messages;
  }
  const { proposal } = approval;
  if (outcome.status === "closed") {
    return updateApproval(messages, {
      proposal,
      status: "closed",
      summary: outcome.summary,
    });
  }
  return [
    ...updateApproval(messages, {
      proposal,
      status: "decided",
      outcome,
      reply: "pending",
    }),
    {
      id: replyId,
      role: "assistant",
      content: "",
      isPending: true,
      approvalReplyFor: proposal.id,
      approval:
        outcome.status === "replaced"
          ? { proposal: outcome.replacement, status: "open" }
          : undefined,
    },
  ];
}

export function beginReplyRetry(
  messages: DisplayMessage[],
  proposalId: string,
) {
  const approval = getApproval(messages, proposalId);
  if (approval?.status !== "decided" || approval.reply !== "failed") {
    return messages;
  }
  return updateApproval(messages, { ...approval, reply: "pending" }).map(
    (message) =>
      message.approvalReplyFor === proposalId
        ? { ...message, isPending: true }
        : message,
  );
}

export function completeDecisionReply(
  messages: DisplayMessage[],
  proposalId: string,
  reply?: ApprovalReply,
) {
  const approval = getApproval(messages, proposalId);
  if (approval?.status !== "decided" || approval.reply !== "pending") {
    return messages;
  }
  return updateApproval(messages, {
    ...approval,
    reply: reply ? "complete" : "failed",
  }).map((message) =>
    message.approvalReplyFor === proposalId
      ? { ...message, isPending: false, content: reply?.content ?? "" }
      : message,
  );
}
