import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { encode } from "next-auth/jwt";
import { caps, people, spaceId } from "./fixture";

const { chromium } = createRequire(`${process.env.PLAYWRIGHT_DIR}index.js`)(
	"playwright-core",
);
const shots = process.env.SHOTS ?? "shots";
const base = process.env.WEB_URL ?? "http://localhost:3000";
mkdirSync(shots, { recursive: true });

const browser = await chromium.launch({ channel: "chrome" });

async function signIn(
	person: (typeof people)[keyof typeof people],
	options: Record<string, unknown> = {},
) {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
		...options,
	});
	await context.addCookies([
		{
			name: "next-auth.session-token",
			value: await encode({
				token: { ...person, sessionVersion: 0 },
				secret: process.env.NEXTAUTH_SECRET ?? "",
			}),
			url: base,
		},
	]);
	const page = await context.newPage();
	page.setDefaultTimeout(30_000);
	return page;
}

async function selectCaps(
	page: Awaited<ReturnType<typeof signIn>>,
	count: number,
) {
	for (let selected = 1; selected <= count; selected++) {
		await page
			.getByRole("button", { name: "Select cap", exact: true })
			.first()
			.click({ force: true });
		await page
			.getByRole("button", { name: "Deselect cap" })
			.nth(selected - 1)
			.waitFor();
	}
	await page.waitForTimeout(600);
}

const [first] = caps;
assert(first);
let failed: unknown;
const owner = await signIn(people.owner);

