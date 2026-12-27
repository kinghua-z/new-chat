import { useEffect } from "react";
import { Routes, Route, Navigate } from "react-router-dom";
import { useAuth } from "./store/auth";
import { AuthPage } from "./pages/AuthPage";
import { ChatLayout } from "./pages/ChatLayout";
import { HomePage } from "./pages/HomePage";
import { JoinPage } from "./pages/JoinPage";
import { FriendInvitePage } from "./pages/FriendInvitePage";
import { InstallPage } from "./pages/InstallPage";
import { DocsPage } from "./pages/DocsPage";
import { Spinner } from "./components/Spinner";
import { ToastHost } from "./components/Toast";

export default function App() {
  const user = useAuth((s) => s.user);
  const initialized = useAuth((s) => s.initialized);
  const loadMe = useAuth((s) => s.loadMe);

  useEffect(() => {
    loadMe();
  }, [loadMe]);

  if (!initialized) {
    return (
      <div className="flex min-h-full items-center justify-center">
        <Spinner />
      </div>
    );
  }

  return (
    <>
      <Routes>
        <Route path="/login" element={<AuthPage mode="login" />} />
        <Route path="/register" element={<AuthPage mode="register" />} />
        <Route path="/join/:token" element={<JoinPage />} />
        <Route path="/p/:token" element={<FriendInvitePage />} />
        <Route path="/install" element={<InstallPage />} />
        <Route path="/docs" element={<DocsPage />} />
        <Route path="/" element={user ? <ChatLayout /> : <HomePage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
      <ToastHost />
    </>
  );
}
