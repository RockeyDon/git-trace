import { fileURLToPath } from 'node:url';
import { expect, test, type Locator, type Page } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));
const firstName = 'GitTrace';
const secondName = 'GitTrace · 身份优化';

test.beforeEach(async ({ page }) => {
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
  await page.goto('/?view=library&theme=dark');
  await expect(page.getByRole('tab', { name: '项目库', exact: true })).toHaveAttribute('aria-selected', 'true');
});

const activeView = (page: Page) => page.locator('.project-view:not([hidden])');
const projectTab = (page: Page, name: string) => name === '项目库' ? page.getByRole('tab', { name, exact: true })
  : page.getByRole('tab').filter({ has: page.getByText(name, { exact: true }) });
const composer = (view: Locator) => view.getByRole('textbox', { name: '提交说明', exact: true });
const terminal = (view: Locator) => view.getByRole('textbox', { name: 'Terminal input', exact: true });

async function calls(page: Page, command: string) {
  return page.evaluate(command => window.__demoCalls.filter(call => call.command === command), command);
}

async function openProject(page: Page, name: string) {
  await projectTab(page, '项目库').click();
  const library = activeView(page);
  await expect(library.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await library.getByText(name, { exact: true }).dblclick();
  await expect(projectTab(page, name)).toHaveAttribute('aria-selected', 'true');
  await expect(activeView(page).getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
}

async function runtimeId(page: Page, name: string) {
  const controls = await projectTab(page, name).getAttribute('aria-controls');
  expect(controls).toMatch(/^project-view-/);
  return controls!.slice('project-view-'.length);
}

test('切换项目保留提交草稿、面板状态和同一终端会话', async ({ page }) => {
  await openProject(page, firstName);
  const firstRuntime = await runtimeId(page, firstName);
  await page.keyboard.press('Meta+Shift+m');
  await composer(activeView(page)).fill('第一个项目的未提交说明');
  const sidebar = activeView(page).getByRole('button', { name: '侧栏', exact: true });
  if (await sidebar.getAttribute('aria-expanded') === 'true') await page.keyboard.press('Meta+1');
  await page.keyboard.press('Meta+Shift+4');
  await expect(terminal(activeView(page))).toBeFocused();
  const opened = await calls(page, 'open_terminal');
  expect(opened).toHaveLength(1);

  await openProject(page, secondName);
  await page.keyboard.press('Meta+Shift+m');
  await composer(activeView(page)).fill('第二个项目的独立说明');
  await projectTab(page, firstName).click();

  await expect(composer(activeView(page))).toHaveValue('第一个项目的未提交说明');
  await expect(sidebar).toHaveAttribute('aria-expanded', 'false');
  await expect(activeView(page).locator('.xterm-accessibility-tree')).toContainText('git status --short');
  expect(await runtimeId(page, firstName)).toBe(firstRuntime);
  expect(await calls(page, 'open_terminal')).toHaveLength(1);
  expect(await calls(page, 'close_terminal')).toHaveLength(0);
  await projectTab(page, secondName).click();
  await expect(composer(activeView(page))).toHaveValue('第二个项目的独立说明');
});

test('从项目库重复打开同一路径只激活已有项目', async ({ page }) => {
  await openProject(page, firstName);
  const original = await runtimeId(page, firstName);
  await page.keyboard.press('Meta+Shift+m');
  await composer(activeView(page)).fill('重复打开后仍保留');
  await openProject(page, secondName);
  await openProject(page, firstName);

  await expect(page.getByRole('tab')).toHaveCount(3);
  expect(await runtimeId(page, firstName)).toBe(original);
  await expect(composer(activeView(page))).toHaveValue('重复打开后仍保留');
  expect((await calls(page, 'project_open')).map(call => call.args.id)).toEqual(['project-0', 'project-1', 'project-0']);
});

test('关闭释放runtime，恢复使用新runtime并插回原标签位置', async ({ page }) => {
  await openProject(page, firstName);
  const original = await runtimeId(page, firstName);
  await page.keyboard.press('Meta+Shift+4');
  await expect(terminal(activeView(page))).toBeFocused();
  await openProject(page, secondName);
  await projectTab(page, firstName).click();
  await page.keyboard.press('Meta+w');
  await expect(projectTab(page, firstName)).toHaveCount(0);
  await expect(projectTab(page, secondName)).toHaveAttribute('aria-selected', 'true');
  await expect.poll(async () => (await calls(page, 'close_terminal')).length).toBe(1);
  expect((await calls(page, 'project_close_prepare')).at(-1)?.args.runtimeIds).toEqual([original]);

  await page.keyboard.press('Meta+Shift+t');
  await expect(projectTab(page, firstName)).toHaveAttribute('aria-selected', 'true');
  expect(await runtimeId(page, firstName)).not.toBe(original);
  await expect(page.locator('.project-tab-name')).toHaveText([firstName, secondName]);
  expect((await calls(page, 'project_reopen')).at(-1)?.args.path).toBe('/Users/demo/Projects/project-0');
  await page.keyboard.press('Meta+Shift+4');
  await expect(terminal(activeView(page))).toBeFocused();
  await expect.poll(async () => (await calls(page, 'open_terminal')).length).toBe(2);
});

test('后台项目更新与定位事件保持当前项目和输入焦点', async ({ page }) => {
  await openProject(page, firstName);
  const background = await runtimeId(page, firstName);
  await openProject(page, secondName);
  const foreground = await runtimeId(page, secondName);
  await page.keyboard.press('Meta+Shift+m');
  const input = composer(activeView(page));
  await input.fill('保持输入焦点');
  await page.evaluate(async runtimeId => {
    window.dispatchEvent(new CustomEvent('gittrace:repository-changed', { detail: { runtimeId, reason: 'operation' } }));
    window.dispatchEvent(new CustomEvent('gittrace:locate-history', {
      detail: { runtimeId, oid: (0xa72f9d0 + 0x1a3f).toString(16).padStart(40, '0') },
    }));
    await window.__demoEmit('project-context-changed', {
      runtimeId, id: 'project-0', name: '后台项目已更新', path: '/Users/demo/Projects/project-0',
    });
  }, background);

  await expect(projectTab(page, '后台项目已更新')).toHaveAttribute('aria-selected', 'false');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('保持输入焦点');
  expect(await runtimeId(page, secondName)).toBe(foreground);
  await expect(projectTab(page, secondName)).toHaveAttribute('aria-selected', 'true');
});

test('输入框与终端支持标签快捷键，终端CtrlTab保持当前项目', async ({ page }) => {
  await openProject(page, firstName);
  await openProject(page, secondName);
  await page.keyboard.press('Meta+Shift+m');
  await expect(composer(activeView(page))).toBeFocused();
  await page.keyboard.press('Meta+Shift+BracketLeft');
  await expect(projectTab(page, firstName)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Meta+Shift+BracketRight');
  await expect(projectTab(page, secondName)).toHaveAttribute('aria-selected', 'true');

  await page.keyboard.press('Meta+Shift+4');
  await expect(terminal(activeView(page))).toBeFocused();
  await page.keyboard.press('Control+Tab');
  await expect(projectTab(page, secondName)).toHaveAttribute('aria-selected', 'true');
  await expect(terminal(activeView(page))).toBeFocused();
  await page.keyboard.press('Meta+Shift+BracketLeft');
  await expect(projectTab(page, firstName)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Meta+Shift+4');
  await expect(terminal(activeView(page))).toBeFocused();
  await page.keyboard.press('Meta+Shift+o');
  await expect(projectTab(page, '项目库')).toHaveAttribute('aria-selected', 'true');
});

test('固定项目库禁用关闭，确认弹窗优先于标签切换', async ({ page }) => {
  await page.keyboard.press('Meta+w');
  await expect(projectTab(page, '项目库')).toHaveAttribute('aria-selected', 'true');
  expect(await calls(page, 'project_close_prepare')).toHaveLength(0);
  await openProject(page, firstName);
  await page.keyboard.press('Meta+Shift+m');
  await composer(activeView(page)).fill('需要确认的草稿');
  await page.keyboard.press('Meta+w');
  const dialog = page.getByRole('dialog', { name: '关闭项目', exact: true });
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Meta+Shift+BracketLeft');
  await expect(projectTab(page, firstName)).toHaveAttribute('aria-selected', 'true');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(composer(activeView(page))).toHaveValue('需要确认的草稿');
  expect(await calls(page, 'project_close_commit')).toHaveLength(0);
});

test('输入框真实鼠标拖到域外保留弹窗与选区，普通点外关闭', async ({ page }) => {
  await page.keyboard.press('Meta+Shift+n');
  const dialog = page.getByRole('dialog', { name: '新建文件夹', exact: true });
  const input = dialog.getByRole('textbox', { name: '名称', exact: true });
  await input.fill('拖出输入框仍保留选中的名称');
  const inputBounds = await input.boundingBox();
  const dialogBounds = await dialog.boundingBox();
  expect(inputBounds).not.toBeNull();
  expect(dialogBounds).not.toBeNull();
  const y = inputBounds!.y + inputBounds!.height / 2;
  await page.mouse.move(inputBounds!.x + 5, y);
  await page.mouse.down();
  await page.mouse.move(dialogBounds!.x + dialogBounds!.width + 30, y, { steps: 15 });
  await page.mouse.up();
  await expect(dialog).toBeVisible();
  await expect.poll(() => input.evaluate(node => {
    const input = node as HTMLInputElement;
    return (input.selectionEnd ?? 0) - (input.selectionStart ?? 0);
  })).toBeGreaterThan(0);
  await page.mouse.click(5, 850);
  await expect(dialog).toHaveCount(0);
});

test('Portal浮层文本真实鼠标拖到域外保留浮层与选区，普通点外关闭', async ({ page }) => {
  await openProject(page, firstName);
  await activeView(page).getByRole('button', { name: '查看引用 refs/heads/main', exact: true }).click();
  const overlay = activeView(page).locator('.ref-overflow-panel');
  const text = overlay.locator('.ref-detail-fields dd').first();
  await expect(text).toHaveText('refs/heads/main');
  const textBounds = await text.boundingBox();
  const overlayBounds = await overlay.boundingBox();
  expect(textBounds).not.toBeNull();
  expect(overlayBounds).not.toBeNull();
  const y = textBounds!.y + textBounds!.height / 2;
  await page.mouse.move(textBounds!.x + 1, y);
  await page.mouse.down();
  await page.mouse.move(overlayBounds!.x + overlayBounds!.width + 30, y, { steps: 15 });
  await page.mouse.up();
  await expect(overlay).toBeVisible();
  await expect.poll(() => page.evaluate(() => window.getSelection()?.toString())).toContain('refs/heads/main');
  await page.mouse.click(5, 850);
  await expect(overlay).toHaveCount(0);
});

test('普通操作表单跨项目切换保留输入并隔离显示', async ({ page }) => {
  await openProject(page, firstName);
  const grid = activeView(page).getByRole('grid', { name: '提交历史', exact: true });
  await grid.focus();
  await page.keyboard.press('Control+Enter');
  await page.getByRole('menuitem', { name: '创建标签', exact: true }).click();
  const dialog = activeView(page).getByRole('dialog', { name: '创建标签', exact: true });
  await dialog.getByRole('textbox').first().fill('retained-tag-draft');
  await page.keyboard.press('Meta+Shift+o');
  await expect(projectTab(page, '项目库')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await openProject(page, secondName);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await projectTab(page, firstName).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('textbox').first()).toHaveValue('retained-tag-draft');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});
