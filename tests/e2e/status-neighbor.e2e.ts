import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const demoModule = fileURLToPath(new URL('./demo.ts', import.meta.url));

for (const selectedIndex of [2, 3]) {
  test(`Diff 中第 ${selectedIndex + 1} 个文件消失后预览最近邻并 Escape 返回同一文件`, async ({ page }) => {
    await page.routeWebSocket('**', socket => socket.close());
    await page.route('**/src/main.tsx', async route => {
      const response = await route.fetch();
      await route.fulfill({ response, body: `import ${JSON.stringify(`/@fs${demoModule}`)};\n${await response.text()}` });
    });
    await page.goto('/?theme=light');
    await expect(page.getByRole('grid', { name: '提交历史', exact: true })).toBeVisible();
    await page.evaluate(selectedIndex => {
      const internals = (window as unknown as {
        __TAURI_INTERNALS__: { invoke(command: string, args?: Record<string, unknown>): Promise<unknown> };
      }).__TAURI_INTERNALS__;
      const original = internals.invoke;
      let removed = false;
      const entries = ['a', 'b', 'c', 'd'].map(id => ({
        id, path: `${id}.txt`, oldPath: null, group: id === 'b' ? 'staged' : 'unstaged', status: 'M', actionable: true,
      }));
      window.addEventListener('test:remove-status-file', () => { removed = true; });
      internals.invoke = async (command, args = {}) => {
        if (command === 'load_file_status') {
          window.__demoCalls.push({ command, args });
          return { snapshotId: removed ? 'after' : 'before', entries: entries.filter((_, index) => !removed || index !== selectedIndex) };
        }
        if (command === 'load_worktree_diff') {
          window.__demoCalls.push({ command, args });
          const id = String(args.entryId);
          return { kind: 'text', text: `diff --git a/${id}.txt b/${id}.txt\n--- a/${id}.txt\n+++ b/${id}.txt\n@@ -0,0 +1 @@\n+neighbor-${id}\n` };
        }
        return original(command, args);
      };
    }, selectedIndex);
    await page.keyboard.press('Meta+Shift+2');
    const selectedId = ['a', 'b', 'c', 'd'][selectedIndex];
    const row = page.locator(`.file-row[data-focus-key="status:unstaged:${selectedId}.txt"]`);
    await row.click();
    const diff = page.locator('.worktree-diff .diff-scroll');
    await expect(diff).toContainText(`neighbor-${selectedId}`);
    await page.keyboard.press('Enter');
    await expect(diff).toBeFocused();
    await page.evaluate(() => {
      window.dispatchEvent(new Event('test:remove-status-file'));
      window.dispatchEvent(new Event('gittrace:repository-changed'));
    });
    const expectedId = selectedIndex === 2 ? 'd' : 'c';
    await expect(diff).toContainText(`neighbor-${expectedId}`);
    await expect.poll(() => page.evaluate(() => window.__demoCalls.filter(call => call.command === 'load_worktree_diff').at(-1)?.args))
      .toEqual({ runtimeId: 'demo-project-1', snapshotId: 'after', entryId: expectedId });
    await expect(diff).toBeFocused();
    await page.keyboard.press('Escape');
    const neighbor = page.locator(`.file-row[data-focus-key="status:unstaged:${expectedId}.txt"]`);
    await expect(neighbor).toBeFocused();
    await expect(neighbor).toHaveAttribute('aria-pressed', 'true');
    await expect(diff).toContainText(`neighbor-${expectedId}`);
  });
}
