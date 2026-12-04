import { useLayoutEffect, useRef, useState } from "react";
import type { ApprovalDecision } from "@/modules/chat/types";
import {
  beginChatTurn,
  beginDecision,
  beginReplyRetry,
  completeChatTurn,
  completeDecision,
  completeDecisionReply,
  failDecision,
  getChatPause,
  toChatHistory,
  type DisplayMessage,
} from "@/app/_lib/chat-transcript";
import {
  requestApprovalDecision,
  requestApprovalReply,
  requestChat,
} from "@/app/_lib/request";

export function useChat() {
  const [messages, setMessages] = useState<DisplayMessage[]>([]);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const transcript = useRef(messages);
  const nextMessageId = useRef(0);
  const shouldFollow = useRef(false);
  const pause = getChatPause(messages);

  useLayoutEffect(() => {
    if (!shouldFollow.current) return;

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    window.scrollTo({
      top: document.documentElement.scrollHeight,
      behavior: reducedMotion ? "instant" : "smooth",
    });
    shouldFollow.current = false;
  }, [messages]);

  function updateMessages(
    update: (current: DisplayMessage[]) => DisplayMessage[],
  ) {
    // Check and update the transcript before React batches consecutive events.
    const current = transcript.current;
    const next = update(current);
    if (next === current) {
      return false;
    }
    transcript.current = next;
    setMessages(next);
    return true;
  }

  function followIfNearBottom() {
    const distanceFromBottom =
      document.documentElement.scrollHeight -
      window.innerHeight -
      window.scrollY;
    shouldFollow.current = distanceFromBottom <= 120;
  }

  async function sendMessage() {
    const content = draft.trim();
    if (!content) return;

    const shopperId = nextMessageId.current++;
    const replyId = nextMessageId.current++;
    const started = updateMessages((current) =>
      beginChatTurn(current, content, shopperId, replyId),
    );
    if (!started) return;

    const history = toChatHistory(transcript.current);
    shouldFollow.current = true;
    setDraft("");
    setError(null);

    try {
      const result = await requestChat(history, (label) => {
        updateMessages((current) =>
          current.map((message) => {
            if (message.id !== replyId) return message;
            return {
              ...message,
              activity: [...(message.activity ?? []), label],
            };
          }),
        );
      });

      followIfNearBottom();
      updateMessages((current) => completeChatTurn(current, replyId, result));
    } catch (caught) {
      updateMessages((current) => current.filter(({ id }) => id !== replyId));
      setError(
        caught instanceof Error
          ? caught.message
          : "Couldn’t get a reply from local Ollama. Check that Ollama is running, then try again.",
      );
    }
  }

  async function loadDecisionReply(proposalId: string) {
    try {
      const reply = await requestApprovalReply(proposalId);
      followIfNearBottom();
      updateMessages((current) =>
        completeDecisionReply(current, proposalId, reply),
      );
    } catch {
      updateMessages((current) => completeDecisionReply(current, proposalId));
    }
  }

  async function decide(proposalId: string, decision: ApprovalDecision) {
    const shopperId = nextMessageId.current++;
    const started = updateMessages((current) =>
      beginDecision(current, proposalId, decision, shopperId),
    );
    if (!started) return;

    shouldFollow.current = true;
    setError(null);
    try {
      const outcome = await requestApprovalDecision({
        type: "decision",
        proposalId,
        decision,
      });
      const replyId = nextMessageId.current++;
      followIfNearBottom();
      updateMessages((current) => completeDecision(current, outcome, replyId));
      if (outcome.status !== "closed") {
        await loadDecisionReply(proposalId);
      }
    } catch {
      updateMessages((current) => failDecision(current, proposalId));
    }
  }

  async function retryReply(proposalId: string) {
    if (updateMessages((current) => beginReplyRetry(current, proposalId))) {
      await loadDecisionReply(proposalId);
    }
  }

  return {
    messages,
    draft,
    setDraft,
    pause,
    error,
    sendMessage,
    decide,
    retryReply,
  };
}
