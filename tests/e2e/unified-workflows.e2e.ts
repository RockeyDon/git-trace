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

async function workspace(page: Page, suffix = '') {
  await page.goto(`/?theme=light${suffix}`);
  await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
}

test('完整历史阅读路径以固定 Tab 进入文件和差异并逐层返回', async ({ page }) => {
  await workspace(page, '&stress=1');
  await page.keyboard.press('Meta+Shift+3');
  const history = page.getByRole('grid', { name: '提交历史', exact: true });
  await page.keyboard.press('ArrowDown');
  const selectedOid = await history.locator('[aria-selected="true"] .oid-cell').getAttribute('title');
  await page.keyboard.press('Tab');
  const files = page.locator('.commit-files-scroll');
  await expect(files.locator('button[data-file-index="0"]')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(files.locator('button[data-file-index="1"]')).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Tab');
  const diff = page.locator('.lower-panel .diff-scroll');
  await expect(diff).toBeFocused();
  await expect.poll(async () => (await calls(page, 'load_file_diff')).at(-1)?.args).toMatchObject({ oid: selectedOid, fileIndex: 1 });
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Escape');
  await expect(diff).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(files.locator('button[data-file-index="1"]')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(history).toBeFocused();
});

test('从文件查找进入差异查找后退出回同一逻辑文件', async ({ page }) => {
  await workspace(page, '&stress=1');
  await page.keyboard.press('Meta+Shift+3');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Meta+f');
  const fileSearch = page.getByRole('searchbox', { name: '查找提交文件', exact: true });
  await expect(fileSearch).toBeFocused();
  await page.keyboard.type('provider');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const file = page.locator('button[data-file-index="1"]');
  await expect(file).toBeFocused();
  await expect(file).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Meta+f');
  const diffSearch = page.getByRole('searchbox', { name: '查找统一差异内容', exact: true });
  await expect(diffSearch).toBeFocused();
  await page.keyboard.type('line-299');
  await page.keyboard.press('Enter');
  await expect(page.locator('.lower-panel .diff-scroll')).toContainText('line-299');
  await page.keyboard.press('Escape');
  await expect(page.locator('.lower-panel .diff-scroll')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('.lower-panel .diff-scroll')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(file).toBeFocused();
});

test('历史查找分段扫描未加载提交并拒绝过期查询结果', async ({ page }) => {
  await workspace(page, '&scenario=history-search');
  await page.keyboard.press('Meta+Shift+3');
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('searchbox', { name: '查找提交', exact: true });
  await expect(search).toBeFocused();
  await search.fill('深页目标');
  await expect.poll(async () => (await calls(page, 'search_history')).length).toBeGreaterThan(0);
  await page.getByRole('button', { name: '继续查找', exact: true }).click();
  await expect.poll(async () => (await calls(page, 'search_history')).length).toBe(2);
  await page.getByRole('button', { name: '下一个查找提交结果', exact: true }).click();
  const grid = page.getByRole('grid', { name: '提交历史' });
  await expect(grid.locator('[aria-selected="true"]')).toContainText('深页目标提交');
  await expect(grid.locator('[data-search-match="true"]')).toContainText('深页目标提交');
  await expect.poll(async () => (await calls(page, 'locate_history')).length).toBeGreaterThan(0);
  await page.keyboard.press('Meta+f');
  await search.fill('旧查询');
  await expect.poll(async () => (await calls(page, 'search_history')).some(call => call.args.query === '旧查询')).toBe(true);
  await search.fill('提交前显示当前身份');
  await expect.poll(async () => (await calls(page, 'search_history')).filter(call => call.args.query === '提交前显示当前身份').length).toBeGreaterThan(0);
  const count = page.locator('.history-search .content-search-count');
  await expect(count).toHaveText('1 条匹配 · 已扫描 300 条');
  await page.waitForTimeout(800);
  await expect(count).toHaveText('1 条匹配 · 已扫描 300 条');
  expect((await calls(page, 'search_history')).every(call => Number(call.args.position) >= 0 && call.args.snapshot !== undefined)).toBe(true);
});

test('历史查找仅高亮提交列表并按批继续扫描', async ({ page }) => {
  await workspace(page, '&scenario=history-search');
  await page.keyboard.press('Meta+Shift+3');
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('searchbox', { name: '查找提交', exact: true });
  await search.fill('历史分页测试');
  const count = page.locator('.history-search .content-search-count');
  await expect(count).toHaveText('30 条匹配 · 已扫描 44 条');
  await expect(page.getByText('在当前分支筛选范围内按提交 ID、作者和说明搜索。', { exact: true })).toHaveCount(0);
  await expect(page.locator('.history-search ul, .history-search [data-search-result]')).toHaveCount(0);
  const highlighted = page.locator('.commit-row.search-match');
  await expect(highlighted.first()).toBeVisible();
  await expect(highlighted.first().locator('mark').first()).toContainText('历史分页测试');
  await page.getByRole('button', { name: '下一个查找提交结果', exact: true }).click();
  await expect(page.getByRole('grid', { name: '提交历史' }).locator('[aria-selected="true"]')).toContainText('历史分页测试 1');
  await page.getByRole('button', { name: '继续查找', exact: true }).click();
  await expect(count).toHaveText('60 条匹配 · 已扫描 74 条');
  await expect(page.locator('.history-search ul, .history-search [data-search-result]')).toHaveCount(0);
  expect((await calls(page, 'search_history')).length).toBe(2);
});

test('文件状态到差异身份和说明完成一次提交并回编辑器', async ({ page }) => {
  await workspace(page);
  await page.keyboard.press('Meta+Shift+2');
  const unstaged = page.locator('[data-group="unstaged"] button[data-status-part="file"]').first();
  await unstaged.click();
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.worktree-diff .diff-path')).toHaveText('tests/identity.test.ts');
  await page.keyboard.press('Space');
  await expect(page.locator('[data-group="staged"] button[data-status-part="file"]:focus')).toContainText('tests/identity.test.ts');
  await page.keyboard.press('Tab');
  const diff = page.locator('.worktree-diff .diff-scroll');
  await expect(diff).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '切换身份', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio')).toBeFocused();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Tab');
  const composer = page.getByRole('textbox', { name: '提交说明', exact: true });
  await expect(composer).toBeFocused();
  await page.keyboard.type('连续流程提交\n\n确认文件和身份');
  await composer.evaluate(element => (element as HTMLTextAreaElement).setSelectionRange(2, 6));
  await page.keyboard.press('Meta+r');
  await expect(composer).toBeFocused();
  await expect.poll(() => composer.evaluate(element => [(element as HTMLTextAreaElement).selectionStart, (element as HTMLTextAreaElement).selectionEnd])).toEqual([2, 6]);
  await page.keyboard.press('Meta+Enter');
  await expect(composer).toHaveValue('');
  await expect(composer).toBeFocused();
  const requests = await calls(page, 'execute_operation');
  expect(requests).toHaveLength(1);
  expect(requests[0].args.request).toMatchObject({ kind: 'commit', message: '连续流程提交\n\n确认文件和身份', identityRevision: 'demo-1' });
});

for (const scenario of ['commit-failure', 'commit-uncertain', 'commit-slow']) {
  test(`提交生命周期 ${scenario} 保留草稿和可恢复焦点`, async ({ page }) => {
    await workspace(page, `&scenario=${scenario}`);
    await page.keyboard.press('Meta+Shift+m');
    const composer = page.getByRole('textbox', { name: '提交说明', exact: true });
    await expect(composer).toBeFocused();
    await page.keyboard.type('需要保留的提交草稿');
    await page.keyboard.press('Meta+Enter');
    if (scenario === 'commit-slow') {
      const cancel = page.getByRole('button', { name: '取消提交', exact: true });
      await expect(cancel).toBeVisible();
      await expect(cancel).toBeFocused();
      expect((await calls(page, 'execute_operation')).length).toBe(1);
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await calls(page, 'cancel_operation')).length).toBe(1);
    }
    await expect(composer).toHaveValue('需要保留的提交草稿');
    await expect(composer).toBeFocused();
    if (scenario === 'commit-uncertain') {
      await expect(page.getByRole('button', { name: '已检查历史，允许再次提交', exact: true })).toBeVisible();
      await page.keyboard.press('Meta+Enter');
      expect(await calls(page, 'execute_operation')).toHaveLength(1);
    } else await expect(page.getByRole('alert')).toContainText(scenario === 'commit-slow' ? '演示提交已取消' : '演示提交失败');
  });
}

