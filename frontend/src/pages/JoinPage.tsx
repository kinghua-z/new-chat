import { useEffect, useState } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { http, ApiError } from "../api/client";
import { useI18n } from "../i18n";
import { useAuth } from "../store/auth";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Spinner } from "../components/Spinner";

export function JoinPage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const t = useI18n((s) => s.t);
  const user = useAuth((s) => s.user);
  const [searchParams] = useSearchParams();
  const reg = searchParams.get("reg");
  const [state, setState] = useState<"joining" | "done" | "error">("joining");
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!token) return;
    // 未登录 → 引导注册（带注册码则注册后回跳，否则去登录）
    if (!user) {
      const next = `/join/${encodeURIComponent(token)}`;
      if (reg) {
        navigate(`/register?code=${encodeURIComponent(reg)}&next=${encodeURIComponent(next)}`);
      } else {
        navigate("/login");
      }
      return;
    }
    (async () => {
      try {
        await http.post("/groups/join", { token });
        setState("done");
      } catch (e) {
        setState("error");
        setMessage(e instanceof ApiError ? e.message : t("error.network"));
      }
    })();
  }, [token, user, reg, navigate, t]);

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm animate-modal-up rounded-[20px] border border-ink-100 bg-white p-8 text-center shadow-float">
        <div
          className={`mx-auto mb-4 flex h-16 w-16 items-center justify-center rounded-full ${
            state === "done"
              ? "bg-pop-green text-white"
              : state === "error"
              ? "bg-pop-red text-white"
              : "bg-ink-50"
          }`}
        >
          {state === "joining" ? (
            <Spinner />
          ) : state === "done" ? (
            <Icon name="check" size={26} />
          ) : (
            <Icon name="close" size={26} />
          )}
        </div>
        <h1 className="text-lg font-bold text-ink-900">
          {state === "joining"
            ? t("common.loading")
            : state === "done"
            ? t("join.success")
            : t("error.network")}
        </h1>
        {message && <p className="mt-2 text-sm font-semibold text-pop-red">{message}</p>}
        <div className="mt-6 flex justify-center gap-2">
          {state !== "joining" && (
            <Button onClick={() => navigate("/")}>{t("join.goChat")}</Button>
          )}
        </div>
      </div>
    </div>
  );
}