try {
	await owner.goto(`${base}/dashboard/caps`);
	await owner.getByText(first.name).first().waitFor();
	await owner.screenshot({ path: `${shots}/1-my-caps.png` });

	await selectCaps(owner, 2);
	await owner.getByRole("button", { name: "Mark Personal" }).waitFor();
	await owner.screenshot({ path: `${shots}/2-two-selected.png` });
	await owner.getByRole("button", { name: "Mark Personal" }).click();
	await owner.getByText("2 Caps are now Personal").waitFor();
	await owner.reload();
	await owner.getByText(first.name).first().waitFor();
	assert.equal(await owner.getByText("Personal", { exact: true }).count(), 2);
	await owner.screenshot({ path: `${shots}/3-badges.png` });

	const personal: string[] = [];
	for (const cap of caps) {
		await owner.goto(`${base}/s/${cap.id}`);
		const button = owner.getByRole("button", { name: /^Personal: (on|off)$/ });
		await button.waitFor();
		if ((await button.getAttribute("aria-pressed")) === "true")
			personal.push(cap.name);
	}
	assert.equal(personal.length, 2, "two Caps show Personal: on");
	const open = caps.filter((cap) => !personal.includes(cap.name));
	const target = open[0];
	assert(target);

	await owner.goto(`${base}/s/${target.id}`);
	await owner.getByRole("button", { name: "Personal: off" }).click();
	await owner.getByRole("button", { name: "Personal: on" }).waitFor();
	await owner.screenshot({ path: `${shots}/4-cap-page-on.png` });
	await owner.reload();
	await owner.getByRole("button", { name: "Personal: on" }).click();
	await owner.getByRole("button", { name: "Personal: off" }).waitFor();
	await owner.screenshot({ path: `${shots}/5-cap-page-off.png` });

	const phone = await signIn(people.owner, {
		viewport: { width: 390, height: 844 },
		colorScheme: "dark",
	});
	await phone.goto(`${base}/s/${target.id}`);
	await phone.getByRole("button", { name: "Manage Cap" }).click();
	await phone.getByRole("menuitem", { name: /Personal/ }).waitFor();
	await phone.screenshot({ path: `${shots}/6-phone-menu.png` });

	await phone.goto(`${base}/dashboard/caps`);
	await phone.getByText(first.name).first().waitFor();
	await selectCaps(phone, 1);
	const bar = await phone
		.getByRole("button", { name: /^(Mark|Remove) Personal$/ })
		.boundingBox();
	assert(bar && bar.x >= 0 && bar.x + bar.width <= 390, "fits on a phone");
	await phone.screenshot({ path: `${shots}/7-phone-selected.png` });

	const admin = await signIn(people.admin);
	const space = await admin.goto(`${base}/dashboard/spaces/${spaceId}`);
	await admin.getByText(target.name).first().waitFor();
	const spaceHtml = (await space?.text()) ?? "";
	await admin.screenshot({ path: `${shots}/8-admin-space.png` });
	for (const name of personal) {
		assert(!spaceHtml.includes(name), `${name} is not sent to the admin`);
		assert.equal(await admin.getByText(name).count(), 0);
	}

	const hidden = caps.find((cap) => personal.includes(cap.name));
	assert(hidden);
	const link = await admin.goto(`${base}/s/${hidden.id}`);
	assert.equal(link?.status(), 200, "the public link still opens");
	const linkHtml = (await link?.text()) ?? "";
	assert(linkHtml.includes(hidden.name));
	assert(
		!/personal\\*"\s*:\s*true/.test(linkHtml),
		"the mark is not sent to other viewers",
	);
	assert.equal(
		await admin.getByRole("button", { name: /^Personal:/ }).count(),
		0,
	);
	await admin.getByRole("link", { name: "Source code" }).waitFor();
	await admin.screenshot({ path: `${shots}/9-admin-link.png`, fullPage: true });
	const seen = caps.filter((cap) => !personal.includes(cap.name));
	const everyone = await admin.goto(`${base}/dashboard/everyone`);
	assert.equal(everyone?.status(), 200);
	await admin.getByText("2 Caps", { exact: true }).waitFor();
	for (const cap of seen) await admin.getByText(cap.name).first().waitFor();
	const everyoneHtml = (await everyone?.text()) ?? "";
	for (const cap of caps.filter((cap) => personal.includes(cap.name)))
		assert(!everyoneHtml.includes(cap.id) && !everyoneHtml.includes(cap.name));
	await admin.screenshot({ path: `${shots}/10-everyone.png` });
	await admin.getByRole("link", { name: "Everyone's Caps" }).waitFor();

	await admin.getByLabel("Search titles and summaries").fill("topic2");
	await admin.getByLabel("Member").selectOption(people.owner.id);
	await admin.getByRole("button", { name: "Search", exact: true }).click();
	await admin.getByText("1 Cap", { exact: true }).waitFor();
	await admin.screenshot({ path: `${shots}/11-everyone-search.png` });

	const privateCap = caps[0];
	assert(privateCap);
	await admin.goto(`${base}/s/${privateCap.id}`);
	await admin
		.getByText(privateCap.name)
		.filter({ visible: true })
		.first()
		.waitFor();
	await admin.screenshot({ path: `${shots}/12-admin-private.png` });

	await admin.goto(`${base}/dashboard/caps`);
	await admin.getByText("My Caps").filter({ visible: true }).first().waitFor();
	await admin.waitForTimeout(1_000);
	await admin.keyboard.press("Control+K");
	await admin.getByRole("dialog").waitFor();
	await admin.keyboard.type("Test recording", { delay: 30 });
	const found = admin.getByRole("dialog");
	for (const cap of seen) await found.getByText(cap.name).first().waitFor();
	for (const name of personal)
		assert.equal(await found.getByText(name).count(), 0);
	await admin.screenshot({ path: `${shots}/14-search-box.png` });

	const denied = await owner.goto(`${base}/dashboard/everyone`);
	assert.equal(await owner.getByText("Everyone's Caps").count(), 0);
	assert(!((await denied?.text()) ?? "").includes("Search titles"));

	const adminPhone = await signIn(people.admin, {
		viewport: { width: 390, height: 844 },
	});
	await adminPhone.goto(`${base}/dashboard/everyone`);
	await adminPhone.getByText("2 Caps", { exact: true }).waitFor();
	await adminPhone.screenshot({ path: `${shots}/13-everyone-phone.png` });
	console.log("Personal and Everyone's Caps work in the browser");
} catch (error) {
	failed = error;
	await owner.screenshot({ path: `${shots}/failed.png` });
} finally {
	await browser.close();
}
if (failed) throw failed;