test('项目库全库查找定位文件夹内项目并保持菜单退出规则', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await page.locator('[data-entry-id="folder-0"]').click();
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('searchbox', { name: '搜索项目库', exact: true });
  await expect(search).toBeFocused();
  await page.keyboard.type('命令备忘录');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-entry-id="nested-tool"]')).toBeFocused();
  await expect(page.getByRole('navigation', { name: '当前位置' })).toContainText('日常工具');
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Meta+/');
  await expect(page.getByRole('dialog', { name: '键盘快捷键', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
});

test('项目库首次 Tab 进入后单次 Enter 直接打开且拒绝非法移动有反馈', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  for (let step = 0; step < 15; step++) {
    await page.keyboard.press('Tab');
    if (await page.locator('.project-tile:focus').count()) break;
  }
  await expect(page.locator('[data-entry-id="folder-0"]')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: '当前位置' })).toContainText('日常工具');
  await page.keyboard.press('Meta+ArrowUp');
  const folder = page.locator('[data-entry-id="folder-0"]');
  await expect(folder).toBeFocused();
  await page.keyboard.press('Meta+x');
  await page.keyboard.press('Meta+v');
  await expect(page.getByRole('status')).toContainText('项目已经在当前文件夹');
  expect(await calls(page, 'library_move')).toHaveLength(0);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Meta+v');
  await expect(page.getByRole('status')).toContainText('不能将文件夹移动到自身或其子文件夹');
  expect(await calls(page, 'library_move')).toHaveLength(0);
});

