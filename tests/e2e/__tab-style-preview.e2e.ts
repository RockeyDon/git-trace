import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));
const names = ['GitTrace', 'GitTrace · 身份优化'];

test('深浅主题的标签层次、悬停和键盘关闭入口', async ({ page }) => {
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
  for (const theme of ['light', 'dark']) {
    await page.goto(`/?view=library&theme=${theme}`);
    for (const name of names) {
      await page.getByRole('tab', { name: '项目库', exact: true }).click();
      const library = page.locator('.project-view:not([hidden])');
      await expect(library.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
      await library.getByText(name, { exact: true }).dblclick();
      await expect(page.getByRole('tab').filter({ has: page.getByText(name, { exact: true }) })).toHaveAttribute('aria-selected', 'true');
    }
    await page.mouse.move(1200, 400);
    const first = page.getByRole('button', { name: `关闭 ${names[0]}`, exact: true });
    const second = page.getByRole('button', { name: `关闭 ${names[1]}`, exact: true });
    await expect(second).toHaveCSS('opacity', '1');
    await expect(first).toHaveCSS('opacity', '0');
    await page.getByRole('tab').filter({ has: page.getByText(names[0], { exact: true }) }).hover();
    await expect(first).toHaveCSS('opacity', '1');
    await page.mouse.move(1200, 400);
    await first.focus();
    await expect(first).toBeFocused();
    await expect(first).toHaveCSS('opacity', '1');
    const active = page.locator('.project-tab-item.is-active');
    const workspace = page.locator('.project-view:not([hidden]) .dock-shell');
    await expect(active).toHaveCSS('background-color', await workspace.evaluate(element => getComputedStyle(element).backgroundColor));
    await page.getByRole('tab', { name: '项目库', exact: true }).click();
    const toolbar = page.locator('.project-view:not([hidden]) .project-browser-toolbar');
    await expect(page.locator('.project-tab-library-item')).toHaveCSS('background-color', await toolbar.evaluate(el => getComputedStyle(el).backgroundColor));
  }
});

test('窄窗口多标签滚动、固定项目库和关闭命中', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.setViewportSize({ width: 720, height: 480 });
  await page.route('**/src/main.tsx', route => route.fulfill({
    contentType: 'application/javascript', body: "import '/src/app/__tab-style-preview.tsx';",
  }));
  await page.goto('/');
  const library = page.getByRole('tab', { name: '项目库', exact: true });
  const last = page.locator('#project-tab-p11');
  await expect.poll(async () => ({ tabs: await last.count(), errors })).toEqual({ tabs: 1, errors: [] });
  await expect(last).toHaveAttribute('aria-selected', 'true');
  const libraryBox = await library.boundingBox();
  expect(libraryBox!.x).toBe(10);
  await last.focus();
  await page.keyboard.press('Home');
  await expect(library).toBeFocused();
  await page.keyboard.press('ArrowRight');
  const first = page.locator('#project-tab-p0');
  await expect(first).toBeFocused();
  await expect.poll(async () => (await first.boundingBox())!.x).toBeGreaterThanOrEqual(libraryBox!.x + libraryBox!.width);
  await page.keyboard.press('End');
  await expect(last).toBeFocused();
  await expect.poll(async () => (await last.boundingBox())!.x).toBeGreaterThanOrEqual(libraryBox!.x + libraryBox!.width);
  expect((await library.boundingBox())!.x).toBe(10);
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('#project-tab-p10')).toBeFocused();
  await page.getByRole('button', { name: '关闭 Project 10 long project name', exact: true }).click();
  await expect(page.locator('#project-tab-p10')).toHaveCount(0);
  await expect(library).toBeVisible();
});
