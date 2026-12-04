import {
  ApprovalOutcomeSchema,
  ApprovalReplySchema,
  ApprovalRequestSchema,
  ChatErrorResponseSchema,
  ChatRequestSchema,
  ChatStreamEventSchema,
} from "@/modules/chat/contract";
import type {
  ActivityLabel,
  ApprovalDecisionRequest,
  ApprovalRequest,
  ChatMessage,
  ChatSuccessResponse,
} from "@/modules/chat/types";

const unavailableMessage =
  "Couldn’t get a reply from local Ollama. Check that Ollama is running, then try again.";

export async function requestChat(
  messages: ChatMessage[],
  onActivity?: (label: ActivityLabel) => void,
): Promise<ChatSuccessResponse> {
  const requestBody = ChatRequestSchema.parse({ messages });
  let response: Response;

  try {
    response = await fetch("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requestBody),
    });
  } catch {
    throw new Error(unavailableMessage);
  }

  if (!response.ok) {
    const body: unknown = await response.json().catch(() => null);
    const error = ChatErrorResponseSchema.safeParse(body);
    throw new Error(error.success ? error.data.error : unavailableMessage);
  }

  if (!response.body) {
    throw new Error(unavailableMessage);
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read().catch(() => {
        throw new Error(unavailableMessage);
      });
      if (done) {
        throw new Error(unavailableMessage);
      }
      buffer += decoder.decode(value, { stream: true });
      let newline = buffer.indexOf("\n");
      while (newline !== -1) {
        const line = buffer.slice(0, newline);
        buffer = buffer.slice(newline + 1);
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          throw new Error(unavailableMessage);
        }
        const event = ChatStreamEventSchema.safeParse(parsed);
        if (!event.success) {
          throw new Error(unavailableMessage);
        }
        if (event.data.type === "activity") {
          onActivity?.(event.data.label);
        } else if (event.data.type === "error") {
          throw new Error(event.data.error);
        } else {
          return event.data.data;
        }
        newline = buffer.indexOf("\n");
      }
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

async function postApproval(command: ApprovalRequest, timeout: number) {
  const response = await fetch("/api/chat/approval", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ApprovalRequestSchema.parse(command)),
    signal: AbortSignal.timeout(timeout),
  });
  const body: unknown = await response.json();
  return { response, body };
}

export async function requestApprovalDecision(
  command: ApprovalDecisionRequest,
) {
  const { response, body } = await postApproval(command, 10_000);
  const outcome = ApprovalOutcomeSchema.parse(body);
  const definitive =
    outcome.status === "closed" ? response.status === 409 : response.ok;
  if (!definitive || outcome.proposalId !== command.proposalId) {
    throw new Error("Unable to confirm your decision.");
  }
  return outcome;
}

export async function requestApprovalReply(proposalId: string) {
  const { response, body } = await postApproval(
    { type: "reply", proposalId },
    90_000,
  );
  if (!response.ok) {
    throw new Error("Unable to get a decision reply.");
  }
  return ApprovalReplySchema.parse(body);
}
