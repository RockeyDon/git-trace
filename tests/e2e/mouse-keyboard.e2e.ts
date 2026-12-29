import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
});

async function mouseSelect(page: Page, row: Locator) {
  await row.scrollIntoViewIfNeeded();
  const bounds = await row.boundingBox();
  if (!bounds) throw new Error('文件行不可见');
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
}

async function expectStatusFile(page: Page, row: Locator, path: string) {
  await expect(row).toBeFocused();
  await expect(row).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.worktree-diff .diff-path')).toHaveText(path);
  const entryId = path === 'README.md' ? 'unstaged-0' : path === 'tests/identity.test.ts' ? 'unstaged-1'
    : path.startsWith('src/demo/file-') ? `stress-${Number(path.match(/file-(\d+)/)?.[1])}`
      : `staged-${['src/identity/identity-badge.tsx', 'src/identity/provider.tsx', 'src/styles/identity.css'].indexOf(path)}`;
  await expect.poll(() => page.evaluate(() => window.__demoCalls.filter(call => call.command === 'load_worktree_diff').at(-1)?.args.entryId)).toBe(entryId);
}

test('鼠标选择未暂存文件后上下键同步选中项和差异', async ({ page }) => {
  await page.goto('/?theme=light');
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  const rows = page.locator('[data-group="unstaged"] button[data-status-part="file"]');
  await expect(rows).toHaveCount(2);
  await mouseSelect(page, rows.nth(0));
  await expectStatusFile(page, rows.nth(0), 'README.md');
  await page.keyboard.press('ArrowDown');
  await expectStatusFile(page, rows.nth(1), 'tests/identity.test.ts');
  await page.keyboard.press('ArrowUp');
  await expectStatusFile(page, rows.nth(0), 'README.md');
});

test('鼠标选择已暂存文件后方向键翻页首末与跨分组同步选择', async ({ page }) => {
  await page.goto('/?theme=dark&stress=1');
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  const staged = page.locator('[data-group="staged"] button[data-status-part="file"]');
  await expect(staged).toHaveCount(3);
  await mouseSelect(page, staged.nth(1));
  await page.keyboard.press('ArrowDown');
  await expectStatusFile(page, staged.nth(2), 'src/styles/identity.css');
  await page.keyboard.press('ArrowDown');
  const readme = page.locator('[data-group="unstaged"] button[data-status-part="file"]').filter({ hasText: 'README.md' });
  await expectStatusFile(page, readme, 'README.md');
  await page.keyboard.press('End');
  await expectStatusFile(page, page.locator('button[data-status-part="file"]:focus'), 'src/demo/file-119.ts');
  await page.keyboard.press('PageUp');
  await expect(page.locator('button[data-status-part="file"]:focus')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Home');
  await expectStatusFile(page, staged.nth(0), 'src/identity/identity-badge.tsx');
});

test('鼠标选择历史变更文件后上下键继续浏览差异', async ({ page }) => {
  await page.goto('/?theme=light');
  const rows = page.locator('button[data-file-index]');
  await expect(rows).toHaveCount(4);
  await mouseSelect(page, rows.nth(1));
  await expect(rows.nth(1)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(2)).toBeFocused();
  await expect(rows.nth(2)).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.lower-panel .diff-path')).toHaveText('src/styles/identity.css');
  await page.keyboard.press('ArrowUp');
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
});

test('从终端点击文件接续方向导航，输入框的上下键保留文字编辑', async ({ page }) => {
  await page.goto('/?theme=light');
  await page.getByRole('button', { name: '提交历史', exact: true }).click();
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  await page.getByRole('button', { name: '命令', exact: true }).click();
  await expect(page.locator('.xterm-helper-textarea')).toBeFocused();
  const rows = page.locator('[data-group="unstaged"] button[data-status-part="file"]');
  await mouseSelect(page, rows.nth(0));
  await page.keyboard.press('ArrowDown');
  await expectStatusFile(page, rows.nth(1), 'tests/identity.test.ts');
  const composer = page.getByRole('textbox', { name: '提交说明', exact: true });
  await mouseSelect(page, composer);
  await page.keyboard.type('first\nsecond');
  await page.keyboard.press('ArrowUp');
  await expect(composer).toBeFocused();
  await expect(composer).toHaveValue('first\nsecond');
  await expect(rows.nth(1)).toHaveAttribute('aria-pressed', 'true');
});

test('鼠标点击暂存按钮后焦点跟随文件，方向键继续浏览且不额外写入', async ({ page }) => {
  await page.goto('/?theme=dark');
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  await mouseSelect(page, page.getByRole('button', { name: '暂存：README.md', exact: true }));
  const moved = page.locator('[data-group="staged"] button[data-status-part="file"]').filter({ hasText: 'README.md' });
  await expectStatusFile(page, moved, 'README.md');
  await page.keyboard.press('ArrowDown');
  const next = page.locator('[data-group="unstaged"] button[data-status-part="file"]');
  await expectStatusFile(page, next, 'tests/identity.test.ts');
  expect(await page.evaluate(() => window.__demoCalls.filter(call => call.command === 'set_file_staged').length)).toBe(1);
});

test('项目库鼠标选择后方向键从点击项继续移动', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  const selected = page.locator('[data-entry-id="folder-1"]');
  await mouseSelect(page, selected);
  await expect(selected).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-entry-id="folder-2"]')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(selected).toBeFocused();
});

