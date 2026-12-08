import type { Tool } from "ollama";
import { z } from "zod";
import { PositiveCartQuantitySchema } from "@/modules/cart/types";
import { ToolDispatchError } from "@/modules/chat/errors";
import type { ToolRegistration } from "@/modules/chat/types";
import { reviewCartChange } from "./review-change";

export const name = "add_to_cart";
const schema = z.strictObject({
  productId: z.string().trim().min(1).describe("Exact catalog product ID."),
  quantity: PositiveCartQuantitySchema.describe("Number of units to add."),
});

const definition: Tool = {
  type: "function",
  function: {
    name,
    description:
      "Propose adding units of an in-stock product to the current shopper's basket. The shopper must approve the review before the add runs.",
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
          "Provide a product ID and a positive whole-number quantity.",
          400,
        );
      }

      return reviewCartChange(
        guestSessionId,
        parsed.data,
        "add",
        "Add to basket",
      );
    },
  } satisfies ToolRegistration;
}
