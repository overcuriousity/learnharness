"use client";

import { CircleUserRoundIcon } from "lucide-react";
import { createContext, useContext, useLayoutEffect, type ReactNode } from "react";

const LoginOn = createContext(false);

/** With a login: once the session has ended, the next request leads to the sign-in page and back here. */
export function LoginProvider({ on, children }: { on: boolean; children: ReactNode }) {
	useLayoutEffect(() => {
		if (!on) return;
		const { fetch } = window;
		const watching: typeof fetch = async (...request) => {
			const answer = await fetch(...request);
			if (answer.status === 401 && answer.headers.get("x-learnharness-login") === "required") {
				location.assign(`/auth/sign-in?next=${encodeURIComponent(location.pathname + location.search)}`);
			}
			return answer;
		};
		window.fetch = watching;
		return () => { if (window.fetch === watching) window.fetch = fetch; };
	}, [on]);
	return <LoginOn value={on}>{children}</LoginOn>;
}

/** The sidebar's way to the account page. A plain link: that page is not part of the app. */
export function AccountEntry() {
	if (!useContext(LoginOn)) return null;
	return (
		// eslint-disable-next-line @next/next/no-html-link-for-pages
		<a
			href="/auth/account"
			data-testid="account-entry"
			className="flex w-fit items-center gap-1.5 rounded-md px-2 py-1.5 text-xs uppercase tracking-wider text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
		>
			<CircleUserRoundIcon className="size-3" />
			Account
		</a>
	);
}
