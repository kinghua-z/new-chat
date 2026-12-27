import { create } from "zustand";
import {
  clearAccessToken,
  logoutRemote,
  refreshAccessToken,
  setAccessToken,
  http,
} from "../api/client";
import type { Principal, TokenResponse } from "../lib/types";
import { clearMessageCache } from "./messageCache";
import { clearInboxCache } from "./inboxCache";

interface AuthState {
  user: Principal | null;
  loading: boolean;
  initialized: boolean;
  login: (username: string, password: string) => Promise<void>;
  register: (username: string, password: string, email?: string, inviteCode?: string) => Promise<void>;
  logout: () => Promise<void>;
  loadMe: () => Promise<void>;
}

export const useAuth = create<AuthState>((set) => ({
  user: null,
  loading: false,
  initialized: false,

  async login(username, password) {
    const res = await http.post<TokenResponse>("/auth/token", { username, password });
    await clearMessageCache();
    clearInboxCache();
    setAccessToken(res.access_token);
    set({ user: res.principal });
  },

  async register(username, password, email, inviteCode) {
    const res = await http.post<TokenResponse>("/auth/register", {
      username,
      password,
      email,
      invite_code: inviteCode || undefined,
    });
    await clearMessageCache();
    clearInboxCache();
    setAccessToken(res.access_token);
    set({ user: res.principal });
  },

  async logout() {
    await logoutRemote();
    clearAccessToken();
    set({ user: null });
    clearInboxCache();
    void clearMessageCache();
  },

  async loadMe() {
    try {
      // 页面刷新后 access token 已从内存丢失，先用 httpOnly cookie 静默换新
      await refreshAccessToken();
      const me = await http.get<Principal>("/me");
      set({ user: me, initialized: true });
    } catch {
      set({ user: null, initialized: true });
    }
  },
}));
