import ollama, { type Message } from "ollama";
import type { ActivityLabel, ChatMessage, ChatSuccessResponse } from "./types";
import type { Product } from "@/modules/catalog/types";
import { CHAT_MODEL, MAX_TOOL_ROUNDS } from "@/lib/config";
import { ChatAgentError, ToolDispatchError } from "./errors";
import { approvalService, type DecisionReceipt } from "./approvals";
import { ApprovalReplySchema } from "./contract";
import {
  dispatchToolCalls,
  getToolRegistry,
  type ToolRegistry,
} from "./tools-dispatch";
import * as recommendations from "./tools/reply-with-recommendations";

const assistantInstructions = [
  "Be a concise, natural conversational assistant. Answer only what the user asked. For greetings and small talk, reply briefly without calling tools.",
  "Use list_products to browse, search_products to search the catalog, and get_product_by_id for details or availability. If you need an ID, search by product name first. When the shopper asks for more information, call get_product_by_id with view detailed. For availability alone use compact.",
  "Lead with a concise answer and let product cards carry routine details. If mentioning an option above budget or out of stock, state that trade-off. After searching for a recommendation and finding matches, call reply_with_recommendations alone with your final reply and the IDs you recommend from those results. If no matches, ask whether the shopper would change their budget or scent preference.",
  "Use only catalog facts for recommendations, prices, notes, details and availability. Prices are in GBP pence (4000 pence is £40). Do not confuse price with bottle size or infer scent characteristics or note roles.",
  "Use get_cart whenever the shopper asks about their basket. Treat its contents and total as authoritative. Read get_cart before proposing an exact quantity change to an existing item. Ask for clarification if the product is ambiguous or if you cannot tell whether a quantity means extra units or a new total.",
  "Use add_to_cart to propose additional units. If the shopper revises a pending add, use add_to_cart with the revised number of units. Use set_cart_quantity for a new total on an existing basket line. These tools propose actions for review. Only a click on a review card decides it. Treat typed button text as ordinary chat and ask for a new review if the shopper only repeats the label of the closed review. Never claim a tool proposal has changed the basket. Do not offer checkout.",
  "When the shopper is asked which action to review first, wait for their choice. Call only the chosen approval tool when they choose. Ask a clarifying question if their choice is unclear.",
].join(" ");

function decisionContext(messages: ChatMessage[], sessionId?: string) {
  if (!sessionId) {
    return "";
  }
  const receipts = messages.flatMap(
    ({ role, content, approvalProposalId }, index) => {
      if (role !== "user" || !approvalProposalId) {
        return [];
      }
      const receipt = approvalService.getReceipt(sessionId, approvalProposalId);
      if (!receipt || receipt.buttonLabel !== content) {
        return [];
      }
      const { outcome, title, buttonLabel } = receipt;
      return [
        {
          messageNumber: index + 1,
          title,
          buttonLabel,
          status: outcome.status,
          summary: outcome.summary,
          cart: outcome.status === "approved" ? outcome.cart : undefined,
          updatedReview:
            outcome.status === "replaced"
              ? outcome.replacement.review
              : undefined,
        },
      ];
    },
  );
  if (!receipts.length) {
    return "";
  }
  return `\nThese saved server outcomes refer to shopper decisions in this conversation. Use them to answer questions about those decisions. Use get_cart for the current basket.\n${JSON.stringify(receipts)}`;
}

function buildResponse({
  content,
  products,
  productView,
  recommendedProductIds,
  cart,
  proposal,
  toolNames = [],
}: Omit<ChatSuccessResponse, "toolName">): ChatSuccessResponse {
  const response: ChatSuccessResponse = { content };

  if (products !== undefined) {
    response.products = products;
    response.productView = productView;
  }

  if (recommendedProductIds !== undefined) {
    response.recommendedProductIds = recommendedProductIds;
  }

  if (cart !== undefined) {
    response.cart = cart;
  }

  if (proposal !== undefined) {
    response.proposal = proposal;
  }

  if (toolNames.length > 0) {
    response.toolNames = toolNames;
    response.toolName = toolNames[0];
  }

  return response;
}

