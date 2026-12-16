import { randomUUID } from "node:crypto";
import * as Db from "@cap/database/schema";
import {
	CurrentUser,
	Folder,
	Organisation,
	Space,
	User,
	Video,
} from "@cap/web-domain";
import { and, eq, sql } from "drizzle-orm";
import { drizzle, type MySql2Database } from "drizzle-orm/mysql2";
import { Effect, Layer } from "effect";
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
	user: null as { id: string; activeOrganizationId: string } | null,
}));

vi.mock("server-only", () => ({}));
vi.mock("@cap/database", () => ({
	db: () => {
		if (!fixture.database) throw new Error("Test database is not connected.");
		return fixture.database;
	},
}));
vi.mock("workflow/api", () => ({ start: vi.fn() }));
vi.mock("@/workflows/transfer-organization-content", () => ({
	transferOrganizationContentWorkflow: vi.fn(),
}));
vi.mock("@cap/database/auth/session", () => ({
	getCurrentUser: async () => fixture.user,
}));
vi.mock("@cap/web-backend", async () => {
	const { Context, Effect } = await import("effect");
	const { resolveEffectiveVideoRules } = await import(
		"../../../../packages/web-backend/src/Videos/EffectiveVideoRules"
	);
	class Database extends Context.Tag("Database")<Database, unknown>() {}
	class ImageUploads extends Context.Tag("ImageUploads")<
		ImageUploads,
		unknown
	>() {}
	return { Database, ImageUploads, Effect, resolveEffectiveVideoRules };
});

const { capIsVisibleInSpace, setPersonalCaps, spaceVideoIsVisible } =
	await import("@cap/database/personal-caps");
const { Database, ImageUploads } = await import("@cap/web-backend");
const { getChildFolders, getVideosByFolderId } = await import("@/lib/folder");
const { canViewCapAnalytics } = await import("@/lib/cap-analytics-access");
const { getSpaceVideoIds } = await import("@/actions/spaces/get-space-videos");
const { getFolderVideoIds } = await import(
	"@/actions/folders/get-folder-videos"
);

const { getContentTransferFolders, getContentTransferPreview } = await import(
	"@/actions/organization/content-transfer"
);

const databaseUrl = process.env.CAP_PERSONAL_TEST_DATABASE_URL;
const id = () => randomUUID().replaceAll("-", "").slice(0, 15);
const longAgo = new Date("2026-01-02T03:04:05Z");

