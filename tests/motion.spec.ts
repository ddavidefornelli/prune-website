import { test, expect, openList, addTask } from "./helpers/browser";

type Page = import("@playwright/test").Page;

/** Every animation the page starts from now on: which element, from where. */
async function watchAnimations(page: Page) {
  await page.evaluate(() => {
    const seen: string[][] = [];
    (window as unknown as { seen: string[][] }).seen = seen;
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (keyframes, options) {
      const first = (keyframes as Keyframe[])[0];
      seen.push([this.tagName, String(first.transform ?? ""), String(first.opacity ?? "")]);
      return animate.call(this, keyframes, options);
    };
  });
}
const animations = (page: Page) => page.evaluate(() => (window as unknown as { seen: string[][] }).seen);

test("a new task fades in while the rest of the list and the sections below slide down", async ({ page }) => {
  await openList(page);
  await addTask(page, "First");
  await watchAnimations(page);
  await addTask(page, "Second");
  await expect.poll(() => animations(page)).toEqual(
    expect.arrayContaining([
      ["LI", "translateY(-6px)", "0"],
      ["LI", expect.stringMatching(/^translateY\(-\d+(\.\d+)?px\)$/), ""],
      ["SECTION", expect.stringMatching(/^translateY\(-\d+(\.\d+)?px\)$/), ""],
    ]),
  );
});

test.describe("with reduced motion", () => {
  test.use({ reducedMotion: "reduce" });

  test("the list changes without moving", async ({ page }) => {
    await openList(page);
    await addTask(page, "First");
    await watchAnimations(page);
    await addTask(page, "Second");
    await expect(page.getByRole("checkbox", { name: "Second" })).toBeVisible();
    expect(await animations(page)).toEqual([]);
  });
});
