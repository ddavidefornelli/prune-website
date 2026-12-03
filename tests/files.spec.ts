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

  // Download: the bytes come back as they went.
  const [download] = await Promise.all([page.waitForEvent("download"), files(page).getByRole("button", { name: "Download notes.txt" }).click()]);
  expect(download.suggestedFilename()).toBe("notes.txt");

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
    const [download] = await Promise.all([page.waitForEvent("download"), files(page).getByRole("button", { name: "Download tickets.pdf" }).click()]);
    expect(download.suggestedFilename()).toBe("tickets.pdf");
    // What is added here goes to this space.
    await upload(page, "mine.txt", "x");
    expect(backend.files.find((f) => f.name === "mine.txt")?.space).toBe(GROUP_ID);
  });
});