test('项目库多结果以活动中间项定位正确文件夹并打开同一项目', async ({ page }) => {
  await page.goto('/?view=library&theme=light&scenario=library-multi');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await page.locator('[data-entry-id="folder-0"]').click();
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('searchbox', { name: '搜索项目库', exact: true });
  await expect(search).toBeFocused();
  await page.keyboard.type('重复项目');
  const results = page.getByRole('listbox', { name: '项目库搜索结果', exact: true });
  await expect(results.getByRole('option')).toHaveCount(3);
  await page.keyboard.press('ArrowDown');
  await expect(results.getByRole('option').nth(1)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-entry-id="multi-middle"]')).toBeFocused();
  await expect(page.getByRole('navigation', { name: '当前位置' })).toContainText('团队项目');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'project_open')).at(-1)?.args.id).toBe('multi-middle');
});

test('项目库初始空焦点仍可添加和查找，弹窗内不会触发背景动作', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  await page.keyboard.press('Meta+o');
  const add = page.getByRole('dialog', { name: '新建项目', exact: true });
  await expect(add).toBeVisible();
  await expect(add.getByRole('textbox', { name: '项目目录', exact: true })).toBeFocused();
  await page.keyboard.press('Meta+Shift+n');
  await expect(page.getByRole('dialog', { name: '新建文件夹', exact: true })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(add).toHaveCount(0);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).toBe('BODY');
  await page.keyboard.press('Meta+f');
  await expect(page.getByRole('searchbox', { name: '搜索项目库', exact: true })).toBeFocused();
  await page.keyboard.type('命令备忘录');
  await page.keyboard.press('Enter');
  await expect(page.locator('[data-entry-id="nested-tool"]')).toBeFocused();
});

