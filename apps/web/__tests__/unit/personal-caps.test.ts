import { MySqlDialect } from "drizzle-orm/mysql-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	getCurrentUser: vi.fn(),
	owned: [] as { id: string }[],
	set: vi.fn(),
	updateWhere: vi.fn(),
}));

vi.mock("@cap/database/auth/session", () => ({
	getCurrentUser: mocks.getCurrentUser,
}));

vi.mock("../../../../packages/database/index.ts", () => ({
	db: () => ({
		transaction: (run: (tx: unknown) => unknown) =>
			run({
				select: () => ({
					from: () => ({
						where: () => ({ for: async () => mocks.owned }),
					}),
				}),
				update: () => ({
					set: (values: unknown) => {
						mocks.set(values);
						return { where: mocks.updateWhere };
					},
				}),
			}),
	}),
}));

import {
	capIsNotPersonalForOthers,
	isPersonalCap,
	withoutPersonalFlag,
} from "@cap/database/personal-caps";
import { User, Video } from "@cap/web-domain";
import { updateCapsPersonal } from "@/actions/videos/personal";

const dialect = new MySqlDialect();
const userId = User.UserId.make("owner0000000001");
const capA = Video.VideoId.make("cap000000000001");
const capB = Video.VideoId.make("cap000000000002");

describe("Personal flag", () => {
	it("is only on when the stored value is exactly true", () => {
		expect(isPersonalCap({ personal: true })).toBe(true);
		for (const value of [null, undefined, {}, { personal: false }, "personal"])
			expect(isPersonalCap(value)).toBe(false);
	});

	it("is removed without touching other settings", () => {
		expect(
			withoutPersonalFlag({ personal: true, disableComments: true }),
		).toEqual({ disableComments: true });
		expect(withoutPersonalFlag(null)).toBeNull();
	});

	it("keeps the owner's own Caps and drops other people's Personal ones", () => {
		const query = dialect.sqlToQuery(
			capIsNotPersonalForOthers(userId) as never,
		);
		expect(query.sql).toContain("`ownerId` = ?");
		expect(query.sql).toContain("or NOT (COALESCE(");
		expect(query.params).toContain(userId);
	});
});

describe("updateCapsPersonal", () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getCurrentUser.mockResolvedValue({ id: userId });
		mocks.owned = [{ id: capA }];
	});

	it("marks an owned Cap and keeps updatedAt where it was", async () => {
		await expect(updateCapsPersonal([capA], true)).resolves.toEqual({
			success: true,
		});
		const values = mocks.set.mock.calls[0]?.[0];
		expect(dialect.sqlToQuery(values.settings).params).toContain(
			'{"personal":true}',
		);
		expect(dialect.sqlToQuery(values.updatedAt).sql).toContain("`updatedAt`");
	});

	it("removes the key when Personal is turned off", async () => {
		await updateCapsPersonal([capA], false);
		expect(
			dialect.sqlToQuery(mocks.set.mock.calls[0]?.[0].settings).params,
		).toContain('{"personal":null}');
	});

	it("changes nothing when one of the Caps belongs to someone else", async () => {
		await expect(updateCapsPersonal([capA, capB], true)).rejects.toThrow(
			"your own Caps",
		);
		expect(mocks.set).not.toHaveBeenCalled();
	});

	it("refuses signed out users, empty and oversized lists", async () => {
		await expect(updateCapsPersonal([], true)).rejects.toThrow();
		await expect(
			updateCapsPersonal(
				Array.from({ length: 501 }, (_, i) => Video.VideoId.make(`cap${i}`)),
				true,
			),
		).rejects.toThrow("up to 500");
		mocks.getCurrentUser.mockResolvedValue(null);
		await expect(updateCapsPersonal([capA], true)).rejects.toThrow(
			"Unauthorized",
		);
		expect(mocks.set).not.toHaveBeenCalled();
	});
});
