import { useEffect, useState } from "react";
import { useParams, useNavigate, useSearchParams } from "react-router-dom";
import { http, ApiError } from "../api/client";
import { useAuth } from "../store/auth";
import { useI18n } from "../i18n";
import { Button } from "../components/Button";
import { Icon } from "../components/Icon";
import { Logo } from "../components/Logo";
import { Spinner } from "../components/Spinner";
import { showToast } from "../components/Toast";

type State = "loading" | "ready" | "sent" | "already" | "invalid";

export function FriendInvitePage() {
  const { token } = useParams<{ token: string }>();
  const navigate = useNavigate();
  const t = useI18n((s) => s.t);
  const user = useAuth((s) => s.user);
  const [searchParams] = useSearchParams();
  const reg = searchParams.get("reg");

  const [ownerName, setOwnerName] = useState("");
  const [state, setState] = useState<State>("loading");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!token) return;
    http
      .get<{ owner: { id: string; name: string } }>(`/personal-links/${token}`)
      .then((res) => {
        setOwnerName(res.owner.name);
        setState("ready");
      })
      .catch(() => setState("invalid"));
  }, [token]);

  async function accept() {
    if (!token || submitting) return;
    if (!user) {
      const next = `/p/${encodeURIComponent(token)}`;
      if (reg) {
        navigate(`/register?code=${encodeURIComponent(reg)}&next=${encodeURIComponent(next)}`);
      } else {
        navigate("/login");
      }
      return;
    }
    setSubmitting(true);
    try {
      await http.post(`/personal-links/${token}/accept`);
      setState("sent");
      showToast(t("friend.requestSent"));
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) {
        setState("already");
      } else if (e instanceof ApiError && e.status === 404) {
        setState("invalid");
      } else {
        showToast(t("error.network"));
      }
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="flex min-h-full items-center justify-center p-6">
      <div className="w-full max-w-sm animate-modal-up rounded-[20px] border border-ink-100 bg-white p-8 text-center shadow-float">
        <div className="mx-auto mb-4 flex justify-center">
          <Logo size={56} className="rounded-[16px]" />
        </div>

        {state === "loading" ? (
          <div className="flex justify-center py-2"><Spinner /></div>
        ) : state === "invalid" ? (
          <>
            <div className="mx-auto mb-3 flex h-14 w-14 items-center justify-center rounded-full bg-ink-50 text-ink-400">
              <Icon name="link" size={24} />
            </div>
            <h1 className="text-lg font-bold text-ink-900">{t("friend.linkInvalid")}</h1>
          </>
        ) : (
          <>
            <h1 className="text-lg font-bold text-ink-900">
              <span className="text-brand-500">{ownerName}</span> {t("friend.inviteSuffix")}
            </h1>
            <div className="mt-6">
              {state === "ready" && (
                <Button className="w-full" onClick={accept} disabled={submitting}>
                  {submitting ? t("common.loading") : t("friend.acceptInvite")}
                </Button>
              )}
              {(state === "sent" || state === "already") && (
                <>
                  <p className="mb-4 flex items-center justify-center gap-2 text-sm font-semibold text-pop-green">
                    <Icon name="check" size={15} />
                    {state === "sent" ? t("friend.requestSent") : t("friend.alreadyFriends")}
                  </p>
                  <Button className="w-full" onClick={() => navigate("/")}>
                    {t("join.goChat")}
                  </Button>
                </>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
