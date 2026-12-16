import { Organisation, type User, type Video } from "@cap/web-domain";
import { and, eq, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { db } from "./index.ts";
import { capIsPersonal } from "./personal-caps.ts";
import {
	organizationMembers,
	organizations,
	sharedVideos,
	spaceMembers,
	spaces,
	spaceVideos,
	users,
	videos,
	videoViewerGrants,
} from "./schema.ts";

// Super admins are named in the server environment only, so nobody can give
// themselves the right from inside Cap:
//   CAP_SUPER_ADMIN_EMAILS  comma separated
//   CAP_SUPER_ADMIN_ORG_ID  the one organization whose Caps they can see
// Either one missing turns the feature off.
const configuration = () => {
	const emails = (process.env.CAP_SUPER_ADMIN_EMAILS ?? "")
		.split(",")
		.map((email) => email.trim().toLowerCase())
		.filter(Boolean);
	const organizationId = process.env.CAP_SUPER_ADMIN_ORG_ID?.trim();
	return emails.length > 0 && organizationId
		? {
				emails,
				organizationId: Organisation.OrganisationId.make(organizationId),
			}
		: null;
};

export async function getSuperAdminOrganization(
	userId: User.UserId,
): Promise<Organisation.OrganisationId | null> {
	const config = configuration();
	if (!config) return null;
	const [row] = await db()
		.select({ id: organizations.id })
		.from(users)
		.innerJoin(organizations, eq(organizations.id, config.organizationId))
		.leftJoin(
			organizationMembers,
			and(
				eq(organizationMembers.organizationId, organizations.id),
				eq(organizationMembers.userId, users.id),
			),
		)
		.where(
			and(
				eq(users.id, userId),
				inArray(sql`LOWER(${users.email})`, config.emails),
				isNull(organizations.tombstoneAt),
				or(
					eq(organizations.ownerId, users.id),
					eq(organizationMembers.userId, users.id),
				),
			),
		)
		.limit(1);
	return row?.id ?? null;
}

export const capIsInSuperAdminView = (
	organizationId: Organisation.OrganisationId,
) => and(eq(videos.orgId, organizationId), sql`NOT (${capIsPersonal()})`);

export const capMatchesSearch = (pattern: string) =>
	or(
		sql`${videos.name} LIKE ${pattern} ESCAPE '!'`,
		sql`LOWER(JSON_UNQUOTE(JSON_EXTRACT(${videos.metadata}, '$.summary'))) LIKE ${pattern.toLowerCase()} ESCAPE '!'`,
	);

export async function isInSuperAdminView(
	userId: User.UserId,
	videoId: Video.VideoId,
): Promise<boolean> {
	const organizationId = await getSuperAdminOrganization(userId);
	if (!organizationId) return false;
	const [row] = await db()
		.select({ id: videos.id })
		.from(videos)
		.where(and(eq(videos.id, videoId), capIsInSuperAdminView(organizationId)))
		.limit(1);
	return row !== undefined;
}

const capIsSharedWith = (userId: User.UserId) =>
	or(
		sql`EXISTS (SELECT 1 FROM ${sharedVideos} INNER JOIN ${organizationMembers} ON ${organizationMembers.organizationId} = ${sharedVideos.organizationId} WHERE ${sharedVideos.videoId} = ${videos.id} AND ${organizationMembers.userId} = ${userId})`,
		sql`EXISTS (SELECT 1 FROM ${spaceVideos} INNER JOIN ${spaces} ON ${spaces.id} = ${spaceVideos.spaceId} INNER JOIN ${organizationMembers} ON ${organizationMembers.organizationId} = ${spaces.organizationId} AND ${organizationMembers.userId} = ${userId} LEFT JOIN ${spaceMembers} ON ${spaceMembers.spaceId} = ${spaces.id} AND ${spaceMembers.userId} = ${userId} WHERE ${spaceVideos.videoId} = ${videos.id} AND (${spaces.privacy} = 'Public' OR ${spaces.createdById} = ${userId} OR ${spaceMembers.userId} IS NOT NULL))`,
		sql`EXISTS (SELECT 1 FROM ${videoViewerGrants} INNER JOIN ${users} ON LOWER(${users.email}) = ${videoViewerGrants.email} WHERE ${videoViewerGrants.videoId} = ${videos.id} AND ${videoViewerGrants.revokedAt} IS NULL AND ${users.id} = ${userId})`,
	);

export type SuperAdminCapAccess = "normal" | "view_only" | "hidden";

/**
 * How an agent of a super admin may use one Cap. "hidden": someone else's
 * Personal Cap that was not shared with them, even when its link is public.
 * "view_only": only the super admin right opens it. Everyone else is "normal".
 */
export async function getSuperAdminCapAccess(
	userId: User.UserId,
	videoId: Video.VideoId,
): Promise<SuperAdminCapAccess> {
	const organizationId = await getSuperAdminOrganization(userId);
	if (!organizationId) return "normal";
	const [row] = await db()
		.select({
			personal: capIsPersonal().mapWith(Boolean),
			shared: sql<boolean>`${capIsSharedWith(userId)}`.mapWith(Boolean),
			open: sql<boolean>`(${videos.public} AND ${videos.password} IS NULL)`.mapWith(
				Boolean,
			),
		})
		.from(videos)
		.where(and(eq(videos.id, videoId), ne(videos.ownerId, userId)))
		.limit(1);
	if (!row || row.shared) return "normal";
	if (row.personal) return "hidden";
	return row.open ? "normal" : "view_only";
}
