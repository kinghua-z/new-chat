import { test, expect, type Page } from "@playwright/test";

const TS = Date.now();

async function registerFreshUser(page: Page, prefix = "e2e"): Promise<string> {
  const username = `${prefix}_${TS}_${Math.random().toString(36).slice(2, 8)}`;
  await page.goto("/register");
  await page.getByPlaceholder("用户名").fill(username);
  await page.getByPlaceholder("密码").fill("secret123");
  await page.getByRole("button", { name: "创建账号" }).click();
  await expect(page).toHaveURL("/");
  return username;
}

async function login(page: Page, username: string, password = "secret123") {
  await page.goto("/login");
  await page.getByPlaceholder("用户名").fill(username);
  await page.getByPlaceholder("密码").fill(password);
  await page.getByRole("button", { name: "登录", exact: true }).click();
}

test.beforeEach(async ({ page }) => {
  // pin language to Chinese for deterministic selectors
  await page.addInitScript(() => localStorage.setItem("lang", "zh"));
});

test("注册 → 自动进入聊天主页（侧栏显示群聊）", async ({ page }) => {
  await registerFreshUser(page);
  await expect(page.getByText("群聊")).toBeVisible();
  await expect(page.getByText("选择或创建一个群开始聊天").first()).toBeVisible();
});

test("登录失败：错误密码停留在登录页并显示错误", async ({ page }) => {
  const username = await registerFreshUser(page);
  await page.getByTitle("退出登录").click();
  await expect(page).toHaveURL(/\/login/);

  await page.getByPlaceholder("用户名").fill(username);
  await page.getByPlaceholder("密码").fill("wrong-password");
  await page.getByRole("button", { name: "登录", exact: true }).click();

  await expect(page).toHaveURL(/\/login/);
  await expect(page.locator("p.text-red-500")).toBeVisible();
});

test("登录成功 → 进入聊天主页", async ({ page }) => {
  const username = await registerFreshUser(page);
  await page.getByTitle("退出登录").click();
  await expect(page).toHaveURL(/\/login/);
  await login(page, username);
  await expect(page).toHaveURL("/");
  await expect(page.getByText("群聊")).toBeVisible();
});

