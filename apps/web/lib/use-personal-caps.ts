"use client";

import type { Video } from "@cap/web-domain";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { toast } from "sonner";
import { updateCapsPersonal } from "@/actions/videos/personal";

export const PERSONAL_CAP_HINT =
	"Personal Caps are hidden from the company's super admin. The link and sharing stay the same.";

export const usePersonalCaps = () => {
	const router = useRouter();
	const [isPending, startTransition] = useTransition();

	const setPersonal = (
		videoIds: Video.VideoId[],
		personal: boolean,
		onDone?: () => void,
	) =>
		startTransition(async () => {
			const many = videoIds.length > 1;
			try {
				await updateCapsPersonal(videoIds, personal);
				toast.success(
					personal
						? many
							? `${videoIds.length} Caps are now Personal`
							: "This Cap is now Personal"
						: many
							? `${videoIds.length} Caps are no longer Personal`
							: "This Cap is no longer Personal",
				);
				onDone?.();
				router.refresh();
			} catch {
				toast.error("Personal could not be changed. Please try again.");
			}
		});

	return { setPersonal, isPending };
};
