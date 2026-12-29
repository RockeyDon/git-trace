import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

test.beforeEach(async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
});

async function countCalls(page: Page, command: string) {
  return page.evaluate(command => window.__demoCalls.filter(call => call.command === command).length, command);
}

test('虚拟差异键盘扩展选区、跨屏全选复制与清除', async ({ page }) => {
  await page.goto('/?theme=dark&stress=1');
  const diff = page.locator('[aria-label="统一差异内容"][tabindex="0"]');
  await expect(diff).toContainText('line-000');
  await diff.focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Meta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toContain('line-000');
  await page.keyboard.press('Shift+PageDown');
  await page.keyboard.press('Meta+c');
  await expect.poll(async () => (await page.evaluate(() => navigator.clipboard.readText())).split('\n').length).toBeGreaterThan(5);
  await page.keyboard.press('Meta+a');
  await page.keyboard.press('Meta+c');
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain('line-000');
  expect(copied).toContain('line-299');
  expect(copied.split('\n')).toHaveLength(300);
  expect(await diff.locator('[data-diff-row]').count()).toBeLessThan(100);
  await page.keyboard.press('Escape');
  await page.evaluate(() => navigator.clipboard.writeText('selection-cleared'));
  await page.keyboard.press('Meta+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('selection-cleared');
  await expect(diff).toBeFocused();
});

test('身份菜单逐层 Escape 与修饰键及输入法隔离', async ({ page }) => {
  await page.goto('/?theme=light');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  await page.keyboard.press('Meta+Shift+i');
  const menu = page.getByRole('menu', { name: '提交身份', exact: true });
  const account = menu.getByRole('menuitemradio');
  await expect(menu).toBeVisible();
  await expect(account).toBeFocused();
  await page.keyboard.press('Meta+Enter');
  await page.keyboard.press('Shift+Enter');
  await page.keyboard.press('Alt+Enter');
  await account.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', isComposing: true, keyCode: 229 });
  expect(await countCalls(page, 'identity_select')).toBe(0);
  await menu.getByRole('menuitem', { name: '添加身份', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: '提交身份' }).getByRole('textbox', { name: '名称' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeVisible();
  await menu.getByRole('menuitem', { name: '管理身份', exact: true }).focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: '提交身份' });
  await dialog.getByRole('button', { name: '删除', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('button', { name: '确认删除', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog.getByRole('button', { name: '确认删除', exact: true })).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '删除', exact: true })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '切换身份', exact: true })).toBeFocused();
});

test('引用浮层阻断后台快捷键与历史鼠标菜单取消回源', async ({ page }) => {
  await page.goto('/?theme=dark');
  const grid = page.getByRole('grid', { name: '提交历史' });
  await expect(grid).toBeVisible();
  const badge = page.getByRole('button', { name: '查看引用 refs/heads/main', exact: true });
  await badge.click();
  const overlay = page.locator('.ref-overflow-panel');
  await expect(overlay).toBeFocused();
  await page.keyboard.press('Meta+2');
  await page.keyboard.press('Meta+Shift+f');
  await expect(overlay).toBeFocused();
  await expect(page.locator('.project-view:not([hidden]) [id$="dock-file-status"]')).toHaveAttribute('data-closed', 'true');
  expect(await countCalls(page, 'execute_operation')).toBe(0);
  await page.keyboard.press('Escape');
  await expect(badge).toBeFocused();
  await grid.focus();
  await grid.dispatchEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 0, clientY: 0 });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(grid).toBeFocused();
  await grid.locator('[role="row"][aria-selected="true"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: '创建标签', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '创建标签', exact: true });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(grid).toBeFocused();
});

test('普通表单 Command Enter 提交且危险确认需要明确按钮', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await page.locator('[data-entry-id="folder-0"]').focus();
  await page.keyboard.press('Meta+Shift+n');
  const name = page.getByRole('textbox', { name: '名称', exact: true });
  await expect(name).toBeFocused();
  await page.keyboard.type('快捷键表单');
  await page.keyboard.press('Meta+Enter');
  await expect.poll(() => countCalls(page, 'library_create_folder')).toBe(1);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.keyboard.press('Meta+Backspace');
  const removal = page.getByRole('dialog', { name: '移除文件夹', exact: true });
  await expect(removal.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await page.keyboard.press('Meta+Enter');
  await page.keyboard.press('Enter');
  expect(await countCalls(page, 'library_delete')).toBe(0);
  await page.keyboard.press('Escape');
  await expect(removal).toHaveCount(0);

  await page.goto('/?theme=dark');
  const grid = page.getByRole('grid', { name: '提交历史' });
  await expect(grid).toBeVisible();
  await grid.focus();
  await page.keyboard.press('Control+Enter');
  await page.getByRole('menuitem', { name: '重置到此提交', exact: true }).click();
  const reset = page.getByRole('dialog', { name: '重置到此提交', exact: true });
  await expect(reset.getByRole('button', { name: '取消', exact: true })).toBeFocused();
  await reset.getByRole('textbox', { name: '要重置的当前分支', exact: true }).focus();
  await page.keyboard.press('Meta+Enter');
  await page.keyboard.press('Enter');
  expect(await countCalls(page, 'execute_operation')).toBe(0);
  await expect(reset).toBeVisible();
});

