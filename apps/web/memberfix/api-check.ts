// Calls the running server with real keys: what a super admin's agents may read,
// and every way to write that must stay closed to them.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { hashPassword } from "@cap/database/crypto";
import * as Db from "@cap/database/schema";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql2";
import { createPool } from "mysql2/promise";
import { people } from "./fixture";

const uri = process.env.DATABASE_URL;
if (!uri || !/@(127\.0\.0\.1|localhost)[:/]/.test(uri))
	throw new Error("This script only runs on a local test database");
const base = process.env.WEB_URL ?? "http://localhost:3000";
const pool = createPool({ uri, timezone: "Z" });
const db = drizzle(pool);
const orgId = "org000000000001";
const { owner, admin } = people;
const member = { id: "member000000001", email: "member@cap.test" };
const hash = (value: string) =>
	createHash("sha256").update(value).digest("hex");
const tomorrow = new Date(Date.now() + 86_400_000);

const ids = {
	open: "apiopen00000001",
	closed: "apiclosed000001",
	locked: "apilocked000001",
	personal: "apipersonal0001",
	invited: "apiinvited00001",
	publicSpace: "apipubspace0001",
};
const video = (id: string, name: string, values: Record<string, unknown>) =>
	db
		.insert(Db.videos)
		.values({ id, ownerId: owner.id, orgId, name, ...values } as never);

await db
	.insert(Db.users)
	.values({ ...member, name: "Member", activeOrganizationId: orgId } as never);
await db.insert(Db.organizationMembers).values({
	id: "mem000000000003",
	userId: member.id,
	organizationId: orgId,
	role: "member",
} as never);
await video(ids.open, "Api open", {});
await video(ids.closed, "Api closed", { public: false });
await video(ids.locked, "Api locked", {
	password: await hashPassword("open sesame"),
	metadata: { summary: "Zebra crossing" },
});
await video(ids.personal, "Api personal", { settings: { personal: true } });
await video(ids.invited, "Api invited", {
	public: false,
	settings: { personal: true },
});
await db.insert(Db.sharedVideos).values({
	id: "shared000000001",
	videoId: ids.locked,
	organizationId: orgId,
	sharedByUserId: owner.id,
} as never);
await video(ids.publicSpace, "Api public space", { public: false });
await db.insert(Db.spaces).values({
	id: "pubspace0000001",
	name: "Public space",
	organizationId: orgId,
	createdById: owner.id,
	privacy: "Public",
} as never);
await db.insert(Db.spaceVideos).values({
	id: "pubspacevid0001",
	spaceId: "pubspace0000001",
	videoId: ids.publicSpace,
	addedById: owner.id,
} as never);
await db.insert(Db.videoViewerGrants).values({
	id: "grant0000000001",
	videoId: ids.invited,
	email: admin.email,
	invitedByUserId: owner.id,
} as never);

const key = (letter: string) => letter.repeat(43);
const cli = { admin: `cap_cli_${key("a")}`, member: `cap_cli_${key("m")}` };
for (const [userId, token, id] of [
	[admin.id, cli.admin, "key000000000001"],
	[member.id, cli.member, "key000000000002"],
] as const)
	await db.insert(Db.agentApiKeys).values({
		id,
		userId,
		tokenHash: hash(token),
		scopes: ["caps:read", "caps:comment"],
		expiresAt: tomorrow,
	} as never);
const mcp = { admin: `cap_mcp_${key("a")}`, member: `cap_mcp_${key("m")}` };
for (const [userId, token, id] of [
	[admin.id, mcp.admin, "oau000000000001"],
	[member.id, mcp.member, "oau000000000002"],
] as const)
	await db.insert(Db.mcpOAuthTokens).values({
		id,
		userId,
		clientId: "check",
		familyId: id,
		resource: `${base}/api/mcp`,
		accessHash: hash(token),
		refreshHash: hash(`${token}-refresh`),
		accessExpiresAt: tomorrow,
		refreshExpiresAt: tomorrow,
	} as never);
const mobileKey = randomUUID();
await db
	.insert(Db.authApiKeys)
	.values({ id: mobileKey, userId: admin.id } as never);

// biome-ignore lint/suspicious/noExplicitAny: answers of several APIs, checked below
type Json = any;
const call = async (
	path: string,
	token: string,
	init: { method?: string; body?: string; headers?: object } = {},
): Promise<{ status: number; json: Json }> => {
	const response = await fetch(`${base}${path}`, {
		method: init.method ?? "GET",
		body: init.body,
		headers: {
			Authorization: `Bearer ${token}`,
			"Content-Type": "application/json",
			...init.headers,
		},
	});
	const text = await response.text();
	const parse = () => {
		try {
			return JSON.parse(text);
		} catch {
			return text;
		}
	};
	return { status: response.status, json: parse() };
};
const write = (
	path: string,
	token: string,
	content: string,
	headers: object = {},
) =>
	call(path, token, {
		method: "POST",
		body: JSON.stringify({ content }),
		headers: {
			"Idempotency-Key": randomUUID(),
			"X-Cap-Confirmation": "user",
			...headers,
		},
	});