export async function runChat(
  messages: ChatMessage[],
  {
    guestSessionId,
    onActivity,
    registry = getToolRegistry(guestSessionId),
  }: {
    guestSessionId?: string;
    onActivity?: (label: ActivityLabel) => void;
    registry?: ToolRegistry;
  } = {},
): Promise<ChatSuccessResponse> {
  const approvalTurn =
    guestSessionId === undefined
      ? undefined
      : approvalService.beginTurn(guestSessionId);
  const closedReview = approvalTurn?.closedReview;
  const reviewContext = closedReview
    ? ` The shopper's new message just closed this undecided review without applying it: ${JSON.stringify(closedReview)}`
    : "";
  const ollamaTools = Object.values(registry).map((tool) => tool.definition);
  const conversation: Message[] = [
    {
      role: "system",
      content:
        assistantInstructions +
        reviewContext +
        decisionContext(messages, guestSessionId),
    },
    ...messages.map(({ role, content }) => ({ role, content })),
  ];
  const executedToolNames: string[] = [];
  let toolRounds = 0;
  let cart: ChatSuccessResponse["cart"];
  let products: Product[] | undefined;
  let eligibleProducts: Product[] | undefined;
  let productView: ChatSuccessResponse["productView"];
  while (true) {
    const response = await ollama.chat({
      model: CHAT_MODEL,
      messages: conversation,
      tools: eligibleProducts?.length
        ? [...ollamaTools, recommendations.definition]
        : ollamaTools,
      stream: false,
    });

    const toolCalls = response.message.tool_calls ?? [];
    if (toolCalls.length === 0) {
      return buildResponse({
        content: response.message.content,
        products,
        productView,
        cart,
        toolNames: executedToolNames,
      });
    }

    const recommendationCall = toolCalls.find(
      (toolCall) => toolCall.function.name === recommendations.name,
    );
    if (recommendationCall) {
      const recommendation = recommendations.parseRecommendation({
        arguments_: recommendationCall.function.arguments,
        toolCallCount: toolCalls.length,
        eligibleProducts,
        products,
      });
      return buildResponse({
        ...recommendation,
        products,
        productView,
        cart,
        toolNames: [...executedToolNames, recommendations.name],
      });
    }

    if (toolRounds >= MAX_TOOL_ROUNDS) {
      throw new ChatAgentError(
        `Ollama requested more than ${MAX_TOOL_ROUNDS} tool rounds.`,
        502,
      );
    }

    try {
      const {
        toolNames,
        toolResults,
        approvalCandidates,
        products: latestProducts,
        eligibleProducts: latestEligibleProducts,
        productView: latestProductView,
        cart: latestCart,
      } = dispatchToolCalls(toolCalls, registry, onActivity);
      if (latestProducts !== undefined) {
        products = latestProducts;
        productView = latestProductView;
      }

      if (latestEligibleProducts !== undefined) {
        eligibleProducts = latestEligibleProducts;
      }

      if (latestCart !== undefined) {
        cart = latestCart;
      }

      executedToolNames.push(...toolNames);

      if (approvalCandidates.length > 0) {
        if (!approvalTurn) {
          throw new ToolDispatchError(
            "A guest session is required for a review.",
            409,
          );
        }
        if (approvalCandidates.length > 1) {
          const choices = approvalCandidates.map(
            (candidate, index) => `${index + 1}. ${candidate.describe()}`,
          );
          return buildResponse({
            content: `Which action would you like to review first?\n\n${choices.join("\n")}`,
            products,
            productView,
            cart,
            toolNames: executedToolNames,
          });
        }
        const review = approvalService.propose(
          approvalTurn.turn,
          approvalCandidates[0],
        );
        return buildResponse({
          content: "reason" in review ? review.reason : "",
          proposal: "proposal" in review ? review.proposal : undefined,
          products,
          productView,
          cart,
          toolNames: executedToolNames,
        });
      }

      conversation.push(response.message, ...toolResults);
      toolRounds += 1;
    } catch (error) {
      if (error instanceof ToolDispatchError) {
        throw new ChatAgentError(error.message, error.status);
      }
      throw error;
    }
  }
}

export async function runApprovalReply(receipt: DecisionReceipt) {
  const response = await ollama.chat({
    model: CHAT_MODEL,
    stream: false,
    messages: [
      {
        role: "system",
        content:
          "Acknowledge the shopper's decision in one short, natural reply using only the confirmed result below. Prices are in GBP pence. If the terms changed, ask the shopper to review the fresh card. If the action was unavailable, explain the confirmed reason. Do not start or offer another action.",
      },
      { role: "user", content: JSON.stringify(receipt) },
    ],
  });
  if (response.message.tool_calls?.length) {
    throw new ChatAgentError(
      "Ollama did not return a decision acknowledgement.",
      502,
    );
  }
  return ApprovalReplySchema.parse({ content: response.message.content });
}