describe.runIf(databaseUrl)("Personal Caps on MySQL", () => {
	let pool: Pool;
	const orgId = Organisation.OrganisationId.make(id());
	const spaceId = Space.SpaceId.make(id());
	const parentId = Folder.FolderId.make(id());
	const folderId = Folder.FolderId.make(id());
	const owner = User.UserId.make(id());
	const orgAdmin = User.UserId.make(id());
	const spaceMember = User.UserId.make(id());
	const spaceCreator = User.UserId.make(id());
	const normal = Video.VideoId.make(id());
	const personal = Video.VideoId.make(id());
	const inFolder = Video.VideoId.make(id());
	const everyone = { owner, orgAdmin, spaceMember, spaceCreator };

	const database = () => {
		if (!fixture.database) throw new Error("Test database is not connected.");
		return fixture.database;
	};
	const readVideo = async (videoId: Video.VideoId) => {
		const [row] = await database()
			.select({
				settings: Db.videos.settings,
				updatedAt: Db.videos.updatedAt,
			})
			.from(Db.videos)
			.where(eq(Db.videos.id, videoId));
		if (!row) throw new Error("Missing video");
		return row;
	};
	const runFolder = <A>(effect: unknown, userId: User.UserId) =>
		Effect.runPromise(
			(effect as Effect.Effect<A, unknown, never>).pipe(
				Effect.provide(
					Layer.mergeAll(
						Layer.succeed(
							Database as never,
							{
								use: (run: (db: MySql2Database) => Promise<unknown>) =>
									Effect.promise(() => run(database())),
							} as never,
						),
						Layer.succeed(ImageUploads as never, {} as never),
						Layer.succeed(CurrentUser, {
							id: userId,
							activeOrganizationId: orgId,
						} as never),
					),
				),
			),
		);

	beforeAll(async () => {
		pool = createPool({ uri: databaseUrl, timezone: "Z" });
		fixture.database = drizzle(pool) as never;
		for (const userId of Object.values(everyone))
			await database()
				.insert(Db.users)
				.values({ id: userId, email: `${userId}@cap.test` } as never);
		await database()
			.insert(Db.organizations)
			.values({ id: orgId, name: "Org", ownerId: orgAdmin } as never);
		for (const userId of Object.values(everyone))
			await database()
				.insert(Db.organizationMembers)
				.values({
					id: id(),
					userId,
					organizationId: orgId,
					role: userId === orgAdmin ? "admin" : "member",
				} as never);
		await database()
			.insert(Db.spaces)
			.values({
				id: spaceId,
				name: "Private space",
				organizationId: orgId,
				createdById: spaceCreator,
				privacy: "Private",
			} as never);
		await database()
			.insert(Db.spaceMembers)
			.values({ id: id(), spaceId, userId: spaceMember } as never);
		for (const [folder, parent] of [
			[parentId, null],
			[folderId, parentId],
		] as const)
			await database()
				.insert(Db.folders)
				.values({
					id: folder,
					name: "Folder",
					organizationId: orgId,
					createdById: spaceCreator,
					parentId: parent,
					spaceId,
				} as never);
		for (const [videoId, folder] of [
			[normal, null],
			[personal, null],
			[inFolder, folderId],
		] as const) {
			await database()
				.insert(Db.videos)
				.values({ id: videoId, ownerId: owner, orgId } as never);
			await database()
				.insert(Db.spaceVideos)
				.values({
					id: id(),
					spaceId,
					videoId,
					addedById: owner,
					folderId: folder,
				} as never);
		}
	});

	beforeEach(async () => {
		await database()
			.update(Db.videos)
			.set({ settings: null, updatedAt: longAgo })
			.where(eq(Db.videos.ownerId, owner));
		await setPersonalCaps({
			ownerId: owner,
			videoIds: [personal, inFolder],
			personal: true,
		});
	});

	afterAll(async () => {
		await pool?.end();
	});

	it("turns the flag on and off without moving updatedAt or other settings", async () => {
		await database()
			.update(Db.videos)
			.set({ settings: { disableComments: true }, updatedAt: longAgo })
			.where(eq(Db.videos.id, normal));
		const change = (on: boolean) =>
			setPersonalCaps({ ownerId: owner, videoIds: [normal], personal: on });

		await expect(change(true)).resolves.toBe("updated");
		expect(await readVideo(normal)).toEqual({
			settings: { disableComments: true, personal: true },
			updatedAt: longAgo,
		});
		await expect(change(false)).resolves.toBe("updated");
		expect(await readVideo(normal)).toEqual({
			settings: { disableComments: true },
			updatedAt: longAgo,
		});
	});

	it("does not let an organization admin change someone else's Cap", async () => {
		await expect(
			setPersonalCaps({
				ownerId: orgAdmin,
				videoIds: [personal],
				personal: false,
			}),
		).resolves.toBe("not_found");
		expect((await readVideo(personal)).settings).toEqual({ personal: true });
	});

	it.each([
		["the owner", owner, true],
		["a member of the space", spaceMember, true],
		["the creator of the space", spaceCreator, true],
		["an admin who is not in the space", orgAdmin, false],
	])("in a space, %s", async (_, viewer, seesPersonal) => {
		const rows = await database()
			.select({ id: Db.videos.id })
			.from(Db.spaceVideos)
			.innerJoin(Db.videos, eq(Db.videos.id, Db.spaceVideos.videoId))
			.where(
				and(
					eq(Db.spaceVideos.spaceId, spaceId),
					capIsVisibleInSpace(viewer, spaceId),
				),
			);
		const ids = rows.map((row) => row.id);
		expect(ids).toContain(normal);
		expect(ids.includes(personal)).toBe(seesPersonal);

		const files = await runFolder<{ id: string; settings: unknown }[]>(
			getVideosByFolderId(folderId, { variant: "space", spaceId }, viewer),
			viewer,
		);
		expect(files.map((file) => file.id)).toEqual(
			seesPersonal ? [inFolder] : [],
		);
		if (seesPersonal)
			expect(files[0]?.settings).toEqual(
				viewer === owner ? { personal: true } : {},
			);

		const children = await runFolder<{ videoCount: number }[]>(
			getChildFolders(parentId, { variant: "space", spaceId }),
			viewer,
		);
		expect(children[0]?.videoCount).toBe(seesPersonal ? 1 : 0);

		fixture.user = { id: viewer, activeOrganizationId: orgId };
		// The Cap's owner is not in the space, so Cap does not open its folders.
		if (viewer !== owner)
			await expect(getFolderVideoIds(folderId, spaceId)).resolves.toEqual({
				success: true,
				data: seesPersonal ? [inFolder] : [],
			});

		const [space] = await database()
			.select({
				caps: sql<number>`(SELECT COUNT(*) FROM ${Db.spaceVideos} WHERE ${Db.spaceVideos.spaceId} = ${Db.spaces.id} AND ${spaceVideoIsVisible(viewer)})`.mapWith(
					Number,
				),
			})
			.from(Db.spaces)
			.innerJoin(
				Db.organizations,
				eq(Db.organizations.id, Db.spaces.organizationId),
			)
			.where(eq(Db.spaces.id, spaceId));
		expect(space?.caps).toBe(seesPersonal ? 3 : 1);
	});

	const setPrivacy = (privacy: "Public" | "Private") =>
		database()
			.update(Db.spaces)
			.set({ privacy })
			.where(eq(Db.spaces.id, spaceId));

	it.each([
		["Private", 0],
		["Public", 1],
	] as const)(
		"blocks the admin transfer in a %s space and counts %i Caps",
		async (privacy, visible) => {
			fixture.user = { id: orgAdmin, activeOrganizationId: orgId };
			const source = { type: "space" as const, spaceId };
			await setPrivacy(privacy);
			try {
				const rows = await getContentTransferFolders(source);
				expect(rows.find((row) => row.id === folderId)?.videoCount).toBe(
					visible,
				);
				const preview = await getContentTransferPreview({
					source,
					sourceRootFolderId: folderId,
					targetUserId: spaceMember,
				});
				expect(preview.videoCount).toBe(visible);
				expect(preview.ownerCount).toBe(visible);
				expect(preview.blockedReasons).toContain(
					"This folder contains content that only its owner can move",
				);
				expect(JSON.stringify(preview)).not.toContain(inFolder);
			} finally {
				await setPrivacy("Private");
			}
		},
	);

	it("shows it in a public space, where the owner shared it with everyone", async () => {
		fixture.user = { id: orgAdmin, activeOrganizationId: orgId };
		await setPrivacy("Public");
		try {
			const result = await getSpaceVideoIds(spaceId);
			expect(result.data).toContain(personal);
		} finally {
			await setPrivacy("Private");
		}
	});

	it("leaves a Personal Cap out of the admin's space picker", async () => {
		fixture.user = { id: orgAdmin, activeOrganizationId: orgId };
		await expect(getSpaceVideoIds(spaceId)).resolves.toEqual({
			success: true,
			data: [normal],
		});
	});

	it("keeps the analytics of a Personal Cap for its owner", async () => {
		await expect(canViewCapAnalytics(owner, orgId, personal)).resolves.toBe(
			true,
		);
		await expect(canViewCapAnalytics(orgAdmin, orgId, personal)).resolves.toBe(
			false,
		);
		await expect(canViewCapAnalytics(orgAdmin, orgId, normal)).resolves.toBe(
			true,
		);
	});
});