test('分支树鼠标选择后方向键和操作菜单跟随焦点引用', async ({ page }) => {
  await page.goto('/?theme=dark');
  await page.getByRole('button', { name: '本地分支', exact: true }).click();
  const tree = page.getByRole('tree', { name: '本地分支', exact: true });
  const branch = tree.getByRole('treeitem', { name: 'main', exact: true });
  await mouseSelect(page, branch);
  await expect(branch).toBeFocused();
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowDown');
  await expect(tree.getByRole('treeitem', { name: 'feature/identity', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu', { name: '操作：refs/heads/feature/identity', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tree.getByRole('treeitem', { name: 'feature/identity', exact: true })).toBeFocused();
});

test('标签列表鼠标选择后方向键定位相邻标签', async ({ page }) => {
  await page.goto('/?theme=light&stress=1');
  await page.getByRole('button', { name: '标签', exact: true }).click();
  const tags = page.getByRole('region', { name: '标签', exact: true });
  await mouseSelect(page, tags.locator('[data-reference-name="refs/tags/v0.1.0"]'));
  await page.keyboard.press('ArrowDown');
  await expect(tags.locator('[data-reference-name="refs/tags/v0.1.1"]')).toBeFocused();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu', { name: '操作：refs/tags/v0.1.1', exact: true })).toBeVisible();
});

test('聚焦已暂存文件后滚动到未暂存区域，后台刷新不会拉回', async ({ page }) => {
  await page.goto('/?theme=dark&stress=1');
  await page.getByRole('button', { name: '文件状态', exact: true }).click();
  const staged = page.locator('[data-group="staged"] button[data-status-part="file"]');
  await expect(staged).toHaveCount(3);
  await mouseSelect(page, staged.nth(1));
  await expect(staged.nth(1)).toBeFocused();
  const list = page.locator('.worktree-list');
  const bounds = await list.boundingBox();
  if (!bounds) throw new Error('文件列表不可见');
  await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await page.mouse.wheel(0, 900);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(900);
  const heading = page.locator('[data-group="unstaged"] .worktree-group-heading');
  await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(bounds.y + bounds.height);
  const requests = await page.evaluate(() => window.__demoCalls.filter(call => call.command === 'load_file_status').length);
  await expect.poll(() => page.evaluate(() => window.__demoCalls.filter(call => call.command === 'load_file_status').length), { timeout: 5000 })
    .toBeGreaterThan(requests);
  await expect.poll(() => list.evaluate(element => element.scrollTop)).toBe(900);
  await expect(staged.nth(1)).toBeFocused();
  await expect(staged.nth(1)).toHaveAttribute('aria-pressed', 'true');
});
