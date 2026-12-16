"use server";

import { getCurrentUser } from "@cap/database/auth/session";
import {
	MAX_PERSONAL_CAPS_PER_CALL,
	setPersonalCaps,
} from "@cap/database/personal-caps";
import type { Video } from "@cap/web-domain";

export async function updateCapsPersonal(
	videoIds: Video.VideoId[],
	personal: boolean,
) {
	const user = await getCurrentUser();
	if (!user) throw new Error("Unauthorized");
	if (
		!Array.isArray(videoIds) ||
		videoIds.length === 0 ||
		videoIds.some((id) => typeof id !== "string") ||
		typeof personal !== "boolean"
	)
		throw new Error("Missing required data for updating Personal");
	if (videoIds.length > MAX_PERSONAL_CAPS_PER_CALL)
		throw new Error(
			`You can change up to ${MAX_PERSONAL_CAPS_PER_CALL} Caps at once`,
		);

	const result = await setPersonalCaps({
		ownerId: user.id,
		videoIds,
		personal,
	});
	if (result === "not_found")
		throw new Error("You can only change Personal on your own Caps");

	return { success: true };
}
