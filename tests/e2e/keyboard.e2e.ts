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

async function calls(page: Page, command: string) {
  return page.evaluate(command => window.__demoCalls.filter(call => call.command === command), command);
}

async function expectScope(page: Page, scope: string) {
  await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-keyboard-scope]')?.getAttribute('data-keyboard-scope'))).toBe(scope);
}

test('工作台快捷键打开聚焦、收起及帮助恢复焦点', async ({ page }) => {
  await page.goto('/?theme=dark');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  await page.keyboard.press('Meta+Alt+2');
  await page.keyboard.press('Meta+Control+2');
  await expect(page.locator('.project-view:not([hidden]) [id$="dock-file-status"]')).toHaveAttribute('data-closed', 'true');
  const panels = [
    { scope: 'sidebar', label: '侧栏' }, { scope: 'status', label: '文件状态' },
    { scope: 'history', label: '提交历史' }, { scope: 'commands', label: '命令' },
  ];
  for (const [index, { scope, label }] of panels.entries()) {
    const toggle = page.getByRole('button', { name: label, exact: true });
    await expect(toggle).toHaveAttribute('aria-keyshortcuts', `Meta+${index + 1}`);
    if (await toggle.getAttribute('aria-expanded') === 'true') {
      await page.keyboard.press(`Meta+${index + 1}`);
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    }
    await page.keyboard.press(`Meta+${index + 1}`);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expectScope(page, scope);
    await page.keyboard.press(`Meta+Shift+${index + 1}`);
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expectScope(page, scope);
    await page.keyboard.press(`Meta+${index + 1}`);
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect.poll(() => page.evaluate(scope =>
      document.activeElement?.closest('[data-keyboard-scope]')?.getAttribute('data-keyboard-scope') !== scope, scope)).toBe(true);
  }
  await page.keyboard.press('Meta+Shift+m');
  const composer = page.getByRole('textbox', { name: '提交说明', exact: true });
  await expect(composer).toBeFocused();
  await page.keyboard.press('Meta+Shift+i');
  await expect(page.getByRole('menu', { name: '提交身份', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu', { name: '提交身份', exact: true })).toHaveCount(0);
  await page.keyboard.press('Meta+Shift+m');
  await expect(composer).toBeFocused();
  await page.keyboard.press('Meta+/');
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(composer).toBeFocused();
});

test('项目库从首次 Tab 导航、单次打开、跨目录剪切与命名菜单', async ({ page }) => {
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  // Enter the grid using native tab order, then use only its keyboard navigation.
  for (let index = 0; index < 12; index++) {
    await page.keyboard.press('Tab');
    if (await page.locator('.project-tile:focus').count()) break;
  }
  await expect(page.locator('.project-tile:focus')).toHaveCount(1);
  await page.keyboard.press('Home');
  await page.keyboard.press('ArrowDown');
  await expect(page.locator('.project-tile:focus')).toHaveAttribute('data-entry-id', 'project-0');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'project_open')).length).toBe(1);
  await page.getByRole('tab', { name: '项目库', exact: true }).click();
  await page.locator('[data-entry-id="project-0"]').focus();
  await page.keyboard.press('Meta+x');
  await expect(page.locator('[data-entry-id="project-0"]')).toHaveAttribute('data-cut', 'true');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: '当前位置' })).toContainText('日常工具');
  await page.keyboard.press('Meta+v');
  await expect.poll(async () => (await calls(page, 'library_move')).length).toBe(1);
  await expect(page.locator('[data-entry-id="project-0"]')).toBeFocused();
  await page.keyboard.press('Meta+Shift+n');
  await expect(page.getByRole('dialog', { name: '新建文件夹', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: '名称', exact: true })).toBeFocused();
  await page.keyboard.type('键盘创建');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.project-tile:focus')).toContainText('键盘创建');
  await page.keyboard.press('F2');
  await expect(page.getByRole('dialog', { name: '重命名', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.project-tile:focus')).toContainText('键盘创建');
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menu', { name: '操作：键盘创建' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.project-tile:focus')).toContainText('键盘创建');
});

