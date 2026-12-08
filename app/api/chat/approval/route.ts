import type { NextRequest } from "next/server";
import { runApprovalReply } from "@/modules/chat/agent";
import { approvalService } from "@/modules/chat/approvals";
import { ApprovalRequestSchema } from "@/modules/chat/contract";
import { ToolDispatchError } from "@/modules/chat/errors";
import { guestSessionCookie, isSameOrigin } from "@/app/api/chat/guest-session";

function approvalResponse(data: unknown, status = 200) {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function POST(request: NextRequest) {
  if (!isSameOrigin(request)) {
    return approvalResponse(
      { error: "Send approval requests from the shop." },
      403,
    );
  }
  const contentType = request.headers
    .get("Content-Type")
    ?.split(";")[0]
    .trim()
    .toLowerCase();
  if (contentType !== "application/json") {
    return approvalResponse(
      { error: "Send the approval request as JSON." },
      415,
    );
  }
  const parsed = ApprovalRequestSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return approvalResponse({ error: "Send a valid approval request." }, 400);
  }

  const sessionId = request.cookies.get(guestSessionCookie)?.value;
  const command = parsed.data;
  try {
    if (command.type === "decision") {
      const outcome = approvalService.decide(sessionId, command);
      return approvalResponse(outcome, outcome.status === "closed" ? 409 : 200);
    }
    const reply = await approvalService.reply(
      sessionId,
      command.proposalId,
      runApprovalReply,
    );
    return approvalResponse(reply);
  } catch (error) {
    if (error instanceof ToolDispatchError) {
      return approvalResponse({ error: error.message }, error.status);
    }
    return command.type === "decision"
      ? approvalResponse(
          {
            error:
              "Unable to confirm your decision. Try again to check its result.",
          },
          500,
        )
      : approvalResponse(
          { error: "Couldn’t get a reply from local Ollama. Try again." },
          502,
        );
  }
}
