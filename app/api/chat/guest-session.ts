import type { NextRequest } from "next/server";

export const guestSessionCookie = "guest_session";

export function isSameOrigin(request: NextRequest) {
  const origin = request.headers.get("Origin");
  if (origin === null) {
    return true;
  }
  // NextURL normalizes loopback addresses to localhost, unlike the browser.
  const host = request.headers.get("Host") ?? request.nextUrl.host;
  return origin === `${request.nextUrl.protocol}//${host}`;
}
