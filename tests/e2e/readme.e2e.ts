import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const screenshots = fileURLToPath(new URL('../../docs/screenshots/', import.meta.url));
const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

test.beforeEach(async ({ page }) => {
  await mkdir(screenshots, { recursive: true });
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
});

async function screenshot(page: Page, name: string) {
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.mouse.move(0, 0);
  await expect(page.getByRole('tooltip')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: `${screenshots}${name}.png`, animations: 'disabled', caret: 'hide' });
}

test('项目库展示文件夹与独立 worktree', async ({ page }) => {
  await page.setViewportSize({ width: 1120, height: 540 });
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await expect(page.getByText('worktree · feature/identity', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '日常工具', exact: true }).dblclick();
  await expect(page.getByRole('navigation', { name: '当前位置' })).toContainText('日常工具');
  await page.getByRole('button', { name: '上一级', exact: true }).click();
  await expect(page.getByRole('button', { name: '日常工具', exact: true })).toBeVisible();
  await screenshot(page, 'project-library');
});

test('工作台展示提交图、差异与保留的终端', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/?theme=dark');
  await page.getByRole('button', { name: '本地分支', exact: true }).click();
  await page.getByRole('button', { name: '远程分支', exact: true }).click();
  await page.getByRole('button', { name: '标签', exact: true }).click();
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  await expect(page.getByRole('region', { name: '差异', exact: true })).toContainText('IdentityBadge');
  await screenshot(page, 'history-dark');

  await page.getByRole('button', { name: '侧栏', exact: true }).click();
  await page.getByRole('button', { name: '命令', exact: true }).click();
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('git status --short');
  await page.getByRole('button', { name: '命令', exact: true }).click();
  await page.getByRole('button', { name: '命令', exact: true }).click();
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('git status --short');
  await page.getByRole('heading', { name: '提交历史', exact: true }).click();
  await screenshot(page, 'terminal');
  expect(errors).toEqual([]);
});

test('提交区在亮色主题下呈现分组文件与身份', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/?theme=light');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  await page.getByRole('button', { name: '提交历史', exact: true }).click();
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  await expect(page.getByRole('region', { name: '已暂存差异：src/identity/identity-badge.tsx' })).toContainText('IdentityBadge');
  await expect(page.getByRole('region', { name: '创建提交', exact: true })).toContainText('RockeyDon');
  await page.getByRole('textbox', { name: '提交说明', exact: true }).fill('提交前显示当前身份\n\n在提交区展示姓名与邮箱，方便核对。');
  await expect(page.getByRole('button', { name: '提交', exact: true })).toBeEnabled();
  await page.getByRole('heading', { name: '文件状态', exact: true }).click();
  await screenshot(page, 'commit-identity');
});
