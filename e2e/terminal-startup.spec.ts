import { test, expect } from "./fixtures/tauriMock";

test("the first PTY screen survives lazy mounting and typed commands receive output", async ({ page, repo }) => {
  repo.writeFile("README.md", "# terminal\n");
  repo.commit("initial");
  await page.goto("/");
  await page.locator(".rt-dash").click();
  await page.locator(".rt-db-add").click();
  // The Dashboard tab stays up (search focused) until the repo has loaded.
  await expect(page.locator(".rt-dash-pane")).toHaveCount(0);
  await expect(page.locator("#cntLocal")).toHaveText("1");

  // Only the PTY IPC is synthetic. Real xterm.js, lazy mounting, keyboard
  // handling, listener registration and controller state all run unchanged.
  await page.evaluate(() => {
    const w = window as any;
    const invoke = w.__TAURI_INTERNALS__.invoke;
    let sequence = 0;
    let active = "";
    w.__terminalWrites = [];
    w.__TAURI_INTERNALS__.invoke = async (cmd: string, args: any) => {
      if (cmd === "terminal_spawn") {
        active = `pty-${++sequence}`;
        // The backend is allowed to emit before returning the session id.
        w.__e2eEmit("terminal-output", { id: active, data: btoa(`gitcat_${sequence}$ `) });
        return active;
      }
      if (cmd === "terminal_write") {
        w.__terminalWrites.push(args.data);
        w.__e2eEmit("terminal-output", {
          id: active,
          data: btoa(args.data === "\r" ? "\r\nPTY_REPLY\r\ngitcat$ " : args.data),
        });
        return null;
      }
      if (cmd === "terminal_resize" || cmd === "terminal_kill") return null;
      if (cmd === "list_wsl_distros") return [];
      return invoke(cmd, args);
    };
  });

  await page.keyboard.press("Control+k");
  await page.locator("#cmdkInput").fill("Open Terminal");
  await page.locator(".cmdk-row").filter({ hasText: "Open Terminal" }).first().click();
  const screen = page.locator(".term-drawer .xterm-rows");
  await expect(screen).toContainText("gitcat_1$");
  const input = page.locator(".term-xterm .xterm-helper-textarea");
  await expect(input).toBeFocused();
  await page.locator(".term-xterm").click({ position: { x: 20, y: 12 } });
  await expect(input).toBeFocused();
  await page.keyboard.type("echo ping");
  await page.keyboard.press("Enter");
  await expect(screen).toContainText("PTY_REPLY");
  expect(await page.evaluate(() => (window as any).__terminalWrites.join(""))).toContain("echo ping\r");

  await page.locator(".term-x").click();
  await expect(page.locator(".term-drawer")).not.toHaveClass(/\bon\b/);
  await page.keyboard.press("Control+k");
  await page.locator("#cmdkInput").fill("Open Terminal");
  await page.locator(".cmdk-row").filter({ hasText: "Open Terminal" }).first().click();
  await expect(screen).toContainText("gitcat_2$");
  await expect(screen).not.toContainText("PTY_REPLY");
});
