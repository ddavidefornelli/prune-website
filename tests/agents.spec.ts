import { test, expect, addTask, openList, openMenu, AGENT_CLIENT, ACCOUNT_ID, GUEST_ID } from "./helpers/browser";

type Page = import("@playwright/test").Page;
const sheet = (page: Page) => page.getByRole("dialog", { name: "AI agents" });
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";

/** The app's own callback page: blank here, so prune does not read its code. */
test.beforeEach(async ({ page }) => {
  await page.route("**/callback?*", (route) => route.fulfill({ contentType: "text/html", body: "<p>back in the app</p>" }));
});

async function openAgents(page: Page) {
  await openMenu(page);
  await page.getByRole("dialog", { name: "Menu" }).getByRole("button", { name: "AI agents" }).click();
  await expect(sheet(page).getByRole("heading", { name: "AI agents" })).toBeVisible();
}

/** The address an AI app opens to ask for access. */
const connectUrl = (extra: Record<string, string> = {}) =>
  `/connect?${new URLSearchParams({ response_type: "code", client_id: AGENT_CLIENT.id, redirect_uri: AGENT_CLIENT.redirect, code_challenge: CHALLENGE, code_challenge_method: "S256", state: "xyz", ...extra })}`;

test("the sheet gives one address, and a button or one step for each app", async ({ page }) => {
  await openList(page);
  await openAgents(page);
  await expect(sheet(page).getByRole("textbox", { name: "Address" })).toHaveValue("https://www.prune.win/mcp");
  await expect(sheet(page).getByText("Settings → Connectors → Add custom connector. Paste the address.")).toBeVisible();

  await sheet(page).getByRole("tab", { name: "Cursor" }).click();
  const cursor = await sheet(page).getByRole("link", { name: "Add to Cursor" }).getAttribute("href");
  const config = new URL(cursor!).searchParams.get("config")!;
  expect(JSON.parse(Buffer.from(config, "base64").toString())).toEqual({ url: "https://www.prune.win/mcp" });

  await sheet(page).getByRole("tab", { name: "Claude Code" }).click();
  await expect(sheet(page).getByRole("textbox", { name: "Command" })).toHaveValue("claude mcp add --transport http prune https://www.prune.win/mcp");
});

test("Allow on /connect sends the app back with a code", async ({ page, backend }) => {
  await openList(page);
  await addTask(page, "Book flights");
  await page.goto(connectUrl());
  await expect(page.getByRole("heading", { name: "Connect Claude" })).toBeVisible();
  await expect(page.getByText("Claude will see and manage the tasks in all your spaces.")).toBeVisible();
  await page.getByRole("button", { name: "Allow" }).click();
  await page.waitForURL(/\/callback\?/);
  const back = new URL(page.url());
  expect([back.searchParams.get("code"), back.searchParams.get("state")]).toEqual(["prunecode_1", "xyz"]);
  expect(backend.agentCodes).toEqual([{ owner: GUEST_ID, challenge: CHALLENGE }]);
});

test("Cancel tells the app no; a broken request goes nowhere", async ({ page, backend }) => {
  await openList(page);
  await addTask(page, "Book flights");
  await page.goto(connectUrl());
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.waitForURL(/\/callback\?/);
  expect(new URL(page.url()).searchParams.get("error")).toBe("access_denied");

  await page.goto(connectUrl({ redirect_uri: "https://evil.example/cb" }));
  await expect(page.getByRole("heading", { name: "Can't connect" })).toBeVisible();
  await page.goto(connectUrl({ code_challenge_method: "plain" }));
  await expect(page.getByRole("heading", { name: "Can't connect" })).toBeVisible();
  expect(backend.agentCodes).toEqual([]);
});

test.describe("someone new", () => {
  test.use({ visitor: "new" });

  test("Allow starts a list for the app, accepting the terms", async ({ page, backend }) => {
    await page.goto(connectUrl());
    await expect(page.getByRole("heading", { name: "Connect to prune" })).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL(/\/callback\?/);
    expect(backend.guests).toHaveLength(1);
    expect(backend.agentCodes).toHaveLength(1);
  });

  test("or signs in to use the list from another device", async ({ page, backend }) => {
    await page.goto(connectUrl());
    await page.getByRole("button", { name: "Use the list from my other device" }).click();
    await expect(page.getByRole("button", { name: "Continue with Google" })).toBeVisible();
    await page.getByRole("textbox", { name: "Email" }).fill("me@example.test");
    await page.getByRole("button", { name: "Send code" }).click();
    await page.getByRole("textbox", { name: "Code" }).fill("123456");
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page.getByRole("heading", { name: "Connect Claude" })).toBeVisible();
    await page.getByRole("button", { name: "Allow" }).click();
    await page.waitForURL(/\/callback\?/);
    expect(backend.agentCodes.map((c) => c.owner)).toEqual([ACCOUNT_ID]);
  });
});

test("an app without sign-in gets a key, shown once, that can be removed", async ({ page, backend }) => {
  await openList(page);
  await addTask(page, "Book flights");
  await openAgents(page);
  await sheet(page).getByRole("button", { name: "Another app? Use a key" }).click();
  await sheet(page).getByRole("textbox", { name: "App name" }).fill("n8n");
  await sheet(page).getByRole("button", { name: "Make key" }).click();
  await expect(sheet(page).getByRole("heading", { name: "n8n" })).toBeVisible();
  const { key, owner } = backend.agents[0]!;
  expect(owner).toBe(GUEST_ID);
  await expect(sheet(page).getByRole("textbox", { name: "Key" })).toHaveValue(key);
  await sheet(page).getByRole("button", { name: "Done" }).click();
  const list = sheet(page).getByRole("list", { name: "Connected" });
  await expect(list.getByRole("listitem")).toHaveText(["n8nNot used yetRemove"]);
  await expect(sheet(page).getByText(key)).toHaveCount(0);
  await sheet(page).getByRole("button", { name: "Remove n8n" }).click();
  await expect(list).toHaveCount(0);
  expect(backend.agents).toHaveLength(0);
});
