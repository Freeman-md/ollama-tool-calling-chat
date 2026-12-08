# Product backlog

## Previous approval and checkout implementation

The first implementation ran from [basket approvals (`a907737`)](https://github.com/Freeman-md/ollama-tool-calling-chat/commit/a907737) through [checkout (`f080661`)](https://github.com/Freeman-md/ollama-tool-calling-chat/commit/f080661). It showed an in-chat review, an explicit shopper decision, a server-issued receipt, and a receipt-backed assistant reply. It kept orders and proposals in memory. Rollback `6bd6c69` removed that implementation from the app.

The replacement is defined in the approved [tool approval design, revision 16](designs/tool-approvals.md).

## Future checkout

When checkout is designed, agree on basket ownership and reset behaviour before adding persistence or payments. Recheck the basket, prices, and availability before placing an order.
