import { useState } from "react";
import { useNavigate, Link, useSearchParams } from "react-router-dom";
import { useAuth } from "../store/auth";
import { useI18n } from "../i18n";
import { Button } from "../components/Button";
import { Logo } from "../components/Logo";
import { ApiError } from "../api/client";

const INPUT_CLS =
  "mb-3 w-full rounded-[12px] border border-ink-100 bg-ink-50 px-4 py-2.5 text-sm outline-none transition-all duration-fast focus:border-ink-900 focus:bg-white focus:shadow-focus";

export function AuthPage({ mode }: { mode: "login" | "register" }) {
  const t = useI18n((s) => s.t);
  const login = useAuth((s) => s.login);
  const register = useAuth((s) => s.register);
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const next = searchParams.get("next") ?? "/";

  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [email, setEmail] = useState("");
  const [inviteCode, setInviteCode] = useState(searchParams.get("code") ?? "");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    if (!username.trim() || !password) {
      setError(t("auth.error.required"));
      return;
    }
    setLoading(true);
    try {
      if (mode === "login") {
        await login(username.trim(), password);
      } else {
        await register(username.trim(), password, email.trim() || undefined, inviteCode.trim());
      }
      navigate(next);
    } catch (err) {
      if (err instanceof ApiError && err.message === "invite code required") {
        setError(t("auth.inviteRequired"));
      } else {
        setError(err instanceof ApiError ? err.message : t("error.network"));
      }
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="flex w-full max-w-3xl animate-modal-up overflow-hidden rounded-[20px] border border-ink-100 bg-white shadow-float">
        {/* Brand side */}
        <div className="hidden w-2/5 flex-col justify-between border-r border-ink-100 bg-ink-50 p-8 sm:flex">
          <Logo size={46} className="rounded-[14px]" />
          <div>
            <h1 className="text-3xl font-bold leading-tight text-ink-900">{t("app.name")}</h1>
            <p className="mt-2 text-sm font-semibold text-ink-500">{t("app.tagline")}</p>
          </div>
          <p className="text-xs font-semibold text-ink-400">© NewChat</p>
        </div>

        {/* Form side */}
        <div className="flex-1 p-8">
          <div className="mb-6 flex items-center gap-3 sm:hidden">
            <Logo size={42} className="rounded-[12px]" />
            <div>
              <h1 className="text-xl font-bold text-ink-900">{t("app.name")}</h1>
              <p className="text-xs text-ink-500">{t("app.tagline")}</p>
            </div>
          </div>

          <h2 className="mb-4 text-xl font-bold text-ink-900">
            {mode === "login" ? t("auth.login") : t("auth.register")}
          </h2>

          <form onSubmit={onSubmit}>
            <label className="mb-1 block text-sm font-semibold text-ink-500">{t("auth.username")}</label>
            <input
              className={INPUT_CLS}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder={t("auth.username")}
              autoFocus
            />

            <label className="mb-1 block text-sm font-semibold text-ink-500">{t("auth.password")}</label>
            <input
              type="password"
              className={INPUT_CLS}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={t("auth.password")}
            />

            {mode === "register" && (
              <>
                <label className="mb-1 block text-sm font-semibold text-ink-500">{t("auth.inviteCode")}</label>
                <input
                  className={INPUT_CLS}
                  value={inviteCode}
                  onChange={(e) => setInviteCode(e.target.value)}
                  placeholder={t("auth.inviteCode")}
                />

                <label className="mb-1 block text-sm font-semibold text-ink-500">{t("auth.email")}</label>
                <input
                  className={INPUT_CLS}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={t("auth.email")}
                />
              </>
            )}

            {error && <p className="mb-3 text-sm font-semibold text-pop-red">{error}</p>}

            <Button type="submit" disabled={loading} className="w-full">
              {loading ? t("common.loading") : mode === "login" ? t("auth.loginBtn") : t("auth.registerBtn")}
            </Button>

            <p className="mt-4 text-center text-sm text-ink-500">
              <Link
                to={mode === "login" ? "/register" : "/login"}
                className="font-bold text-brand-500 transition-colors hover:text-brand-600"
              >
                {mode === "login" ? t("auth.noAccount") : t("auth.haveAccount")}
              </Link>
            </p>
          </form>
        </div>
      </div>
    </div>
  );
}
