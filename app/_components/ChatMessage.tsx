import Markdown from "react-markdown";
import type { ApprovalDecision } from "@/modules/chat/types";
import type { DisplayMessage } from "@/app/_lib/chat-transcript";
import { ApprovalCard } from "./ApprovalCard";
import { AssistantActivity } from "./AssistantActivity";
import { BasketSummary } from "./BasketSummary";
import { ProductCard } from "./ProductCard";

type ChatMessageProps = {
  message: DisplayMessage;
  onDecision?: (id: string, decision: ApprovalDecision) => void;
  onRetryReply?: (id: string) => void;
};

export function ChatMessage({
  message,
  onDecision,
  onRetryReply,
}: ChatMessageProps) {
  const products = message.products ?? [];
  const recommendedProductIds = message.recommendedProductIds ?? [];
  const hasProducts = products.length > 0;
  const isPending = message.isPending === true;
  const messageClass = `message ${message.role}`;

  if (message.role === "user") {
    return (
      <article className={messageClass}>
        <p>{message.content}</p>
      </article>
    );
  }

  if (
    message.approvalReplyFor &&
    !message.approval &&
    !message.content &&
    !isPending
  ) {
    return null;
  }

  return (
    <article className={messageClass}>
      <span className="assistant-mark" aria-hidden="true">
        ✳
      </span>
      <div className="assistant-body">
        <AssistantActivity isPending={isPending} steps={message.activity} />
        {!isPending && message.content && (
          <div className="assistant-reply">
            <div className="assistant-content">
              <Markdown skipHtml>{message.content}</Markdown>
            </div>
          </div>
        )}
        {!isPending && message.cart && <BasketSummary cart={message.cart} />}
        {message.approval && (
          <ApprovalCard
            approval={message.approval}
            onDecision={onDecision}
            onRetryReply={onRetryReply}
          />
        )}
        {hasProducts && (
          <section className="catalog-matches" aria-label="Products">
            <h2>Products</h2>
            <div
              className="catalog-grid"
              role="region"
              aria-label="Product cards"
              tabIndex={0}
            >
              {products.map((product, index) => (
                <ProductCard
                  key={product.id}
                  product={product}
                  view={message.productView ?? "compact"}
                  index={index}
                  recommendedProductIds={recommendedProductIds}
                />
              ))}
            </div>
          </section>
        )}
      </div>
    </article>
  );
}
