import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import ollama from "ollama";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { z } from "zod";
import { ChatMessage } from "@/app/_components/ChatMessage";
import {
  beginChatTurn,
  beginDecision,
  beginReplyRetry,
  completeDecision,
  completeDecisionReply,
  failDecision,
  getChatPause,
  toChatHistory,
} from "@/app/_lib/chat-transcript";
import {
  requestApprovalDecision,
  requestApprovalReply,
  requestChat,
} from "@/app/_lib/request";
import { POST as postApproval } from "@/app/api/chat/approval/route";
import { POST as postChat } from "@/app/api/chat/route";
import { cartService } from "@/modules/cart/service";
import { getProductById } from "@/modules/catalog/service";
import { runChat } from "@/modules/chat/agent";
import { approvalService } from "@/modules/chat/approvals";
import { getToolRegistry } from "@/modules/chat/tools-dispatch";

const productId = "cedar-dusk";
const toolCall = (name, arguments_) => ({
  function: { name, arguments: arguments_ },
});
const calls = (...tool_calls) => ({
  message: { role: "assistant", content: "", tool_calls },
});
const reply = (content) => ({ message: { role: "assistant", content } });
const add = (quantity) => toolCall("add_to_cart", { productId, quantity });
const set = (quantity) =>
  toolCall("set_cart_quantity", { productId, quantity });
const shopper = (content) => ({ role: "user", content });
const command = (proposal, decision = "approve") => ({
  type: "decision",
  proposalId: proposal.id,
  decision,
});

