import type { User, Video } from "@cap/web-domain";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { db } from "./index.ts";
import { videos } from "./schema.ts";

export const MAX_PERSONAL_CAPS_PER_CALL = 500;

export const isPersonalCap = (settings: unknown): boolean =>
	typeof settings === "object" &&
	settings !== null &&
	"personal" in settings &&
	settings.personal === true;

export const withoutPersonalFlag = <T>(settings: T): T => {
	if (
		typeof settings !== "object" ||
		settings === null ||
		!("personal" in settings)
	)
		return settings;
	const { personal: _personal, ...rest } = settings;
	return rest as T;
};

export const capIsPersonal = (): SQL<boolean> =>
	sql<boolean>`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${videos.settings}, '$.personal')), 'false') = 'true'`;

export const capIsNotPersonalForOthers = (userId: User.UserId) =>
	or(eq(videos.ownerId, userId), sql`NOT (${capIsPersonal()})`);

export async function setPersonalCaps(input: {
	ownerId: User.UserId;
	videoIds: ReadonlyArray<Video.VideoId>;
	personal: boolean;
}): Promise<"updated" | "not_found"> {
	const videoIds = [...new Set(input.videoIds)];
	if (videoIds.length === 0 || videoIds.length > MAX_PERSONAL_CAPS_PER_CALL)
		return "not_found";

	return db().transaction(async (tx) => {
		const ownedByUser = and(
			inArray(videos.id, videoIds),
			eq(videos.ownerId, input.ownerId),
		);
		const owned = await tx
			.select({ id: videos.id })
			.from(videos)
			.where(ownedByUser)
			.for("update");
		if (owned.length !== videoIds.length) return "not_found";

		const patch = JSON.stringify({ personal: input.personal ? true : null });
		await tx
			.update(videos)
			.set({
				settings: sql`JSON_MERGE_PATCH(COALESCE(${videos.settings}, JSON_OBJECT()), CAST(${patch} AS JSON))`,
				// MySQL moves updatedAt on every write, and the API and MCP lists sort by it.
				updatedAt: sql`${videos.updatedAt}`,
			})
			.where(ownedByUser);
		return "updated";
	});
}
