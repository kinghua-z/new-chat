const API_BASE = "/v1";

export class ApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

// access token 仅保存在内存中（页面刷新后丢失，靠 httpOnly cookie 静默换新），
// 避免落入 localStorage 被 XSS 读取。refresh token 由后端通过 httpOnly cookie 管理，
// 前端 JS 全程不可见。
let accessToken: string | null = null;

function getToken(): string | null {
  return accessToken;
}

export function setAccessToken(token: string) {
  accessToken = token;
}

export function clearAccessToken() {
  accessToken = null;
}

/// 用 httpOnly cookie 中的 refresh token 静默换取新的 access token（存内存）。
/// 成功返回 true；无有效 cookie 时返回 false 且清空内存 token。
export async function refreshAccessToken(): Promise<boolean> {
  const res = await fetch(`${API_BASE}/auth/refresh`, {
    method: "POST",
    credentials: "include",
  });
  if (!res.ok) {
    accessToken = null;
    return false;
  }
  const data = await res.json();
  if (data?.access_token) {
    accessToken = data.access_token;
    return true;
  }
  accessToken = null;
  return false;
}

/// 通知后端 revoke refresh token 并清空 httpOnly cookie（幂等，尽力而为）。
export async function logoutRemote(): Promise<void> {
  try {
    await fetch(`${API_BASE}/auth/logout`, {
      method: "POST",
      credentials: "include",
    });
  } catch {
    // 忽略网络错误，本地状态照常清理
  }
}

interface RequestOptions {
  method?: string;
  body?: unknown;
}

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });

  if (res.status === 204) return undefined as T;

  let data: any = null;
  const text = await res.text();
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { code: "internal", message: text } };
    }
  }

  if (!res.ok) {
    const code = data?.error?.code ?? "internal";
    const message = data?.error?.message ?? res.statusText;
    throw new ApiError(res.status, code, message);
  }

  return data as T;
}

export async function api<T>(path: string, options: RequestOptions = {}): Promise<T> {
  try {
    return await request<T>(path, options);
  } catch (e) {
    // access token 过期 -> 用 cookie 静默换新并重试一次（仅在已有 token 且非 refresh 本身时）
    if (e instanceof ApiError && e.status === 401 && path !== "/auth/refresh" && getToken()) {
      const refreshed = await refreshAccessToken();
      if (refreshed) return await request<T>(path, options);
    }
    throw e;
  }
}

export const http = {
  get: <T>(path: string) => api<T>(path),
  post: <T>(path: string, body?: unknown) => api<T>(path, { method: "POST", body }),
  put: <T>(path: string, body?: unknown) => api<T>(path, { method: "PUT", body }),
  patch: <T>(path: string, body?: unknown) => api<T>(path, { method: "PATCH", body }),
  delete: <T>(path: string) => api<T>(path, { method: "DELETE" }),
};

/** multipart 上传文件（不设置 Content-Type，由浏览器生成 boundary） */
export async function uploadFile<T>(path: string, file: File | Blob, filename?: string): Promise<T> {
  const form = new FormData();
  form.append("file", file, filename ?? (file instanceof File ? file.name : "file"));
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers["Authorization"] = `Bearer ${token}`;

  const res = await fetch(`${API_BASE}${path}`, { method: "POST", headers, body: form });
  const text = await res.text();
  let data: any = null;
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: { code: "internal", message: text } };
    }
  }
  if (!res.ok) {
    const code = data?.error?.code ?? "internal";
    const message = data?.error?.message ?? res.statusText;
    throw new ApiError(res.status, code, message);
  }
  return data as T;
}
