import { db } from "@cap/database";
import { getCurrentUser } from "@cap/database/auth/session";
import { withoutPersonalFlag } from "@cap/database/personal-caps";
import { comments, users, videos, videoUploads } from "@cap/database/schema";
import {
	capIsInSuperAdminView,
	capMatchesSearch,
	getSuperAdminOrganization,
} from "@cap/database/super-admin";
import { Button, Input } from "@cap/ui";
import { User, Video } from "@cap/web-domain";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import { ChevronDown } from "lucide-react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { escapeAgentLikePattern } from "@/lib/agent-api";
import { parsePageParam } from "@/lib/page-param";
import { CapPagination } from "../caps/components/CapPagination";
import { SharedCapCard } from "../spaces/[spaceId]/components/SharedCapCard";

export const metadata: Metadata = { title: "Everyone's Caps | Cap" };

const PAGE_SIZE = 20;

export default async function EveryonesCapsPage(props: {
	searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
	const [searchParams, user] = await Promise.all([
		props.searchParams,
		getCurrentUser(),
	]);
	const organizationId = user ? await getSuperAdminOrganization(user.id) : null;
	if (!user || !organizationId) notFound();

	const text = (value: string | string[] | undefined) =>
		(Array.isArray(value) ? value[0] : value)?.trim() ?? "";
	const search = text(searchParams.q).slice(0, 80);
	const member = text(searchParams.member).slice(0, 32);
	const page = parsePageParam(searchParams.page);

	const where = and(
		capIsInSuperAdminView(organizationId),
		member ? eq(videos.ownerId, User.UserId.make(member)) : undefined,
		search
			? capMatchesSearch(`%${escapeAgentLikePattern(search)}%`, organizationId)
			: undefined,
	);
	const [caps, [total], members] = await Promise.all([
		db()
			.select({
				id: videos.id,
				ownerId: videos.ownerId,
				name: videos.name,
				createdAt: videos.createdAt,
				metadata: videos.metadata,
				isScreenshot: videos.isScreenshot,
				duration: videos.duration,
				public: videos.public,
				settings: videos.settings,
				hasPassword: sql`${videos.password} IS NOT NULL`.mapWith(Boolean),
				ownerName: sql<string>`COALESCE(${users.name}, ${users.email})`,
				hasActiveUpload:
					sql`${videoUploads.videoId} IS NOT NULL AND ${videos.isScreenshot} = false`.mapWith(
						Boolean,
					),
				totalComments:
					sql<number>`(SELECT COUNT(*) FROM ${comments} WHERE ${comments.videoId} = ${videos.id} AND ${comments.type} = 'text')`.mapWith(
						Number,
					),
				totalReactions:
					sql<number>`(SELECT COUNT(*) FROM ${comments} WHERE ${comments.videoId} = ${videos.id} AND ${comments.type} = 'emoji')`.mapWith(
						Number,
					),
			})
			.from(videos)
			.innerJoin(users, eq(users.id, videos.ownerId))
			.leftJoin(videoUploads, eq(videoUploads.videoId, videos.id))
			.where(where)
			.orderBy(desc(videos.effectiveCreatedAt), desc(videos.id))
			.limit(PAGE_SIZE)
			.offset((page - 1) * PAGE_SIZE),
		db().select({ value: count() }).from(videos).where(where),
		db()
			.selectDistinct({ id: users.id, name: users.name, email: users.email })
			.from(videos)
			.innerJoin(users, eq(users.id, videos.ownerId))
			.where(capIsInSuperAdminView(organizationId))
			.orderBy(asc(users.name), asc(users.email)),
	]);
	const totalCount = total?.value ?? 0;

	const hrefForPage = (target: number) => {
		const params = new URLSearchParams();
		if (search) params.set("q", search);
		if (member) params.set("member", member);
		params.set("page", String(target));
		return `/dashboard/everyone?${params}`;
	};

	return (
		<div className="flex flex-col w-full h-full">
			<h1 className="text-2xl font-semibold tracking-tight text-gray-12">
				Everyone's Caps
			</h1>
			<p className="mt-1 text-sm text-gray-10">
				All Caps in the company, except the ones marked as Personal. You can
				watch them, not change them.
			</p>
			<form
				action="/dashboard/everyone"
				className="flex flex-col gap-2 mt-6 mb-8 sm:flex-row sm:items-center"
			>
				<Input
					type="search"
					name="q"
					defaultValue={search}
					maxLength={80}
					placeholder="Search titles and summaries"
					aria-label="Search titles and summaries"
					className="sm:max-w-sm"
				/>
				<div className="relative">
					<select
						name="member"
						defaultValue={member}
						aria-label="Member"
						className="py-2 pr-[38px] pl-3 w-full h-11 text-sm rounded-xl border appearance-none sm:w-56 border-gray-4 bg-gray-1 text-gray-12"
					>
						<option value="">Everyone</option>
						{members.map((person) => (
							<option key={person.id} value={person.id}>
								{person.name || person.email}
							</option>
						))}
					</select>
					<ChevronDown
						aria-hidden
						className="absolute top-1/2 right-[13px] -translate-y-1/2 pointer-events-none size-4 text-gray-10"
					/>
				</div>
				<Button type="submit" size="sm" variant="dark" className="h-11">
					Search
				</Button>
			</form>
			<p className="mb-5 text-sm tabular-nums text-gray-10">
				{totalCount === 1 ? "1 Cap" : `${totalCount} Caps`}
			</p>
			<div className="grid grid-cols-1 gap-x-5 gap-y-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5">
				{caps.map((cap) => (
					<SharedCapCard
						key={cap.id}
						cap={{
							...cap,
							id: Video.VideoId.make(cap.id),
							metadata: cap.metadata?.customCreatedAt
								? { customCreatedAt: cap.metadata.customCreatedAt }
								: undefined,
							settings: withoutPersonalFlag(cap.settings),
						}}
						hideSharedStatus
						analytics={0}
						isLoadingAnalytics={false}
						organizationName=""
						userId={user.id}
					/>
				))}
			</div>
			{totalCount > PAGE_SIZE && (
				<div className="mt-7">
					<CapPagination
						currentPage={page}
						totalPages={Math.ceil(totalCount / PAGE_SIZE)}
						hrefForPage={hrefForPage}
					/>
				</div>
			)}
		</div>
	);
}
