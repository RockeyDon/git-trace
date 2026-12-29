import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.routeWebSocket('**', socket => socket.close());
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
});

const calls = (page: Page, command: string) => page.evaluate(command => window.__demoCalls.filter(call => call.command === command), command);

async function workspace(page: Page) {
  await page.goto('/?theme=light');
  await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
}

test('历史不再显示更多操作，查找按钮再次点击即关闭', async ({ page }) => {
  await workspace(page);
  await expect(page.getByRole('button', { name: '更多历史操作', exact: true })).toHaveCount(0);
  const trigger = page.getByRole('button', { name: '查找提交', exact: true });
  await trigger.click();
  const search = page.getByRole('searchbox', { name: '查找提交', exact: true });
  await expect(search).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByRole('button', { name: '关闭查找提交', exact: true })).toHaveCount(0);
  await trigger.click();
  await expect(search).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await page.keyboard.press('Meta+f');
  await expect(search).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(search).toHaveCount(0);
  await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeFocused();
});

test('分支范围与远程显示收进历史筛选菜单并从按钮连续操作', async ({ page }) => {
  await workspace(page);
  await expect(page.getByRole('button', { name: '全部分支', exact: true })).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: '显示远程分支', exact: true })).toHaveCount(0);
  const trigger = page.getByRole('button', { name: '历史筛选', exact: true });
  await trigger.click();
  const menu = page.getByRole('menu', { name: '历史筛选', exact: true });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: '✓ 全部分支', exact: true })).toBeVisible();
  await trigger.click();
  await expect(menu).toHaveCount(0);
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toBeFocused();
  await trigger.click();
  await menu.getByRole('menuitem', { name: '当前分支', exact: true }).click();
  await expect.poll(async () => (await calls(page, 'load_history')).at(-1)?.args.filter).toEqual({ scope: 'current', showRemotes: true });
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await expect(trigger).toHaveAttribute('data-filtered', 'true');
  await trigger.click();
  await page.getByRole('menuitem', { name: /显示远程分支/ }).click();
  await expect.poll(async () => (await calls(page, 'load_history')).at(-1)?.args.filter).toEqual({ scope: 'current', showRemotes: false });
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(page.getByRole('menuitem', { name: '✓ 当前分支', exact: true })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: '显示远程分支', exact: true })).toBeVisible();
});

test('当前分支推送与拉取排在获取左侧并打开对应确认表单', async ({ page }) => {
  await workspace(page);
  const push = page.getByRole('button', { name: '推送当前分支', exact: true });
  const pull = page.getByRole('button', { name: '拉取当前分支', exact: true });
  const fetch = page.getByRole('button', { name: '获取远程更新', exact: true });
  await expect(push).toBeEnabled();
  const boxes = await Promise.all([push.boundingBox(), pull.boundingBox(), fetch.boundingBox()]);
  expect(boxes.every(Boolean)).toBe(true);
  expect(boxes[0]!.x).toBeLessThan(boxes[1]!.x);
  expect(boxes[1]!.x).toBeLessThan(boxes[2]!.x);
  await push.click();
  await expect(page.getByRole('dialog', { name: '推送', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await pull.click();
  await expect(page.getByRole('dialog', { name: '拉取', exact: true })).toBeVisible();
});
