/** Attempts per client address, as a bucket that refills. */
import { isIPv4, isIPv6 } from "node:net";

const MAX_ADDRESSES = 10_000;

/** nginx sets X-Real-IP. Without it all clients share one bucket. One IPv6 client usually has a whole /64. */
export function clientKey(headers: Headers): string {
	const address = headers.get("x-real-ip")?.trim() ?? "";
	if (isIPv4(address)) return address;
	if (!isIPv6(address)) return "unknown";
	const bare = address.split("%")[0]!;
	const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(bare);
	if (mapped) return mapped[1]!;
	const [before = "", after] = bare.replace(/\d+\.\d+\.\d+\.\d+$/, "0:0").split("::");
	const head = before ? before.split(":") : [];
	const tail = after ? after.split(":") : [];
	const groups = after === undefined ? head : [...head, ...Array<string>(8 - head.length - tail.length).fill("0"), ...tail];
	return groups.slice(0, 4).map((group) => parseInt(group, 16).toString(16)).join(":");
}

export class Limit {
	private readonly buckets = new Map<string, { left: number; at: number }>();

	constructor(private readonly perMinute: number, private readonly burst: number) {}

	/** False when this client has to wait. */
	take(key: string, now = Date.now()): boolean {
		const old = this.buckets.get(key);
		const left = old ? Math.min(this.burst, old.left + ((now - old.at) / 60_000) * this.perMinute) : this.burst;
		this.buckets.delete(key);
		// The one unseen for longest goes first.
		if (this.buckets.size >= MAX_ADDRESSES) this.buckets.delete(this.buckets.keys().next().value!);
		this.buckets.set(key, { left: left >= 1 ? left - 1 : left, at: now });
		return left >= 1;
	}
}
