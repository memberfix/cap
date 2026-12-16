export const people = {
	owner: { id: "owner0000000001", name: "Test Owner", email: "owner@cap.test" },
	admin: { id: "admin0000000001", name: "Test Admin", email: "admin@cap.test" },
} as const;

export const spaceId = "space0000000001";

export const caps = [1, 2, 3, 4].map((n) => ({
	id: `video000000000${n}`,
	name: `Test recording ${n}`,
}));
