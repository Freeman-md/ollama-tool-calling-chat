import type { Tool } from "ollama";
import { z } from "zod";
import { CartQuantitySchema } from "@/modules/cart/types";
import { ToolDispatchError } from "@/modules/chat/errors";
import type { ToolRegistration } from "@/modules/chat/types";
import { reviewCartChange } from "./review-change";

export const name = "set_cart_quantity";
const schema = z.strictObject({
  productId: z.string().trim().min(1).describe("Exact catalog product ID."),
  quantity: CartQuantitySchema.describe(
    "New quantity. Use zero to remove the product.",
  ),
});

const definition: Tool = {
  type: "function",
  function: {
    name,
    description:
      "Propose setting the exact quantity of an existing basket item. Read get_cart to confirm the item and current quantity first. The shopper must approve the review before it runs.",
    parameters: z.toJSONSchema(schema, {
      io: "input",
    }) as Tool["function"]["parameters"],
  },
};

export function forGuestSession(guestSessionId: string) {
  return {
    definition,
    approval: "required",
    prepare(arguments_) {
      const parsed = schema.safeParse(arguments_);
      if (!parsed.success) {
        throw new ToolDispatchError(
          "Provide a product ID and a whole-number quantity of zero or more.",
          400,
        );
      }

      const label =
        parsed.data.quantity === 0 ? "Remove from basket" : "Update quantity";
      return reviewCartChange(guestSessionId, parsed.data, "set", label);
    },
  } satisfies ToolRegistration;
}
