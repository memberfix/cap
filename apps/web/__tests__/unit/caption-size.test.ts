import { describe, expect, it } from "vitest";
import {
	CAPTION_SIZES,
	DEFAULT_CAPTION_SIZE,
	getCaptionSizeClass,
	parseCaptionSize,
} from "@/app/s/[videoId]/_components/caption-size";

describe("caption size", () => {
	it("keeps a saved choice and ignores anything else", () => {
		expect(parseCaptionSize("xlarge")).toBe("xlarge");
		expect(parseCaptionSize(null)).toBe(DEFAULT_CAPTION_SIZE);
		expect(parseCaptionSize("huge")).toBe(DEFAULT_CAPTION_SIZE);
	});

	it("has its own look for every size", () => {
		const looks = CAPTION_SIZES.map((size) => getCaptionSizeClass(size.value));
		expect(new Set(looks).size).toBe(CAPTION_SIZES.length);
	});
});
