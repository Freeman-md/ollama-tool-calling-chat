import { cartService } from "@/modules/cart/service";
import { getProductById } from "@/modules/catalog/service";
import type { ApprovalCandidate } from "@/modules/chat/types";

export function reviewCartChange(
  sessionId: string,
  item: { productId: string; quantity: number },
  operation: "add" | "set",
  approveLabel: string,
): ApprovalCandidate {
  const isAdd = operation === "add";
  const { productId, quantity } = item;

  return {
    describe() {
      const name = getProductById(productId)?.name ?? productId;
      return isAdd
        ? `Add ${quantity} × ${name}`
        : `Set ${name} quantity to ${quantity}`;
    },
    review() {
      const plan = cartService.planQuantityChange(sessionId, item, operation);
      if ("error" in plan) {
        return { reason: plan.error };
      }

      const { cart, currentQuantity, nextQuantity, product } = plan;
      const { name, pricePence } = product;
      if (!isAdd && currentQuantity === 0) {
        return { reason: `${name} is no longer in your basket.` };
      }

      const title = isAdd ? `Add ${name}` : `Change ${name} quantity`;
      const quantityChange = `${currentQuantity} → ${nextQuantity}`;
      const details = [
        { label: "Basket quantity", value: quantityChange },
        { label: "Unit price", value: { pence: pricePence } },
        { label: "Projected basket total", value: { pence: cart.totalPence } },
      ];
      if (isAdd) {
        details.unshift({ label: "Quantity to add", value: String(quantity) });
      }

      return {
        review: { title, approveLabel, details },
        execute() {
          const content = JSON.stringify(cart);
          const summary = isAdd
            ? `Added ${quantity} × ${name} to your basket.`
            : `Set ${name} quantity to ${quantity}.`;
          return { content, summary, cart: plan.apply() };
        },
      };
    },
  };
}