test('历史分页键盘定位、操作菜单与提交哈希复制', async ({ page }) => {
  await page.goto('/?theme=dark&stress=1');
  await page.keyboard.press('Meta+Shift+3');
  const grid = page.getByRole('grid', { name: '提交历史' });
  await expect(grid).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Meta+Shift+c');
  const selected = grid.locator('[aria-selected="true"]');
  const oid = await selected.locator('[role="gridcell"]').nth(2).getAttribute('title');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toMatch(/^[a-f0-9]{40}$/);
  if (oid) await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(oid);
  for (const shortcut of ['Control+Enter', 'Shift+F10']) {
    await page.keyboard.press(shortcut);
    await expect(page.getByRole('menu')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(grid).toBeFocused();
  }
  for (let index = 0; index < 5; index++) await page.keyboard.press('PageDown');
  await expect.poll(async () => (await calls(page, 'load_history')).filter(call => call.args.cursor !== null).length).toBeGreaterThan(0);
  await expect(grid).toBeFocused();
});

test('虚拟文件列表翻页、暂存后跟焦及精确提交快捷键', async ({ page }) => {
  await page.goto('/?theme=light&stress=1');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  await page.keyboard.press('Meta+2');
  await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-status-part'))).toBe('file').catch(async error => {
    throw new Error(`${error}\nActual focus: ${await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 700))}`);
  });
  await page.keyboard.press('PageDown');
  await page.keyboard.press('End');
  const file = page.locator('button[data-status-part="file"]:focus');
  await expect(file).toHaveAttribute('aria-label', 'src/demo/file-119.ts · 修改');
  await page.keyboard.press('Space');
  await expect.poll(async () => (await calls(page, 'set_file_staged')).length).toBe(1);
  await expect(page.locator('[data-group="staged"] button[data-status-part="file"]:focus')).toHaveAttribute('aria-label', 'src/demo/file-119.ts · 修改');
  await page.keyboard.press('Meta+Shift+m');
  const composer = page.getByRole('textbox', { name: '提交说明', exact: true });
  await expect(composer).toBeFocused();
  await page.keyboard.type('键盘提交回归');
  await page.keyboard.press('Meta+Shift+Enter');
  await page.keyboard.press('Meta+Alt+Enter');
  await expect.poll(async () => (await calls(page, 'execute_operation')).length).toBe(0);
  // Browser automation cannot synthesize an OS IME, so keep actual key input inside a composition session.
  await composer.dispatchEvent('compositionstart', { data: '提' });
  await page.keyboard.down('Meta');
  await composer.dispatchEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, isComposing: true, keyCode: 229 });
  await page.keyboard.up('Meta');
  await composer.dispatchEvent('compositionend', { data: '提交' });
  expect(await calls(page, 'execute_operation')).toHaveLength(0);
  await page.keyboard.press('Meta+Enter');
  await expect.poll(async () => (await calls(page, 'execute_operation')).length).toBe(1);
});

test('侧栏标签使用单一 Tab 停靠与翻页菜单', async ({ page }) => {
  await page.goto('/?theme=dark&stress=1');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeVisible();
  await page.keyboard.press('Meta+Shift+1');
  await expectScope(page, 'sidebar');
  const tags = page.getByRole('region', { name: '标签', exact: true });
  await tags.getByRole('button', { name: '标签', exact: true }).focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab');
  await expect(tags.getByRole('button', { name: '搜索标签', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(tags.locator('[data-reference-name="refs/tags/v0.1.0"]')).toBeFocused();
  await expect(tags.locator('[data-reference-name][tabindex="0"]')).toHaveCount(1);
  await page.keyboard.press('End');
  await expect(tags.locator('[data-reference-name="refs/tags/v0.1.89"]')).toBeFocused();
  await page.keyboard.press('PageUp');
  await expect(tags.locator('[data-reference-name="refs/tags/v0.1.89"]')).not.toBeFocused();
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(tags.locator('[data-reference-name]:focus')).toHaveCount(1);
});

test('终端保留控制键输入并允许快捷键离开焦点', async ({ page }) => {
  await page.goto('/?theme=dark');
  await page.keyboard.press('Meta+4');
  await expect(page.getByRole('textbox', { name: 'Terminal input', exact: true })).toBeFocused();
  await expect(page.locator('.xterm-accessibility-tree')).toContainText('git status --short');
  await page.keyboard.press('Control+c');
  await page.keyboard.press('Control+r');
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Tab');
  await expect.poll(async () => (await calls(page, 'write_terminal')).map(call => String(call.args.data)).join('')).toBe('\x03\x12\x01\t');
  await page.keyboard.press('Meta+Shift+3');
  await expect(page.getByRole('grid', { name: '提交历史' })).toBeFocused();
  await page.keyboard.press('Meta+Shift+4');
  await expect(page.getByRole('textbox', { name: 'Terminal input', exact: true })).toBeFocused();
  await page.keyboard.press('Meta+4');
  await expect(page.locator('.xterm-helper-textarea')).not.toBeFocused();
});