function localRequest(path, body, sessionId, contentType = "application/json") {
  const headers = new Headers({ "Content-Type": contentType });
  if (sessionId) headers.set("Cookie", `guest_session=${sessionId}`);
  return new NextRequest(`https://shop.example${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

async function chat(sessionId, content) {
  const response = await postChat(
    localRequest("/api/chat", { messages: [shopper(content)] }, sessionId),
  );
  const event = (await response.text())
    .trim()
    .split("\n")
    .map(JSON.parse)
    .at(-1);
  assert.equal(event.type, "complete", event.error);
  return event.data;
}

async function decide(sessionId, proposal, decision) {
  const response = await postApproval(
    localRequest("/api/chat/approval", command(proposal, decision), sessionId),
  );
  return { status: response.status, outcome: await response.json() };
}

function detail(proposal, label) {
  return proposal.review.details.find((row) => row.label === label).value;
}

function cartQuantity(sessionId) {
  return (
    cartService
      .getCart(sessionId)
      .items.find((item) => item.productId === productId)?.quantity ?? 0
  );
}

test("a nonbasket tool owns its label and shares the same decision, cancellation and replay path", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const schema = z.strictObject({ colour: z.enum(["green", "blue"]) });
  const execute = t.mock.fn((colour) => ({
    summary: `Saved ${colour}.`,
    content: colour,
  }));
  const review = t.mock.fn((colour) => ({
    review: {
      title: `Save ${colour} preference`,
      approveLabel: "Save colour",
      details: [{ label: "Colour", value: colour }],
    },
    execute: () => execute(colour),
  }));
  const tool = {
    definition: { type: "function", function: { name: "save_colour" } },
    approval: "required",
    prepare(args) {
      const { colour } = schema.parse(args);
      return { describe: () => `Save ${colour}`, review: () => review(colour) };
    },
  };
  const registry = { ...getToolRegistry(session), save_colour: tool };
  const responses = [
    calls(
      toolCall("save_colour", { colour: "green" }),
      add(1),
      toolCall("get_product_by_id", { id: productId }),
    ),
    calls(toolCall("save_colour", { colour: "green" })),
    calls(toolCall("save_colour", { colour: "blue" })),
  ];
  t.mock.method(ollama, "chat", async () => responses.shift());

  const choice = await runChat([shopper("Save green and add Cedar Dusk.")], {
    guestSessionId: session,
    registry,
  });
  assert.match(choice.content, /Which action would you like to review first\?/);
  assert.match(choice.content, /Save green/);
  assert.match(choice.content, /Add 1 × Cedar Dusk/);
  assert.equal(choice.proposal, undefined);
  assert.equal(choice.products[0].id, productId);
  assert.deepEqual(choice.toolNames, ["get_product_by_id"]);
  assert.equal(review.mock.callCount(), 0);
  assert.equal(execute.mock.callCount(), 0);
  assert.equal(cartQuantity(session), 0);

  const { proposal } = await runChat(
    [
      shopper("Save green and add Cedar Dusk."),
      { role: "assistant", content: choice.content },
      shopper("The green preference first."),
    ],
    { guestSessionId: session, registry },
  );
  assert.equal(proposal.review.approveLabel, "Save colour");
  assert.equal(detail(proposal, "Colour"), "green");
  assert.equal(review.mock.callCount(), 1);
  assert.equal(execute.mock.callCount(), 0);

  const forged = await postApproval(
    localRequest(
      "/api/chat/approval",
      {
        ...command(proposal),
        arguments: { colour: "blue" },
      },
      session,
    ),
  );
  assert.equal(forged.status, 400);
  assert.equal(execute.mock.callCount(), 0);
  const submissions = await Promise.all([
    decide(session, proposal),
    decide(session, proposal),
  ]);
  assert.deepEqual(submissions[0], submissions[1]);
  assert.equal(submissions[0].outcome.summary, "Saved green.");
  assert.equal(execute.mock.callCount(), 1);
  assert.deepEqual(execute.mock.calls[0].arguments, ["green"]);
  assert.equal(cartQuantity(session), 0);
  assert.equal((await decide(session, proposal, "cancel")).status, 409);

  const fresh = await runChat([shopper("Save blue.")], {
    guestSessionId: session,
    registry,
  });
  const cancelled = await decide(session, fresh.proposal, "cancel");
  assert.equal(cancelled.outcome.status, "cancelled");
  assert.deepEqual(await decide(session, fresh.proposal, "cancel"), cancelled);
  assert.equal((await decide(session, fresh.proposal)).status, 409);
  assert.equal(execute.mock.callCount(), 1);
});

test("replaces an undecided add and reviews an exact change to the current basket quantity", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const responses = [
    calls(add(1)),
    calls(add(2)),
    calls(add(1)),
    calls(toolCall("get_cart", {})),
    calls(set(2)),
  ];
  const model = t.mock.method(ollama, "chat", async () => responses.shift());
  const first = (await chat(session, "Add Cedar Dusk.")).proposal;
  const revised = (await chat(session, "Make that two.")).proposal;
  assert.notEqual(revised.id, first.id);
  assert.equal(detail(first, "Quantity to add"), "1");
  assert.equal(detail(revised, "Quantity to add"), "2");
  assert.deepEqual(detail(revised, "Projected basket total"), { pence: 8000 });
  assert.match(
    model.mock.calls[1].arguments[0].messages[0].content,
    /closed this undecided review.*Add Cedar Dusk/,
  );
  assert.equal((await decide(session, first)).outcome.status, "closed");
  assert.equal(cartQuantity(session), 0);
  assert.equal(
    (await decide(session, revised, "cancel")).outcome.status,
    "cancelled",
  );
  assert.equal(cartQuantity(session), 0);

  const renewed = (await chat(session, "Add one Cedar Dusk.")).proposal;
  assert.equal((await decide(session, renewed)).outcome.cart.totalPence, 4000);
  const exact = (await chat(session, "Set the Cedar Dusk quantity to two."))
    .proposal;
  assert.equal(exact.review.approveLabel, "Update quantity");
  assert.equal(detail(exact, "Basket quantity"), "1 → 2");
  assert.deepEqual(detail(exact, "Unit price"), { pence: 4000 });
  assert.deepEqual(detail(exact, "Projected basket total"), { pence: 8000 });
  assert.equal(cartQuantity(session), 1);
  assert.equal((await decide(session, exact)).outcome.cart.totalPence, 8000);
  assert.equal(cartQuantity(session), 2);
});

test("rejects decisions from other guests and closes an undecided review before answering typed button text", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const otherGuest = cartService.resolveGuestSession(undefined);
  const responses = [calls(add(1)), reply("Please request a new review.")];
  const model = t.mock.method(ollama, "chat", async () => responses.shift());
  const { proposal } = await chat(session, "Add Cedar Dusk.");
  const foreign = await decide(otherGuest, proposal);
  assert.equal(foreign.status, 409);
  assert.equal(foreign.outcome.status, "closed");
  const plain = await postApproval(
    localRequest(
      "/api/chat/approval",
      command(proposal),
      session,
      "text/plain",
    ),
  );
  assert.equal(plain.status, 415);
  const prematureReply = await postApproval(
    localRequest(
      "/api/chat/approval",
      { type: "reply", proposalId: proposal.id },
      session,
    ),
  );
  assert.equal(prematureReply.status, 404);
  assert.equal(cartQuantity(session), 0);
  assert.equal(cartQuantity(otherGuest), 0);

  let transcript = [
    {
      id: 0,
      role: "assistant",
      content: "",
      approval: { proposal, status: "open" },
    },
  ];
  transcript = beginChatTurn(transcript, proposal.review.approveLabel, 1, 2);
  const html = renderToStaticMarkup(
    createElement(ChatMessage, { message: transcript[0] }),
  );
  assert.match(html, />Closed</);
  assert.match(html, /disabled="">Cancel/);
  assert.match(html, /disabled="">Add to basket/);
  const typed = await chat(session, toChatHistory(transcript).at(-1).content);
  assert.equal(typed.content, "Please request a new review.");
  assert.equal(
    model.mock.calls[1].arguments[0].messages.at(-1).content,
    proposal.review.approveLabel,
  );
  const closed = await decide(session, proposal);
  assert.equal(closed.status, 409);
  assert.equal(closed.outcome.status, "closed");
  assert.equal(cartQuantity(session), 0);
});

test("cross-origin browser requests cannot close or decide an open review", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const model = t.mock.method(ollama, "chat", async () => calls(add(1)));
  const { proposal } = await chat(session, "Add Cedar Dusk.");
  const chatRequest = localRequest(
    "/api/chat",
    { messages: [shopper("Hello")] },
    session,
  );
  chatRequest.headers.set("Origin", "https://other.shop.example");
  assert.equal((await postChat(chatRequest)).status, 403);
  const approvalRequest = localRequest(
    "/api/chat/approval",
    command(proposal),
    session,
  );
  approvalRequest.headers.set("Origin", "https://other.shop.example");
  assert.equal((await postApproval(approvalRequest)).status, 403);
  assert.equal(model.mock.callCount(), 1);
  assert.equal(cartQuantity(session), 0);
  assert.equal((await decide(session, proposal)).outcome.status, "approved");
  assert.equal(cartQuantity(session), 1);
});

test("same-origin loopback chat and decisions use the browser's host", async (t) => {
  t.mock.method(ollama, "chat", async () => calls(add(1)));
  const origin = "http://127.0.0.1:3210";
  const headers = {
    "Content-Type": "application/json",
    Origin: origin,
    Host: "127.0.0.1:3210",
  };
  const response = await postChat(
    new NextRequest(`${origin}/api/chat`, {
      method: "POST",
      headers,
      body: JSON.stringify({ messages: [shopper("Add Cedar Dusk.")] }),
    }),
  );
  assert.equal(response.status, 200);
  const session = response.cookies.get("guest_session").value;
  const { proposal } = JSON.parse(
    (await response.text()).trim().split("\n").at(-1),
  ).data;
  const approval = await postApproval(
    new NextRequest(`${origin}/api/chat/approval`, {
      method: "POST",
      headers: { ...headers, Cookie: `guest_session=${session}` },
      body: JSON.stringify(command(proposal)),
    }),
  );
  assert.equal(approval.status, 200);
  assert.equal((await approval.json()).status, "approved");
});

test("rechecks price and availability, replays the replacement and requires its own click", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const product = getProductById(productId);
  const { pricePence, availability } = product;
  t.after(() => Object.assign(product, { pricePence, availability }));
  t.mock.method(ollama, "chat", async () => calls(add(1)));
  const initial = cartService.addToCart(session, {
    productId,
    quantity: 1,
  }).cart;
  const { proposal } = await chat(session, "Add one more Cedar Dusk.");
  product.pricePence = 4500;
  const repriced = await decide(session, proposal);
  assert.equal(repriced.outcome.status, "replaced");
  assert.match(
    repriced.outcome.summary,
    /unit price and projected basket total/,
  );
  assert.deepEqual(cartService.getCart(session).items, initial.items);
  const { replacement } = repriced.outcome;
  assert.notEqual(replacement.id, proposal.id);
  assert.deepEqual(detail(replacement, "Unit price"), { pence: 4500 });
  assert.deepEqual(detail(replacement, "Projected basket total"), {
    pence: 9000,
  });
  assert.deepEqual(await decide(session, proposal), repriced);
  assert.equal(cartQuantity(session), 1);

  product.availability = "out_of_stock";
  const unavailable = await decide(session, replacement);
  assert.equal(unavailable.status, 200);
  assert.equal(unavailable.outcome.status, "unavailable");
  assert.equal(unavailable.outcome.summary, "Cedar Dusk is out of stock.");
  assert.deepEqual(await decide(session, replacement), unavailable);
  assert.deepEqual(cartService.getCart(session).items, initial.items);

  product.availability = availability;
  const renewed = (await chat(session, "Add another Cedar Dusk.")).proposal;
  const approved = await decide(session, renewed);
  assert.equal(approved.outcome.cart.totalPence, 9000);
  assert.equal(cartQuantity(session), 2);
});

test("recovers a lost decision response and failed acknowledgement independently", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const responses = [
    calls(add(1)),
    new Error("Synthetic Ollama failure"),
    reply("Yes, the add succeeded."),
    reply("I added one Cedar Dusk."),
  ];
  const model = t.mock.method(ollama, "chat", async () => {
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response;
  });
  const { proposal } = await chat(session, "Add one Cedar Dusk.");
  const wireCommands = [];
  t.mock.method(globalThis, "fetch", async (path, request) => {
    const payload = JSON.parse(request.body);
    if (path === "/api/chat") {
      return postChat(localRequest(path, payload, session));
    }
    wireCommands.push(payload);
    const response = await postApproval(localRequest(path, payload, session));
    if (wireCommands.length === 1) {
      throw new DOMException(
        "Synthetic timeout after the write",
        "TimeoutError",
      );
    }
    return response;
  });

  let messages = [
    {
      id: 0,
      role: "assistant",
      content: "",
      approval: { proposal, status: "open" },
    },
  ];
  messages = beginDecision(messages, proposal.id, "approve", 1);
  const decision = command(proposal);
  assert.equal(messages[1].content, proposal.review.approveLabel);
  assert.equal(getChatPause(messages), "decision");
  await assert.rejects(requestApprovalDecision(decision), {
    name: "TimeoutError",
  });
  messages = failDecision(messages, proposal.id);
  assert.equal(cartQuantity(session), 1);
  assert.equal(getChatPause(messages), "decision");
  assert.strictEqual(
    beginChatTurn(messages, "Another question", 2, 3),
    messages,
  );
  assert.strictEqual(
    beginDecision(messages, proposal.id, "cancel", 4),
    messages,
  );
  const awaiting = renderToStaticMarkup(
    createElement(ChatMessage, { message: messages[0] }),
  );
  assert.match(awaiting, /Awaiting result/);
  assert.match(awaiting, />Retry</);

  messages = beginDecision(messages, proposal.id, "approve", 5);
  const outcome = await requestApprovalDecision(decision);
  assert.deepEqual(wireCommands, [decision, decision]);
  assert.equal(outcome.status, "approved");
  messages = completeDecision(messages, outcome, 6);
  assert.equal(getChatPause(messages), undefined);
  assert.equal(messages.filter(({ role }) => role === "user").length, 1);
  assert.equal(cartQuantity(session), 1);
  const replyCommand = { type: "reply", proposalId: proposal.id };
  await assert.rejects(requestApprovalReply(proposal.id));
  assert.deepEqual(wireCommands.at(-1), replyCommand);
  messages = completeDecisionReply(messages, proposal.id);
  const confirmed = renderToStaticMarkup(
    createElement(ChatMessage, { message: messages[0] }),
  );
  assert.match(confirmed, />Approved</);
  assert.match(confirmed, />Retry reply</);
  messages = beginChatTurn(messages, "Did the add succeed?", 7, 8);
  assert.equal(getChatPause(messages), "reply");
  assert.equal(
    (await requestChat(toChatHistory(messages))).content,
    "Yes, the add succeeded.",
  );
  const continuation = model.mock.calls[2].arguments[0].messages;
  assert.match(continuation[0].content, /Added 1 × Cedar Dusk to your basket/);
  assert.deepEqual(continuation[1], shopper("Add to basket"));

  messages = beginReplyRetry(messages, proposal.id);
  const recovered = await requestApprovalReply(proposal.id);
  messages = completeDecisionReply(messages, proposal.id, recovered);
  assert.deepEqual(wireCommands.slice(-2), [replyCommand, replyCommand]);
  assert.deepEqual(await requestApprovalReply(proposal.id), recovered);
  assert.equal(model.mock.callCount(), 4);
  const modelRequest = model.mock.calls.at(-1).arguments[0];
  assert.equal("tools" in modelRequest, false);
  assert.deepEqual(
    JSON.parse(modelRequest.messages.at(-1).content).outcome,
    outcome,
  );
  assert.equal(
    messages.filter(({ content }) => content === recovered.content).length,
    1,
  );
  assert.equal(
    messages.filter(({ content }) => content === proposal.review.approveLabel)
      .length,
    1,
  );
  assert.equal(cartQuantity(session), 1);
});

test("ordinary chat receives an unavailable outcome only for the guest who decided it", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  const otherGuest = cartService.resolveGuestSession(undefined);
  const product = getProductById(productId);
  const { availability } = product;
  t.after(() => {
    product.availability = availability;
  });
  const responses = [
    calls(add(1)),
    reply("Cedar Dusk is out of stock."),
    reply("Which action are you asking about?"),
  ];
  const model = t.mock.method(ollama, "chat", async () => responses.shift());
  const { proposal } = await chat(session, "Add Cedar Dusk.");
  product.availability = "out_of_stock";
  const { outcome } = await decide(session, proposal);
  assert.equal(outcome.status, "unavailable");

  let activeSession = session;
  t.mock.method(globalThis, "fetch", async (path, request) =>
    postChat(localRequest(path, JSON.parse(request.body), activeSession)),
  );
  let messages = [
    {
      id: 0,
      role: "assistant",
      content: "",
      approval: { proposal, status: "open" },
    },
  ];
  messages = beginDecision(messages, proposal.id, "approve", 1);
  messages = completeDecision(messages, outcome, 2);
  assert.equal(getChatPause(messages), undefined);
  messages = beginChatTurn(messages, "Why did that not work?", 3, 4);
  const history = toChatHistory(messages);

  assert.equal(
    (await requestChat(history)).content,
    "Cedar Dusk is out of stock.",
  );
  const ownContext = model.mock.calls[1].arguments[0].messages;
  assert.match(
    ownContext[0].content,
    /"status":"unavailable","summary":"Cedar Dusk is out of stock\."/,
  );
  assert.deepEqual(ownContext[1], shopper("Add to basket"));
  activeSession = otherGuest;
  assert.equal(
    (await requestChat(history)).content,
    "Which action are you asking about?",
  );
  const foreignContext = model.mock.calls[2].arguments[0].messages;
  assert.doesNotMatch(foreignContext[0].content, /Cedar Dusk is out of stock/);
  assert.equal(cartQuantity(session), 0);
  assert.equal(cartQuantity(otherGuest), 0);
});

test("a stalled acknowledgement expires and a reply retry keeps the same receipt", async (t) => {
  const session = cartService.resolveGuestSession(undefined);
  t.mock.method(ollama, "chat", async () => calls(add(1)));
  const { proposal } = await chat(session, "Add one Cedar Dusk.");
  const { outcome } = await decide(session, proposal);
  t.mock.timers.enable({ apis: ["setTimeout"] });

  let finishStalled;
  const stalled = new Promise((resolve) => {
    finishStalled = resolve;
  });
  const generate = t.mock.fn(async () => stalled);
  const attempt = approvalService.reply(session, proposal.id, generate);
  assert.strictEqual(
    approvalService.reply(session, proposal.id, generate),
    attempt,
  );
  const failure = assert.rejects(attempt, { status: 504 });
  t.mock.timers.tick(75_000);
  await failure;
  assert.equal(generate.mock.callCount(), 1);

  const retry = t.mock.fn(async () => ({
    content: "One Cedar Dusk was added.",
  }));
  const recovered = await approvalService.reply(session, proposal.id, retry);
  finishStalled({ content: "Late reply." });
  assert.deepEqual(retry.mock.calls[0].arguments[0].outcome, outcome);
  assert.deepEqual(
    await approvalService.reply(session, proposal.id, retry),
    recovered,
  );
  assert.equal(retry.mock.callCount(), 1);
  assert.equal(cartQuantity(session), 1);
});
