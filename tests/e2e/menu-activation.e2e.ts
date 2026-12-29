import { fileURLToPath } from 'node:url';
import { expect, test, type Page } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

test.beforeEach(async ({ page }) => {
  await page.route('**/src/main.tsx', async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
  });
  await page.goto('/?view=library&theme=light');
  await expect(page.getByRole('grid')).toHaveAttribute('aria-busy', 'false');
  await page.locator('[data-entry-id="project-0"]').focus();
  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: '打开', exact: true })).toBeFocused();
});

async function projectOpenCalls(page: Page) {
  return page.evaluate(() => window.__demoCalls.filter(call => call.command === 'project_open'));
}

for (const key of ['Enter', 'Space']) {
  test(`菜单普通 ${key} 只打开一次项目`, async ({ page }) => {
    await page.keyboard.press(key);
    await expect(page.getByRole('menu')).toHaveCount(0);
    expect(await projectOpenCalls(page)).toHaveLength(1);
  });

  test(`菜单修饰 ${key} 保持打开且不执行`, async ({ page }) => {
    const open = page.getByRole('menuitem', { name: '打开', exact: true });
    for (const modifier of ['Meta', 'Control', 'Alt', 'Shift']) {
      await page.keyboard.press(`${modifier}+${key}`);
      await expect(open).toBeFocused();
      expect(await projectOpenCalls(page)).toHaveLength(0);
    }
    await page.keyboard.press(key);
    expect(await projectOpenCalls(page)).toHaveLength(1);
  });
}

test('菜单阻止重复和输入法确认事件的原生默认激活', async ({ page }) => {
  const open = page.getByRole('menuitem', { name: '打开', exact: true });
  for (const key of ['Enter', ' ']) {
    for (const input of [{ repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      const prevented = await open.evaluate((element, init) => {
        const event = new KeyboardEvent('keydown', { key: init.key, ...init.input, bubbles: true, cancelable: true });
        element.dispatchEvent(event);
        return event.defaultPrevented;
      }, { key, input });
      expect(prevented).toBe(true);
      await expect(open).toBeFocused();
      expect(await projectOpenCalls(page)).toHaveLength(0);
    }
  }
  await page.keyboard.press('Enter');
  expect(await projectOpenCalls(page)).toHaveLength(1);
});

test('菜单真实鼠标点击仍打开一次项目', async ({ page }) => {
  await page.getByRole('menuitem', { name: '打开', exact: true }).click();
  await expect(page.getByRole('menu')).toHaveCount(0);
  expect(await projectOpenCalls(page)).toHaveLength(1);
});

test('菜单 Tab 在项目库末端关闭并保留触发项目焦点', async ({ page }) => {
  await page.keyboard.press('Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.locator('[data-entry-id="project-0"]')).toBeFocused();
  expect(await projectOpenCalls(page)).toHaveLength(0);
});

test('菜单 Shift Tab 关闭并只退到相邻帮助按钮', async ({ page }) => {
  await page.keyboard.press('Shift+Tab');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '快捷键帮助', exact: true })).toBeFocused();
  expect(await projectOpenCalls(page)).toHaveLength(0);
});
