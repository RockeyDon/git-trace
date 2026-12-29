import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
});

test('文件状态查找按钮展开后再次点击收起，布局菜单已删除', async ({ page }) => {
  await page.goto('/?theme=light');
  await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  await expect(page.getByRole('button', { name: '文件状态布局', exact: true })).toHaveCount(0);
  const searchTrigger = page.getByRole('button', { name: '查找变更文件', exact: true });
  await expect(searchTrigger).toHaveAttribute('aria-expanded', 'false');
  await searchTrigger.click();
  const search = page.getByRole('searchbox', { name: '查找变更文件', exact: true });
  await expect(search).toBeFocused();
  await expect(searchTrigger).toHaveAttribute('aria-expanded', 'true');
  await search.fill('README');
  await searchTrigger.click();
  await expect(search).toHaveCount(0);
  await expect(searchTrigger).toHaveAttribute('aria-expanded', 'false');
  await searchTrigger.click();
  await expect(page.getByRole('searchbox', { name: '查找变更文件', exact: true })).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
});

test('历史筛选菜单从文字拖到域外保持打开，普通点外仍关闭', async ({ page }) => {
  await page.goto('/?theme=light');
  await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '历史筛选', exact: true }).click();
  const menu = page.getByRole('menu', { name: '历史筛选', exact: true });
  const label = menu.getByRole('menuitem', { name: '✓ 全部分支', exact: true }).locator('span').first();
  const bounds = await label.boundingBox();
  if (!bounds) throw new Error('历史筛选菜单文字不可见');
  await page.mouse.move(bounds.x + bounds.width - 4, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, bounds.y + bounds.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(menu).toBeVisible();
  await page.mouse.click(10, 10);
  await expect(menu).toHaveCount(0);
});

test('主题模式长按展开后保持展开，再次点击按钮收起', async ({ page }) => {
  await page.goto('/?theme=light');
  await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
  const trigger = page.getByRole('button', { name: '切换到暗色主题', exact: true });
  const menu = page.getByRole('menu', { name: '主题模式', exact: true });
  const bounds = await trigger.boundingBox();
  if (!bounds) throw new Error('主题按钮不可见');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.down();
  await expect(menu).toBeVisible();
  await page.mouse.up();
  await expect(menu).toBeVisible();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await trigger.click();
  await expect(menu).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.focus();
  await page.keyboard.press('ArrowDown');
  await expect(menu).toBeVisible();
  await trigger.click();
  await expect(menu).toHaveCount(0);
});
