import { expect, test } from "@playwright/test";

// Full flow on a fresh account: team, staff, demand, schedule, auto-fill, manual edit, publish.
test("build and publish a roster", async ({ page }) => {
  const email = `e2e-${Date.now()}@example.com`;
  await page.goto("/");
  await page.getByRole("button", { name: "New here? Create an account" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("E2E Manager");
  await page.getByLabel("Password").fill("e2e-password-1");
  await page.getByRole("button", { name: "Sign up" }).click();

  await page.getByLabel("New team").fill("Corner Café");
  await page.getByRole("button", { name: "Create team" }).click();
  await expect(page.getByRole("heading", { name: /Corner Café/ })).toBeVisible();

  // Four staff with the General skill (pre-checked), one of them also a supervisor.
  for (const [name, sup] of [["Alba", true], ["Bo", false], ["Cai", false], ["Dee", true]] as const) {
    await page.getByRole("button", { name: "Add employee" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    if (sup) await page.getByLabel("Supervisor").check();
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByRole("button", { name, exact: true })).toBeVisible();
  }

  // Demand: weekdays 08-16 one General, 12-20 one Supervisor.
  await page.getByRole("link", { name: "Demand" }).click();
  await page.getByLabel("From").fill("08:00");
  await page.getByLabel("To").fill("16:00");
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(".chip.block")).toHaveCount(5);
  await page.getByLabel("From").fill("12:00");
  await page.getByLabel("To").fill("20:00");
  await page.getByLabel("Skill").selectOption({ label: "Supervisor" });
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.locator(".chip.block")).toHaveCount(10);

  // A one-week schedule starting on a Monday.
  await page.getByRole("link", { name: "Schedules" }).click();
  await page.getByLabel("Name").fill("Week one");
  await page.getByLabel("Start").fill("2027-03-01");
  await page.getByLabel("Days").fill("7");
  await page.getByRole("button", { name: "New schedule" }).click();
  await expect(page.locator(".stat").nth(1)).toHaveText("10 open");

  await page.getByRole("button", { name: "Auto-fill" }).click();
  await expect(page.locator("p.ok")).toContainText("→ 0 open");
  await expect(page.locator(".stat").first()).toHaveText("0 rule breaks");

  // Open a shift, remove its person, and see the candidates with their score impact.
  await page.locator(".cell:not(.open) .shift").first().click();
  await page.locator(".shift-panel").getByRole("button", { name: "Remove" }).click();
  await expect(page.locator(".stat").nth(1)).toHaveText("1 open");
  await page.locator(".shift-panel").getByRole("button", { name: "Assign" }).first().click();
  await expect(page.locator(".stat").nth(1)).toHaveText("0 open");
  await expect(page.locator(".shift-panel")).toContainText("🔒");

  await page.getByRole("button", { name: "Publish" }).click();
  await expect(page.locator(".badge.published")).toBeVisible();
  await expect(page.getByRole("button", { name: "Auto-fill" })).toHaveCount(0);
});
