import { randomUUID } from "node:crypto";
import * as Db from "@cap/database/schema";
import { Organisation, Space, User, Video } from "@cap/web-domain";
import { and, eq } from "drizzle-orm";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { createPool, type Pool } from "mysql2/promise";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";

const fixture = vi.hoisted(() => ({
	database: undefined as MySql2Database | undefined,
}));
vi.mock("@cap/database", () => ({
	db: () => {
		if (!fixture.database) throw new Error("Test database is not connected.");
		return fixture.database;
	},
}));

const {
	capIsInSuperAdminView,
	capMatchesSearch,
	getSuperAdminOrganization,
	isHiddenFromSuperAdmin,
	isInSuperAdminView,
} = await import("@cap/database/super-admin");

const databaseUrl = process.env.CAP_PERSONAL_TEST_DATABASE_URL;
const id = () => randomUUID().replaceAll("-", "").slice(0, 15);

describe.runIf(databaseUrl)("Super admin on MySQL", () => {
	let pool: Pool;
	const orgId = Organisation.OrganisationId.make(id());
	const otherOrgId = Organisation.OrganisationId.make(id());
	const owner = User.UserId.make(id());
	const boss = User.UserId.make(id());
	const orgAdmin = User.UserId.make(id());
	const outsider = User.UserId.make(id());
	const people = { owner, boss, orgAdmin, outsider };
	const open = Video.VideoId.make(id());
	const closed = Video.VideoId.make(id());
	const locked = Video.VideoId.make(id());
	const personal = Video.VideoId.make(id());
	const elsewhere = Video.VideoId.make(id());
	const spaceId = Space.SpaceId.make(id());

	const database = () => {
		if (!fixture.database) throw new Error("Test database is not connected.");
		return fixture.database;
	};

	beforeAll(async () => {
		pool = createPool({ uri: databaseUrl, timezone: "Z" });
		fixture.database = drizzle(pool) as never;
		for (const userId of Object.values(people))
			await database()
				.insert(Db.users)
				.values({ id: userId, email: `${userId}@cap.test` } as never);
		for (const organization of [orgId, otherOrgId])
			await database()
				.insert(Db.organizations)
				.values({ id: organization, name: "Org", ownerId: orgAdmin } as never);
		for (const userId of [owner, boss, orgAdmin])
			await database()
				.insert(Db.organizationMembers)
				.values({
					id: id(),
					userId,
					organizationId: orgId,
					role: userId === owner ? "member" : "admin",
				} as never);
		await database()
			.insert(Db.spaces)
			.values({
				id: spaceId,
				name: "Private",
				organizationId: orgId,
				createdById: owner,
				privacy: "Private",
			} as never);
		for (const [videoId, values] of [
			[open, { metadata: { summary: "We talk about Elementor" } }],
			[closed, { public: false }],
			[locked, { password: "secret" }],
			[personal, { settings: { personal: true } }],
			[elsewhere, { orgId: otherOrgId, public: false }],
		] as const)
			await database()
				.insert(Db.videos)
				.values({
					id: videoId,
					ownerId: owner,
					orgId,
					name: "Weekly call",
					...values,
				} as never);
	});

	beforeEach(() => {
		vi.stubEnv(
			"CAP_SUPER_ADMIN_EMAILS",
			` ${boss.toUpperCase()}@CAP.TEST , ${outsider}@cap.test`,
		);
		vi.stubEnv("CAP_SUPER_ADMIN_ORG_ID", orgId);
	});
	afterAll(async () => {
		vi.unstubAllEnvs();
		await pool?.end();
	});

	it("needs the email in the settings and membership of the organization", async () => {
		await expect(getSuperAdminOrganization(boss)).resolves.toBe(orgId);
		for (const userId of [owner, orgAdmin, outsider])
			await expect(getSuperAdminOrganization(userId)).resolves.toBeNull();
	});

	it.each(["CAP_SUPER_ADMIN_EMAILS", "CAP_SUPER_ADMIN_ORG_ID"])(
		"is off without %s",
		async (name) => {
			vi.stubEnv(name, "");
			await expect(getSuperAdminOrganization(boss)).resolves.toBeNull();
			await expect(isInSuperAdminView(boss, open)).resolves.toBe(false);
			await expect(isHiddenFromSuperAdmin(boss, personal)).resolves.toBe(false);
		},
	);

	it("opens every Cap of the organization except Personal ones", async () => {
		for (const videoId of [open, closed, locked])
			await expect(isInSuperAdminView(boss, videoId)).resolves.toBe(true);
		for (const videoId of [personal, elsewhere])
			await expect(isInSuperAdminView(boss, videoId)).resolves.toBe(false);
		await expect(isInSuperAdminView(orgAdmin, closed)).resolves.toBe(false);
	});

	it("searches titles and summaries in any case", async () => {
		const find = async (pattern: string) =>
			(
				await database()
					.select({ id: Db.videos.id })
					.from(Db.videos)
					.where(
						and(capIsInSuperAdminView(orgId), capMatchesSearch(pattern, orgId)),
					)
			).map((row) => row.id);
		await expect(find("%ELEMENTOR%")).resolves.toEqual([open]);
		expect((await find("%weekly%")).sort()).toEqual(
			[open, closed, locked].sort(),
		);
	});

	it("hides a Personal Cap from the super admin's agents only", async () => {
		await expect(isHiddenFromSuperAdmin(boss, personal)).resolves.toBe(true);
		for (const videoId of [open, closed, locked])
			await expect(isHiddenFromSuperAdmin(boss, videoId)).resolves.toBe(false);
		for (const userId of [owner, orgAdmin])
			await expect(isHiddenFromSuperAdmin(userId, personal)).resolves.toBe(
				false,
			);
	});

	it("does not search summaries that are turned off or outside the view", async () => {
		const find = async (organization: typeof orgId | null) =>
			(
				await database()
					.select({ id: Db.videos.id })
					.from(Db.videos)
					.where(
						and(
							eq(Db.videos.ownerId, owner),
							capMatchesSearch("%elementor%", organization),
						),
					)
			).length;
		const setOrganization = (settings: { disableSummary: boolean } | null) =>
			database()
				.update(Db.organizations)
				.set({ settings })
				.where(eq(Db.organizations.id, orgId));
		const setCap = (settings: { disableSummary: boolean } | null) =>
			database()
				.update(Db.videos)
				.set({ settings })
				.where(eq(Db.videos.id, open));
		expect(await find(orgId)).toBe(1);
		expect(await find(null)).toBe(0);
		await setOrganization({ disableSummary: true });
		expect(await find(orgId)).toBe(0);
		await setCap({ disableSummary: false });
		expect(await find(orgId)).toBe(1);
		await setOrganization(null);
		await setCap({ disableSummary: true });
		expect(await find(orgId)).toBe(0);
		await setCap(null);
	});

	it("shows a Personal Cap the owner shared with the super admin", async () => {
		const hidden = () => isHiddenFromSuperAdmin(boss, personal);
		await database()
			.insert(Db.spaceVideos)
			.values({
				id: id(),
				spaceId,
				videoId: personal,
				addedById: owner,
			} as never);
		await expect(hidden()).resolves.toBe(true);
		await database()
			.insert(Db.spaceMembers)
			.values({ id: id(), spaceId, userId: boss } as never);
		await expect(hidden()).resolves.toBe(false);
		await database()
			.delete(Db.spaceMembers)
			.where(eq(Db.spaceMembers.spaceId, spaceId));
		await expect(hidden()).resolves.toBe(true);
		await database()
			.insert(Db.sharedVideos)
			.values({
				id: id(),
				videoId: personal,
				organizationId: orgId,
				sharedByUserId: owner,
			} as never);
		await expect(hidden()).resolves.toBe(false);
	});
});
