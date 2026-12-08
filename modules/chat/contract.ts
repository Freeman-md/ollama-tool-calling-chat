import { z } from "zod";
import { CartSnapshotSchema } from "@/modules/cart/types";
import { ProductSchema } from "@/modules/catalog/types";

const ProposalIdSchema = z.uuid();

export const ChatMessageSchema = z.object({
  role: z.enum(["user", "assistant"]),
  content: z.string(),
  approvalProposalId: ProposalIdSchema.optional(),
});

export const ChatRequestSchema = z.object({
  messages: z.array(ChatMessageSchema).min(1),
});

export const ProductViewSchema = z.enum(["compact", "detailed"]);

const ApprovalDecisionSchema = z.enum(["approve", "cancel"]);

export const ApprovalReviewSchema = z.strictObject({
  title: z.string().min(1),
  approveLabel: z.string().min(1),
  details: z.array(
    z.strictObject({
      label: z.string().min(1),
      value: z.union([
        z.string(),
        z.strictObject({ pence: z.number().int().nonnegative() }),
      ]),
    }),
  ),
});

const ApprovalProposalSchema = z.object({
  id: ProposalIdSchema,
  review: ApprovalReviewSchema,
});

export const ApprovalRequestSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("decision"),
    proposalId: ProposalIdSchema,
    decision: ApprovalDecisionSchema,
  }),
  z.strictObject({ type: z.literal("reply"), proposalId: ProposalIdSchema }),
]);

const outcomeFields = {
  proposalId: ProposalIdSchema,
  summary: z.string().min(1),
};

export const ApprovalOutcomeSchema = z.discriminatedUnion("status", [
  z.object({
    ...outcomeFields,
    status: z.literal("approved"),
    cart: CartSnapshotSchema.optional(),
  }),
  z.object({ ...outcomeFields, status: z.literal("cancelled") }),
  z.object({
    ...outcomeFields,
    status: z.literal("replaced"),
    replacement: ApprovalProposalSchema,
  }),
  z.object({ ...outcomeFields, status: z.literal("unavailable") }),
  z.object({ ...outcomeFields, status: z.literal("closed") }),
]);

export const ApprovalReplySchema = z.object({
  content: z.string().trim().min(1),
});

export const ChatSuccessResponseSchema = z.object({
  content: z.string(),
  toolNames: z.array(z.string()).optional(),
  toolName: z.string().optional(),
  products: z.array(ProductSchema).optional(),
  productView: ProductViewSchema.optional(),
  recommendedProductIds: z.array(z.string()).optional(),
  cart: CartSnapshotSchema.optional(),
  proposal: ApprovalProposalSchema.optional(),
});

export const ChatErrorResponseSchema = z.object({
  error: z.string(),
});

export const ActivityLabelSchema = z.enum([
  "Browsing the catalog…",
  "Searching products…",
  "Checking product details…",
  "Checking your basket…",
]);

export const ChatStreamEventSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("activity"), label: ActivityLabelSchema }),
  z.object({
    type: z.literal("complete"),
    data: ChatSuccessResponseSchema.omit({ toolNames: true, toolName: true }),
  }),
  z.object({ type: z.literal("error"), error: z.string() }),
]);