test('历史刷新完成恢复网格键盘焦点', async ({ page }) => {
  await page.goto('/?theme=dark');
  const grid = page.getByRole('grid', { name: '提交历史' });
  await expect(grid).toBeVisible();
  await page.keyboard.press('Meta+Shift+3');
  await expect(grid).toBeFocused();
  const previousLoads = await countCalls(page, 'load_history');
  await page.keyboard.press('Meta+r');
  await expect.poll(() => countCalls(page, 'load_history')).toBeGreaterThan(previousLoads);
  await expect(grid).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(grid.locator('[aria-selected="true"]')).toContainText('提交前显示当前身份');
});

test('历史引用滚出虚拟视口仍保留焦点并保持行间距', async ({ page }) => {
  await page.goto('/?theme=dark&stress=1');
  const grid = page.getByRole('grid', { name: '提交历史' });
  const badge = page.getByRole('button', { name: '查看引用 refs/heads/main', exact: true });
  await expect(badge).toBeVisible();
  await badge.focus();
  await grid.evaluate(element => { element.scrollTop = 650; });
  await expect.poll(() => grid.evaluate(element => element.scrollTop)).toBeGreaterThan(300);
  await expect(badge).toHaveCount(1);
  await expect(badge).toBeFocused();
  await expect.poll(() => badge.evaluate(element => {
    const root = element.closest('[role="grid"]')!;
    return element.getBoundingClientRect().bottom < root.getBoundingClientRect().top;
  })).toBe(true);
  const rows = await grid.locator('[data-commit-index]').evaluateAll(elements => elements.map(element => ({
    index: Number((element as HTMLElement).dataset.commitIndex), top: element.getBoundingClientRect().top,
  })));
  expect(rows.length).toBeGreaterThan(2);
  for (let index = 1; index < rows.length; index++) {
    expect(rows[index].top - rows[index - 1].top).toBeCloseTo((rows[index].index - rows[index - 1].index) * 30, 1);
  }
  await page.keyboard.press('Meta+Shift+3');
  await expect(grid).toBeFocused();
});

test('引用与历史文件复制作用于当前焦点条目', async ({ page }) => {
  await page.goto('/?theme=dark');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  const local = page.getByRole('region', { name: '本地分支', exact: true });
  await local.getByRole('button', { name: '本地分支', exact: true }).click();
  await local.getByRole('treeitem', { name: 'main', exact: true }).focus();
  await page.keyboard.press('Meta+Shift+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('refs/heads/main');
  await local.getByRole('treeitem', { name: 'feature', exact: true }).focus();
  await page.keyboard.press('Meta+Shift+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('refs/heads/main');
  const file = page.locator('button[data-file-index="0"]');
  await file.focus();
  await page.keyboard.press('Meta+Shift+c');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('src/identity/identity-badge.tsx');
});

test('文件状态延迟加载与重新展开时保留显式提交编辑焦点', async ({ page }) => {
  await page.goto('/?theme=dark&slowStatus=1');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  const composer = page.getByRole('textbox', { name: '提交说明', exact: true });
  await page.keyboard.press('Meta+Shift+m');
  await expect(composer).toBeFocused();
  await expect(page.locator('button[data-status-part="file"]').first()).toBeVisible();
  await expect(composer).toBeFocused();
  await page.keyboard.press('Meta+Shift+2');
  await expect(page.locator('button[data-status-part="file"]:focus')).toHaveCount(1);
  await page.keyboard.press('Meta+2');
  await expect(composer).toHaveCount(0);
  await page.keyboard.press('Meta+Shift+m');
  await expect(composer).toBeFocused();
  await expect(page.locator('button[data-status-part="file"]').first()).toBeVisible();
  await expect(composer).toBeFocused();
});
