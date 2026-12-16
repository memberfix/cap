import { fileURLToPath } from "node:url";
import { drizzle } from "drizzle-orm/mysql2";
import { migrate } from "drizzle-orm/mysql2/migrator";
import { createConnection } from "mysql2/promise";
import { caps, people, spaceId } from "./fixture";

const uri = process.env.DATABASE_URL;
if (!uri || !/@(127\.0\.0\.1|localhost)[:/]/.test(uri))
	throw new Error("This script only runs on a local test database");

const connection = await createConnection({ uri });
await migrate(drizzle(connection), {
	migrationsFolder: fileURLToPath(
		new URL("../../../packages/database/migrations", import.meta.url),
	),
});

if (process.argv.includes("--seed")) {
	const orgId = "org000000000001";
	const { owner, admin } = people;
	for (const person of [owner, admin])
		await connection.query(
			"INSERT INTO users (id, name, email, emailVerified, onboarding_completed_at, activeOrganizationId, defaultOrgId) VALUES (?, ?, ?, NOW(), NOW(), ?, ?)",
			[person.id, person.name, person.email, orgId, orgId],
		);
	await connection.query(
		"INSERT INTO organizations (id, name, ownerId) VALUES (?, 'Test company', ?)",
		[orgId, admin.id],
	);
	await connection.query(
		"INSERT INTO organization_members (id, userId, organizationId, role) VALUES ('mem000000000001', ?, ?, 'member'), ('mem000000000002', ?, ?, 'owner')",
		[owner.id, orgId, admin.id, orgId],
	);
	await connection.query(
		"INSERT INTO spaces (id, name, organizationId, createdById, privacy) VALUES (?, 'Private space', ?, ?, 'Private')",
		[spaceId, orgId, owner.id],
	);
	for (const [index, cap] of caps.entries()) {
		await connection.query(
			`INSERT INTO videos (id, ownerId, orgId, name, source, duration, width, height, createdAt, public, metadata) VALUES (?, ?, ?, ?, '{"type":"desktopMP4"}', 95, 1920, 1080, NOW(), ?, ?)`,
			[
				cap.id,
				owner.id,
				orgId,
				cap.name,
				index > 0,
				JSON.stringify({ summary: `Notes about Topic${index + 1}` }),
			],
		);
		await connection.query(
			"INSERT INTO space_videos (id, spaceId, videoId, addedById) VALUES (?, ?, ?, ?)",
			[`spvid000000000${index + 1}`, spaceId, cap.id, owner.id],
		);
	}
}

await connection.end();
