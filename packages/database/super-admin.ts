import { Organisation, type User, type Video } from "@cap/web-domain";
import {
	and,
	eq,
	inArray,
	isNull,
	ne,
	or,
	type SQLWrapper,
	sql,
} from "drizzle-orm";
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

const summaryIsOff = (settings: SQLWrapper) =>
	sql`COALESCE(JSON_UNQUOTE(JSON_EXTRACT(${settings}, '$.disableSummary')), 'null')`;

// Titles for everyone, as Cap does. Summaries only inside the super admin view,
// and not where a Cap, its organization or one of its spaces turned them off.
export const capMatchesSearch = (
	pattern: string,
	superAdminOrganization: Organisation.OrganisationId | null,
) => {
	const title = sql`${videos.name} LIKE ${pattern} ESCAPE '!'`;
	if (!superAdminOrganization) return title;
	return or(
		title,
		and(
			capIsInSuperAdminView(superAdminOrganization),
			sql`LOWER(JSON_UNQUOTE(JSON_EXTRACT(${videos.metadata}, '$.summary'))) LIKE ${pattern.toLowerCase()} ESCAPE '!'`,
			sql`${summaryIsOff(videos.settings)} <> 'true'`,
			sql`NOT (${summaryIsOff(videos.settings)} = 'null' AND EXISTS (SELECT 1 FROM ${organizations} WHERE ${organizations.id} = ${videos.orgId} AND ${summaryIsOff(organizations.settings)} = 'true'))`,
			sql`NOT EXISTS (SELECT 1 FROM ${spaceVideos} INNER JOIN ${spaces} ON ${spaces.id} = ${spaceVideos.spaceId} WHERE ${spaceVideos.videoId} = ${videos.id} AND ${summaryIsOff(spaces.settings)} = 'true')`,
		),
	);
};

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

const viewerWasInvited = (userId: User.UserId) =>
	sql`EXISTS (SELECT 1 FROM ${videoViewerGrants} INNER JOIN ${users} ON LOWER(${users.email}) = ${videoViewerGrants.email} WHERE ${videoViewerGrants.videoId} = ${videos.id} AND ${videoViewerGrants.revokedAt} IS NULL AND ${users.id} = ${userId})`;

const inOrganizationShare = (userId: User.UserId) =>
	sql`EXISTS (SELECT 1 FROM ${sharedVideos} INNER JOIN ${organizationMembers} ON ${organizationMembers.organizationId} = ${sharedVideos.organizationId} WHERE ${sharedVideos.videoId} = ${videos.id} AND ${organizationMembers.userId} = ${userId})`;

const inJoinedSpace = (userId: User.UserId) =>
	sql`EXISTS (SELECT 1 FROM ${spaceVideos} INNER JOIN ${spaceMembers} ON ${spaceMembers.spaceId} = ${spaceVideos.spaceId} WHERE ${spaceVideos.videoId} = ${videos.id} AND ${spaceMembers.userId} = ${userId})`;

// A space this user created, or a public one in an organization of theirs.
const inVisibleSpace = (userId: User.UserId) =>
	sql`EXISTS (SELECT 1 FROM ${spaceVideos} INNER JOIN ${spaces} ON ${spaces.id} = ${spaceVideos.spaceId} INNER JOIN ${organizationMembers} ON ${organizationMembers.organizationId} = ${spaces.organizationId} WHERE ${spaceVideos.videoId} = ${videos.id} AND ${organizationMembers.userId} = ${userId} AND (${spaces.privacy} = 'Public' OR ${spaces.createdById} = ${userId}))`;

// The same shares that let someone open a private Cap in decideCanView.
export const capIsOpenThroughShare = (userId: User.UserId) =>
	sql<boolean>`(${or(
		inOrganizationShare(userId),
		inJoinedSpace(userId),
		viewerWasInvited(userId),
	)})`;

// Any way the owner chose to show the Cap to this user.
const capIsSharedWith = (userId: User.UserId) =>
	sql<boolean>`(${or(capIsOpenThroughShare(userId), inVisibleSpace(userId))})`;

export const capIsListedForSuperAdmin = (
	userId: User.UserId,
	organizationId: Organisation.OrganisationId,
) => or(capIsInSuperAdminView(organizationId), viewerWasInvited(userId));

/**
 * Agents of a super admin get nothing of someone else's Personal Cap, even when
 * its link is public, unless the owner shared it with them.
 */
export async function isHiddenFromSuperAdmin(
	userId: User.UserId,
	videoId: Video.VideoId,
): Promise<boolean> {
	if (!(await getSuperAdminOrganization(userId))) return false;
	const [row] = await db()
		.select({ id: videos.id })
		.from(videos)
		.where(
			and(
				eq(videos.id, videoId),
				ne(videos.ownerId, userId),
				capIsPersonal(),
				sql`NOT ${capIsSharedWith(userId)}`,
			),
		)
		.limit(1);
	return row !== undefined;
}
