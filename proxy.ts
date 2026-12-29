import { NextResponse, type NextRequest } from "next/server";
import { gate } from "./src/server/login/gate.ts";

/** The login in front of every page, file and API route (server fork), and the
 * host and origin checks. Protects API methods, including SSE and spending/settings routes. The one
 * streamed document route enforces the identical all-method request policy
 * inside its handler, avoiding Next's silently truncated Proxy body clone.
 * No public callback or worker bypass: legitimate self-HTTP still needs the capability. */
export function proxy(request: NextRequest) {
	return gate(request) ?? NextResponse.next();
}

export const config = {
	// Everything, so that nothing new is open by accident; exempt only the exact streamed endpoint, not
	// the documents subtree or other plugin routes. Must remain static literals.
	matcher: ["/((?!api/plugins/[^/]+/documents/markdown/?$).*)"],
};