test("完整聊天流：建群 → 发消息 → 邀请真人", async ({ page }) => {
  await registerFreshUser(page);

  await page.getByRole("button", { name: "＋" }).click();
  await page.getByPlaceholder("群名称").fill(`测试群_${TS}`);
  await page.getByRole("button", { name: "创建群" }).click();
  const groupName = `测试群_${TS}`;
  await expect(page.getByText(groupName).first()).toBeVisible();

  const msg = `你好，这是端到端测试消息 ${TS}`;
  await page.getByPlaceholder("发送消息…").fill(msg);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText(msg)).toBeVisible();

  // 邀请真人：设置 → 邀请 → 邀请真人
  await page.getByRole("button", { name: "设置" }).click();
  await page.getByRole("button", { name: "添加群成员" }).click();
  await page.getByRole("button", { name: "邀请真人" }).click();
  await expect(page.getByText(/\/join\//)).toBeVisible();
});

test("语言切换：中文 ↔ English", async ({ page }) => {
  await registerFreshUser(page);
  await expect(page.getByText("群聊")).toBeVisible();

  await page.getByRole("button", { name: "EN" }).click();
  await expect(page.getByText("Groups")).toBeVisible();

  await page.getByRole("button", { name: "中" }).click();
  await expect(page.getByText("群聊")).toBeVisible();
});

test("登出 → 回到登录页", async ({ page }) => {
  await registerFreshUser(page);
  await page.getByTitle("退出登录").click();
  await expect(page).toHaveURL(/\/login/);
});

// 辅助：注册用户并创建一个群，返回 { username, groupName }
async function registerAndCreateGroup(page: Page, prefix = "e2e") {
  const username = await registerFreshUser(page, prefix);
  await page.getByRole("button", { name: "＋" }).click();
  const groupName = `测试群_${prefix}_${TS}`;
  await page.getByPlaceholder("群名称").fill(groupName);
  await page.getByRole("button", { name: "创建群" }).click();
  await expect(page.getByText(groupName).first()).toBeVisible();
  return { username, groupName };
}

// 辅助：创建 human 邀请链接并返回相对 join 路径（创建后关闭所有弹窗）
async function createHumanInvite(page: Page): Promise<string> {
  await page.getByRole("button", { name: "设置" }).click();
  await page.getByRole("button", { name: "添加群成员" }).click();
  await page.getByRole("button", { name: "邀请真人" }).click();
  const urlEl = page.getByText(/\/join\//);
  await expect(urlEl).toBeVisible();
  const url = (await urlEl.textContent())!.trim();
  await page.keyboard.press("Escape"); // 关闭邀请弹窗（Modal）
  await page.getByRole("button", { name: "关闭" }).click(); // 关闭设置分栏
  // 返回相对路径，避免 localhost / 127.0.0.1 跨 origin 丢失登录态
  return url.replace(/^https?:\/\/[^/]+/, "");
}

// 辅助：获取当前用户第一个群的 group_id（用于通过 API 创建 agent）
async function firstGroupId(page: Page): Promise<string> {
  const token = await page.evaluate(() => localStorage.getItem("access_token"));
  const res = await page.request.get("/v1/me/groups", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const data = await res.json();
  return data.groups[0].group_id;
}

test("群管理：改名 + 改主题 → 头部与侧栏同步更新", async ({ page }) => {
  const { groupName } = await registerAndCreateGroup(page);
  await page.getByRole("button", { name: "设置" }).click();
  const newName = `改名_${TS}`;
  await page.getByPlaceholder("群名称").fill(newName);
  await page.getByPlaceholder("主题（可选）").fill(`主题_${TS}`);
  await page.getByRole("button", { name: "保存" }).click();
  await expect(page.getByRole("heading", { name: newName })).toBeVisible();
  await expect(page.getByText(`主题_${TS}`)).toBeVisible();
  await expect(page.getByText(newName).first()).toBeVisible();
});

test("群设置：修改邀请权限 → 下拉项可切换并保存", async ({ page }) => {
  await registerAndCreateGroup(page);
  await page.getByRole("button", { name: "设置" }).click();
  const inviteSelect = page.locator("select").first();
  await inviteSelect.selectOption("all_members");
  await page.getByRole("button", { name: "保存" }).click();
  await page.getByRole("button", { name: "设置" }).click();
  await expect(page.locator("select").first()).toHaveValue("all_members");
});

test("群成员管理：成员列表 + 管理操作", async ({ page }) => {
  await registerAndCreateGroup(page);
  const joinUrl = await createHumanInvite(page);

  const page2 = await page.context().newPage();
  await page2.addInitScript(() => localStorage.setItem("lang", "zh"));
  const member2 = await registerFreshUser(page2, "member2");
  await page2.goto(joinUrl);
  await expect(page2.getByText(/Joined|已加入|加入/)).toBeVisible({ timeout: 15000 });
  await page2.close();

  await page.getByRole("button", { name: "设置" }).click();
  await expect(page.getByText(member2, { exact: true })).toBeVisible();
  await expect(page.getByText("真人 · 群主")).toBeVisible();
  // 展开 member2 的"更多"菜单，验证管理操作
  await page.getByRole("button", { name: "更多" }).click();
  await expect(page.getByRole("button", { name: "设为管理员" })).toBeVisible();
  await expect(page.getByRole("button", { name: "设为群主" })).toBeVisible();
  await expect(page.getByRole("button", { name: "移除" })).toBeVisible();
});

test("agent 管理：权限编辑 + 移除", async ({ page }) => {
  await registerAndCreateGroup(page);
  const gid = await firstGroupId(page);
  const token = await page.evaluate(() => localStorage.getItem("access_token"));
  const botName = `bot_${TS}`;
  await page.request.post(`/v1/groups/${gid}/agents`, {
    headers: { Authorization: `Bearer ${token}` },
    data: { name: botName },
  });

  await page.getByRole("button", { name: "设置" }).click();
  await expect(page.getByText(botName, { exact: true })).toBeVisible();

  // 编辑权限：取消"发送消息"
  await page.getByRole("button", { name: "更多" }).click();
  await page.getByRole("button", { name: "权限" }).click();
  await page.getByText("发送消息").click();
  await page.getByRole("button", { name: "保存" }).last().click();

  // 移除 agent
  await page.getByRole("button", { name: "更多" }).click();
  await page.getByRole("button", { name: "移除" }).click();
  await expect(page.getByText(botName, { exact: true })).not.toBeVisible();
});

test("多成员消息同步：两成员互见消息", async ({ page }) => {
  const owner = await registerAndCreateGroup(page, "owner");
  const joinUrl = await createHumanInvite(page);

  const pageB = await page.context().newPage();
  await pageB.addInitScript(() => localStorage.setItem("lang", "zh"));
  await registerFreshUser(pageB, "memberB");
  await pageB.goto(joinUrl);
  await expect(pageB.getByText(/Joined|已加入|加入/)).toBeVisible({ timeout: 15000 });
  await pageB.goto("/");
  await pageB.getByText(owner.groupName).first().click();
  await expect(pageB.getByRole("heading", { name: owner.groupName })).toBeVisible();

  const msgFromB = `来自B的消息_${TS}`;
  await pageB.getByPlaceholder("发送消息…").fill(msgFromB);
  await pageB.getByRole("button", { name: "发送" }).click();
  await expect(pageB.getByText(msgFromB)).toBeVisible();

  await page.getByRole("heading", { name: owner.groupName }).click();
  await expect(page.getByText(msgFromB)).toBeVisible({ timeout: 15000 });

  const msgFromOwner = `来自owner的消息_${TS}`;
  await page.getByPlaceholder("发送消息…").fill(msgFromOwner);
  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText(msgFromOwner)).toBeVisible();
  await expect(pageB.getByText(msgFromOwner)).toBeVisible({ timeout: 15000 });
  await pageB.close();
});
