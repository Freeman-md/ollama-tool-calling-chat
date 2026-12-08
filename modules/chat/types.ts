import { z } from "zod";
import type { Tool } from "ollama";
import type { CartSnapshot } from "@/modules/cart/types";
import type { Product } from "@/modules/catalog/types";
import type {
  ChatErrorResponseSchema,
  ChatMessageSchema,
  ChatRequestSchema,
  ChatSuccessResponseSchema,
  ActivityLabelSchema,
  ChatStreamEventSchema,
  ApprovalOutcomeSchema,
  ApprovalReplySchema,
  ApprovalRequestSchema,
  ApprovalReviewSchema,
} from "./contract";

export type ChatMessage = z.infer<typeof ChatMessageSchema>;
export type ChatRequest = z.infer<typeof ChatRequestSchema>;
export type ChatSuccessResponse = z.infer<typeof ChatSuccessResponseSchema>;
export type ChatErrorResponse = z.infer<typeof ChatErrorResponseSchema>;
export type ActivityLabel = z.infer<typeof ActivityLabelSchema>;
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;
export type ApprovalRequest = z.infer<typeof ApprovalRequestSchema>;
export type ApprovalDecisionRequest = Extract<
  ApprovalRequest,
  { type: "decision" }
>;
export type ApprovalDecision = ApprovalDecisionRequest["decision"];
export type ApprovalOutcome = z.infer<typeof ApprovalOutcomeSchema>;
export type ApprovalReply = z.infer<typeof ApprovalReplySchema>;
export type ApprovalReview = z.infer<typeof ApprovalReviewSchema>;
export type ApprovalProposal = NonNullable<ChatSuccessResponse["proposal"]>;

export type ToolResult = {
  content: string;
  products?: Product[];
  eligibleProducts?: Product[];
  productView?: ChatSuccessResponse["productView"];
  cart?: CartSnapshot;
};
export type ReviewedAction = {
  review: ApprovalReview;
  execute(): ToolResult & { summary: string };
};

export type ApprovalCandidate = {
  describe(): string;
  review(): ReviewedAction | { reason: string };
};

export type ToolRegistration = { definition: Tool } & (
  | { approval: "direct"; prepare(arguments_: unknown): () => ToolResult }
  | {
      approval: "required";
      prepare(arguments_: unknown): ApprovalCandidate;
    }
);
