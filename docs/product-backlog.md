# Product backlog

## Approval and checkout reference

The first implementation ran from [basket approvals (`a907737`)](https://github.com/Freeman-md/ollama-tool-calling-chat/commit/a907737) through [checkout (`f080661`)](https://github.com/Freeman-md/ollama-tool-calling-chat/commit/f080661). It showed an in-chat review, an explicit shopper decision, a server-issued receipt, and a receipt-backed assistant reply. Basket and checkout were the concrete use cases. Orders and proposals lived in memory.

When designing the replacement, revisit these behaviours with the owner:

- Bind a decision to the proposed action and the right shopper session. Decide when a pending proposal expires or closes.
- Keep retries from repeating an action. Decide what the user sees when an action succeeds but the assistant reply fails.
- For later checkout work, recheck the basket, prices, and availability before placing the order. Decide basket ownership and reset behaviour before connecting persistence or payments.

The old implementation is reference material for the [tool approval design](designs/tool-approvals.md). Its interaction details are open for review.
