import { useCallback, useEffect, useState } from "react";

export const CAPTION_SIZES = [
	{ value: "small", label: "Small" },
	{ value: "medium", label: "Medium" },
	{ value: "large", label: "Large" },
	{ value: "xlarge", label: "Extra large" },
] as const;

export type CaptionSize = (typeof CAPTION_SIZES)[number]["value"];

export const DEFAULT_CAPTION_SIZE: CaptionSize = "medium";

const STORAGE_KEY = "cap-caption-size";

const CAPTION_SIZE_CLASSES: Record<CaptionSize, string> = {
	small: "text-sm sm:text-xl sm:max-w-[480px] md:max-w-[600px]",
	medium: "text-base sm:text-2xl sm:max-w-[560px] md:max-w-[720px]",
	large: "text-xl sm:text-[2rem] sm:leading-tight sm:max-w-[85%]",
	xlarge: "text-2xl sm:text-[2.75rem] sm:leading-tight sm:max-w-[90%]",
};

export function parseCaptionSize(value: unknown): CaptionSize {
	return (
		CAPTION_SIZES.find((size) => size.value === value)?.value ??
		DEFAULT_CAPTION_SIZE
	);
}

export function getCaptionSizeClass(size: CaptionSize) {
	return CAPTION_SIZE_CLASSES[size];
}

/** The viewer's own choice, remembered in this browser for every video. */
export function useCaptionSize() {
	const [captionSize, setCaptionSize] =
		useState<CaptionSize>(DEFAULT_CAPTION_SIZE);

	useEffect(() => {
		try {
			setCaptionSize(
				parseCaptionSize(window.localStorage.getItem(STORAGE_KEY)),
			);
		} catch {
			// Storage can be blocked, for example in an embed.
		}
	}, []);

	const changeCaptionSize = useCallback((size: CaptionSize) => {
		setCaptionSize(size);
		try {
			window.localStorage.setItem(STORAGE_KEY, size);
		} catch {
			// The choice still applies to this page.
		}
	}, []);

	return [captionSize, changeCaptionSize] as const;
}