const list = async (token: string, query = "") => {
	const answer = await call(`/api/v1/caps?limit=100${query}`, token);
	assert.equal(answer.status, 200, JSON.stringify(answer.json));
	return new Map<string, Json>(
		answer.json.caps.map((cap: { id: string }) => [cap.id, cap]),
	);
};
const commentCount = async () =>
	(
		await db
			.select({ id: Db.comments.id })
			.from(Db.comments)
			.where(inArray(Db.comments.videoId, Object.values(ids) as never))
	).length;

// REST lists and search
const all = await list(cli.admin);
for (const id of [ids.open, ids.closed, ids.locked, ids.invited])
	assert(all.has(id), `${id} is listed for the super admin`);
assert(!all.has(ids.personal), "a Personal Cap is not listed");
assert.equal(all.get(ids.open).capabilities.comment.allowed, true);
assert.equal(all.get(ids.closed).capabilities.comment.reason, "OWNER_ONLY");
assert.equal(
	all.get(ids.locked).capabilities.comment.reason,
	"PASSWORD_REQUIRED",
);
for (const [id, cap] of all) {
	const detail = await call(`/api/v1/caps/${id}`, cli.admin);
	assert.deepEqual(
		[cap.capabilities.comment, cap.capabilities.react],
		[detail.json.capabilities.comment, detail.json.capabilities.react],
		`list and detail agree on ${id}`,
	);
}
assert((await list(cli.admin, "&search=zebra")).has(ids.locked));
assert.equal((await list(cli.admin, "&search=Api%20personal")).size, 0);
const forMember = await list(cli.member);
assert.deepEqual([...forMember.keys()], [ids.locked], "a member sees shares");
assert.equal((await list(cli.member, "&search=zebra")).size, 0);

// REST reads by id
for (const part of ["", "/context", "/status", "/transcript", "/download"])
	assert.equal(
		(await call(`/api/v1/caps/${ids.personal}${part}`, cli.admin)).status,
		404,
		`Personal${part} is not found`,
	);
assert.equal(
	(await call(`/api/v1/caps/${ids.invited}`, cli.admin)).status,
	200,
);
assert.equal(
	(await call(`/api/v1/caps/${ids.closed}`, cli.member)).status,
	403,
);
const closed = await call(`/api/v1/caps/${ids.closed}`, cli.admin);
assert.equal(closed.status, 200);
assert.equal(closed.json.capabilities.comment.allowed, false);
assert.equal(closed.json.capabilities.react.allowed, false);

// REST writes
for (const id of [ids.closed, ids.locked, ids.personal, ids.publicSpace])
	for (const kind of ["comments", "reactions"]) {
		const answer = await write(`/api/v1/caps/${id}/${kind}`, cli.admin, "👍");
		assert(answer.status >= 400, `${kind} on ${id} is refused`);
	}
assert.equal(await commentCount(), 0, "nothing was written");
const unlocked = await call(`/api/v1/caps/${ids.locked}/unlock`, cli.admin, {
	method: "POST",
	body: "open sesame",
	headers: { "Content-Type": "text/plain" },
});
assert.equal(unlocked.status, 200, JSON.stringify(unlocked.json));
const commented = await write(
	`/api/v1/caps/${ids.locked}/comments`,
	cli.admin,
	"With the password",
	{ "X-Cap-Access-Grant": unlocked.json.accessGrant },
);
assert(commented.status < 300, JSON.stringify(commented.json));
assert.equal(await commentCount(), 1);

// Mobile app API: no super admin right at all
const mobile = await call(
	`/api/mobile/caps/${ids.closed}/comments`,
	mobileKey,
	{
		method: "POST",
		body: JSON.stringify({ content: "Hello", timestamp: null }),
	},
);
assert(mobile.status >= 400, "a mobile comment is refused");
assert.equal(await commentCount(), 1);

// Hosted MCP
const tool = async (token: string, name: string, args: object) => {
	const answer = await call("/api/mcp", token, {
		method: "POST",
		headers: { Accept: "application/json, text/event-stream" },
		body: JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "tools/call",
			params: { name, arguments: args },
		}),
	});
	assert.equal(answer.status, 200, JSON.stringify(answer.json));
	return JSON.stringify(answer.json);
};
const everyones = await tool(mcp.admin, "caps_list", { search: "Api" });
for (const id of [ids.open, ids.closed, ids.locked])
	assert(everyones.includes(id), `${id} is in the MCP list`);
for (const id of [ids.personal, ids.invited]) assert(!everyones.includes(id));
assert(
	!(await tool(mcp.admin, "caps_get", { id: ids.personal })).includes(
		"Api personal",
	),
);
assert(
	!(await tool(mcp.admin, "caps_context", { id: ids.personal })).includes(
		"Api personal",
	),
);
assert(
	(await tool(mcp.admin, "caps_get", { id: ids.closed })).includes(
		"Api closed",
	),
);
for (const id of Object.values(ids))
	assert(!(await tool(mcp.member, "caps_get", { id })).includes("Api "));

await pool.end();
console.log("The API, MCP and mobile rules hold");