test('四组引用搜索覆盖屏外对象并区分浏览选择和当前分支', async ({ page }) => {
  await workspace(page, '&stress=1&scenario=sidebar-search');
  for (const [label, needle] of [['本地分支', 'identity'], ['远程分支', 'origin/main'], ['标签', 'v0.1.89'], ['贮藏', '保留说明 84']]) {
    const section = page.getByRole('region', { name: label, exact: true });
    await section.getByRole('button', { name: label, exact: true }).click();
    await section.getByRole('button', { name: `搜索${label}`, exact: true }).click();
    const search = page.getByRole('searchbox', { name: `搜索${label}`, exact: true });
    await expect(search).toBeFocused();
    await search.fill(needle);
    await expect(section.getByText('1 项', { exact: true })).toBeVisible();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
    const selected = section.locator('[aria-selected="true"]');
    await expect(selected).toBeFocused();
    if (label === '远程分支') await expect(selected).toHaveAttribute('aria-label', needle);
    else await expect(selected).toContainText(needle);
  }
  expect(await calls(page, 'execute_operation')).toHaveLength(0);
});

test('主题菜单 Tab 离开即关闭，应用快捷键继续有效', async ({ page }) => {
  await workspace(page);
  const theme = page.getByRole('button', { name: '切换到暗色主题', exact: true });
  await theme.focus();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menu', { name: '主题模式', exact: true })).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu', { name: '主题模式', exact: true })).toHaveCount(0);
  await page.keyboard.press('Meta+2');
  await expect(page.locator('.project-view:not([hidden]) [id$="dock-file-status"]')).toHaveAttribute('data-closed', 'false');
});

test('快捷键帮助无关闭按钮，拖选文字到域外保留弹窗，普通点外关闭', async ({ page }) => {
  await workspace(page);
  await page.keyboard.press('Meta+/');
  const help = page.getByRole('dialog', { name: '键盘快捷键', exact: true });
  await expect(help).toBeVisible();
  await expect(help.getByRole('button', { name: '关闭', exact: true })).toHaveCount(0);
  const text = help.locator('.shortcut-help-object');
  const bounds = await text.boundingBox();
  if (!bounds) throw new Error('快捷键帮助文字不可见');
  await page.mouse.move(bounds.x + Math.min(120, bounds.width - 10), bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, bounds.y + bounds.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(help).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString() ?? '')).not.toBe('');
  await page.mouse.click(10, 10);
  await expect(help).toHaveCount(0);
  await page.keyboard.press('Meta+/');
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
});

test('身份菜单帮助叠层 Escape 仅退出最上层并返回原菜单', async ({ page }) => {
  await workspace(page);
  await page.keyboard.press('Meta+Shift+i');
  const menu = page.getByRole('menu', { name: '提交身份', exact: true });
  await expect(menu.getByRole('menuitemradio')).toBeFocused();
  await page.keyboard.press('Meta+/');
  const help = page.getByRole('dialog', { name: '键盘快捷键', exact: true });
  await expect(help).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(help).toHaveCount(0);
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitemradio')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(menu).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '提交说明', exact: true })).toBeFocused();
});

test('暂存执行中继续导航显示新选择与等待态，完成后读取同一文件差异', async ({ page }) => {
  await workspace(page, '&scenario=status-busy');
  await page.keyboard.press('Meta+Shift+2');
  const unstaged = page.locator('[data-group="unstaged"] button[data-status-part="file"]');
  await unstaged.first().click();
  await page.keyboard.press('Space');
  await expect.poll(async () => (await calls(page, 'set_file_staged')).length).toBe(1);
  await page.keyboard.press('ArrowDown');
  await expect(unstaged.last()).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.worktree-diff .diff-path')).toHaveText('tests/identity.test.ts');
  await expect(page.locator('.worktree-diff')).toContainText('更新中');
  await expect.poll(async () => (await calls(page, 'load_worktree_diff')).at(-1)?.args.entryId).toBe('unstaged-1');
  await expect(unstaged.last()).toBeFocused();
  expect(await calls(page, 'set_file_staged')).toHaveLength(1);
});

