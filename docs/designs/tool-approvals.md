# Tool approvals

**Revision 1 · Proposed**

## Problem and outcome

The first implementation grew out of basket and checkout. The replacement should let the assistant request human approval for any tool invocation without depending on basket, order, or payment logic. A person can review the proposed call and decide whether it should run. The server enforces that decision.

The [product backlog](../product-backlog.md#approval-and-checkout-reference) records the previous implementation and decisions worth revisiting. This brief covers the approval design first. The first tool or journey used to prove it is still open.

## First design decision

Decide who can require approval. Proposed starting point: server policy can require approval for a tool, and the assistant can ask for extra approval on a specific call. An assistant request cannot waive a server requirement. The owner still needs to confirm this policy.

## Decisions to work through

- What the person sees before deciding, what a decision authorizes, and how the conversation continues afterward.
- What happens on cancellation, an expired proposal, a newer turn, or a failed retry.
- Which real tool proves the first release and what evidence is sufficient.

## Approval

Owner decisions, scenario acceptance checks, and independent review are pending. Write the milestone contract after the owner approves the exact brief.
