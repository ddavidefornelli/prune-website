import { Buffer } from "node:buffer";
import { test, expect, addTask, openList, ACCOUNT_ID, GROUP_ID, GUEST_ID, TOKEN, cloudTask } from "./helpers/browser";

type Page = import("@playwright/test").Page;
const files = (page: Page) => page.getByRole("region", { name: "Files" });
const row = (page: Page, name: string) => files(page).getByRole("listitem").filter({ hasText: name });

async function upload(page: Page, name: string, text: string) {
  await files(page).locator('input[type="file"]').setInputFiles({ name, mimeType: "text/plain", buffer: Buffer.from(text) });
  await expect(row(page, name)).toContainText(`${text.length} B`);
}

test("a guest makes folders, uploads, renames, moves, downloads and deletes files", async ({ page, backend }) => {
  await openList(page);
  await expect(files(page).getByText("No files yet")).toBeVisible();

  await files(page).getByRole("button", { name: "New folder" }).click();
  await files(page).getByRole("textbox", { name: "Folder name" }).fill("Docs");
  await files(page).getByRole("textbox", { name: "Folder name" }).press("Enter");
  await files(page).getByRole("button", { name: /^Docs/ }).click();
  await expect(files(page).getByRole("navigation", { name: "Folders" })).toContainText("Files/Docs");
  await expect(files(page).getByText("Empty folder")).toBeVisible();

  await upload(page, "notes.txt", "hello world");
  expect(backend.files).toHaveLength(1);
  expect(backend.files[0]).toMatchObject({ space: GUEST_ID, name: "notes.txt", folder: backend.folders[0].id });

  // Opening shows the text; Download saves the bytes as they went.
  await files(page).getByRole("button", { name: "Open notes.txt" }).click();
  const preview = page.getByRole("dialog", { name: "notes.txt" });
  await expect(preview.locator("pre")).toHaveText("hello world");
  const [download] = await Promise.all([page.waitForEvent("download"), preview.getByRole("button", { name: "Download" }).click()]);
  expect(download.suggestedFilename()).toBe("notes.txt");
  await preview.getByRole("button", { name: "Close" }).click();

  // Rename and move to the top.
  await files(page).getByRole("button", { name: "More for notes.txt" }).click();
  const sheet = page.getByRole("dialog", { name: "notes.txt" });
  await sheet.getByRole("button", { name: "Rename" }).click();
  await sheet.getByRole("textbox", { name: "Name" }).fill("plan.txt");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(row(page, "plan.txt")).toBeVisible();
  await files(page).getByRole("button", { name: "More for plan.txt" }).click();
  await page.getByRole("dialog", { name: "plan.txt" }).getByRole("button", { name: "Move" }).click();
  await page.getByRole("dialog", { name: "plan.txt" }).getByRole("button", { name: "Files" }).click();
  await expect(files(page).getByText("Empty folder")).toBeVisible();
  await files(page).getByRole("button", { name: "Files", exact: true }).click();
  await expect(row(page, "plan.txt")).toBeVisible();

  // Deleting a folder takes what is in it, after asking.
  page.once("dialog", (dialog) => void dialog.accept());
  await files(page).getByRole("button", { name: "More for Docs" }).click();
  await page.getByRole("dialog", { name: "Docs" }).getByRole("button", { name: "Delete" }).click();
  await expect(files(page).getByRole("button", { name: /^Docs/ })).toHaveCount(0);
  page.once("dialog", (dialog) => void dialog.accept());
  await files(page).getByRole("button", { name: "More for plan.txt" }).click();
  await page.getByRole("dialog", { name: "plan.txt" }).getByRole("button", { name: "Delete" }).click();
  await expect(files(page).getByText("No files yet")).toBeVisible();
  expect(backend.files).toHaveLength(0);
});

test.describe("in a shared space", () => {
  test.use({ visitor: "account" });

  test("everyone in it sees and opens the same files", async ({ page, backend }) => {
    const other = "99999999-9999-4999-8999-999999999999";
    backend.groups.push({ id: GROUP_ID, name: "Trip", token: TOKEN, owner: other, members: [other, ACCOUNT_ID], tasks: [cloudTask("Book flights")] });
    backend.files.push({ space: GROUP_ID, id: "66666666-6666-4666-8666-666666666666", folder: null, name: "tickets.pdf", size: 4, type: "application/pdf", createdAt: Date.now(), by: other });
    backend.objects.set(`${GROUP_ID}/66666666-6666-4666-8666-666666666666`, Buffer.from("%PDF"));
    await openList(page);
    await addTask(page, "Mine");
    const sidebar = page.locator(".space-sidebar");
    if (await sidebar.isVisible()) await sidebar.getByRole("button", { name: "Trip" }).click();
    else {
      await page.locator(".space-button").click();
      await page.getByRole("dialog", { name: "Spaces" }).getByRole("button", { name: "Trip" }).click();
    }
    await expect(row(page, "tickets.pdf")).toContainText("4 B");
    await files(page).getByRole("button", { name: "Open tickets.pdf" }).click();
    const preview = page.getByRole("dialog", { name: "tickets.pdf" });
    const [download] = await Promise.all([page.waitForEvent("download"), preview.getByRole("button", { name: "Download" }).click()]);
    expect(download.suggestedFilename()).toBe("tickets.pdf");
    await preview.getByRole("button", { name: "Close" }).click();
    // What is added here goes to this space.
    await upload(page, "mine.txt", "x");
    expect(backend.files.find((f) => f.name === "mine.txt")?.space).toBe(GROUP_ID);
  });
});

test("images show in their row and open large; files without a preview say what they are", async ({ page, backend }) => {
  // A 1×1 PNG.
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  backend.files.push(
    { space: GUEST_ID, id: "77777777-7777-4777-8777-777777777777", folder: null, name: "dot.png", size: png.length, type: "image/png", createdAt: Date.now(), by: GUEST_ID },
    { space: GUEST_ID, id: "88888888-8888-4888-8888-888888888888", folder: null, name: "archive.zip", size: 3, type: "application/zip", createdAt: Date.now(), by: GUEST_ID },
  );
  backend.objects.set(`${GUEST_ID}/77777777-7777-4777-8777-777777777777`, png);
  backend.objects.set(`${GUEST_ID}/88888888-8888-4888-8888-888888888888`, Buffer.from("zip"));
  await openList(page);
  await addTask(page, "Mine");
  await expect(row(page, "dot.png").locator(".file-thumb img")).toHaveJSProperty("naturalWidth", 1);
  const downloads: string[] = [];
  page.on("request", (request) => { if (request.url().includes("/storage/v1/object/authenticated/")) downloads.push(request.url()); });
  await files(page).getByRole("button", { name: "Open dot.png" }).click();
  await expect(page.getByRole("dialog", { name: "dot.png" }).getByRole("img", { name: "dot.png" })).toHaveJSProperty("naturalWidth", 1);
  // The thumbnail's bytes are reused: opening fetched nothing again.
  expect(downloads).toEqual([]);
  await page.getByRole("dialog", { name: "dot.png" }).getByRole("button", { name: "Close" }).click();
  await files(page).getByRole("button", { name: "Open archive.zip" }).click();
  await expect(page.getByRole("dialog", { name: "archive.zip" })).toContainText("ZIP");
});