test('变更文件查找定位屏外文件再进入差异并保持返回目标', async ({ page }) => {
  await workspace(page, '&stress=1');
  await page.keyboard.press('Meta+Shift+2');
  await page.keyboard.press('Meta+f');
  const search = page.getByRole('searchbox', { name: '查找变更文件', exact: true });
  await expect(search).toBeFocused();
  await page.keyboard.type('file-119.ts');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape');
  const file = page.locator('button[data-status-part="file"]:focus');
  await expect(file).toContainText('src/demo/file-119.ts');
  await expect(file).toHaveAttribute('aria-pressed', 'true');
  await page.keyboard.press('Enter');
  const diff = page.locator('.worktree-diff .diff-scroll');
  await expect(diff).toBeFocused();
  await expect.poll(async () => (await calls(page, 'load_worktree_diff')).at(-1)?.args.entryId).toBe('stress-119');
  await page.keyboard.press('Escape');
  await expect(page.locator('button[data-status-part="file"]:focus')).toContainText('src/demo/file-119.ts');
});

test('身份添加表单文字拖到域外保留选择，普通点外仍关闭', async ({ page }) => {
  await workspace(page);
  await page.keyboard.press('Meta+Shift+i');
  await page.getByRole('menuitem', { name: '添加身份', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '提交身份', exact: true });
  const name = dialog.getByRole('textbox', { name: '名称', exact: true });
  await name.fill('Text selection remains inside identity form');
  const bounds = await name.boundingBox();
  if (!bounds) throw new Error('身份名称输入不可见');
  await page.mouse.move(bounds.x + Math.min(bounds.width - 10, 180), bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, bounds.y + bounds.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect.poll(() => name.evaluate(element => Math.abs((element as HTMLInputElement).selectionEnd! - (element as HTMLInputElement).selectionStart!)))
    .toBeGreaterThan(0);
  await page.mouse.click(10, 10);
  await expect(dialog).toHaveCount(0);
});

test('身份保存执行中 Escape 和点外保持执行上下文直到完成', async ({ page }) => {
  await workspace(page, '&scenario=identity-slow');
  await page.keyboard.press('Meta+Shift+i');
  await page.getByRole('menuitem', { name: '添加身份', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '提交身份', exact: true });
  await dialog.getByRole('textbox', { name: '名称', exact: true }).fill('新增身份');
  await dialog.getByRole('textbox', { name: '邮箱', exact: true }).fill('new@example.com');
  await page.keyboard.press('Meta+Enter');
  await expect.poll(async () => (await calls(page, 'identity_create')).length).toBe(1);
  await expect(dialog.getByRole('textbox', { name: '名称', exact: true })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.mouse.click(10, 850);
  await expect(dialog).toBeVisible();
  await page.evaluate(() => window.__demoReleaseIdentity?.());
  await expect.poll(async () => (await calls(page, 'identity_select')).length).toBe(1);
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '切换身份', exact: true })).toBeFocused();
});

test('库表单文字真实拖到域外保持打开且普通域外点击可退出', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await page.locator('[data-entry-id="folder-0"]').click();
  await page.keyboard.press('F2');
  const dialog = page.getByRole('dialog', { name: '重命名', exact: true });
  const input = dialog.getByRole('textbox', { name: '名称', exact: true });
  await input.fill('Library field text remains selected');
  const bounds = await input.boundingBox();
  if (!bounds) throw new Error('文件夹名称输入不可见');
  await page.mouse.move(bounds.x + Math.min(bounds.width - 10, 180), bounds.y + bounds.height / 2);
  await page.mouse.down();
  await page.mouse.move(10, bounds.y + bounds.height / 2, { steps: 12 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect.poll(() => input.evaluate(element => Math.abs((element as HTMLInputElement).selectionEnd! - (element as HTMLInputElement).selectionStart!)))
    .toBeGreaterThan(0);
  await page.mouse.click(10, 10);
  await expect(dialog).toHaveCount(0);
});
