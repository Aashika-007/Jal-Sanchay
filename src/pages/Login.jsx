import React, { useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";

function GoogleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M23.745 12.27c0-.7-.06-1.4-.19-2.07H12v4.51h6.6c-.29 1.52-1.14 2.82-2.4 3.68v3.05h3.88c2.27-2.09 3.665-5.17 3.665-9.17Z"
      />
      <path
        fill="#34A853"
        d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.88-3.05c-1.08.72-2.45 1.16-4.05 1.16-3.12 0-5.77-2.11-6.72-4.96H1.29v3.14C3.26 21.3 7.31 24 12 24Z"
      />
      <path
        fill="#FBBC05"
        d="M5.28 14.24c-.24-.72-.38-1.49-.38-2.24s.14-1.52.38-2.24V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.99-3.14Z"
      />
      <path
        fill="#EA4335"
        d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.99 3.14c.95-2.85 3.6-4.96 6.72-4.96Z"
      />
    </svg>
  );
}

function formatTimestamp(ts) {
  if (!ts) return "Just now";
  const date = typeof ts.toDate === "function" ? ts.toDate() : new Date(ts);
  if (Number.isNaN(date.getTime())) return "Just now";
  return date.toLocaleString();
}

export default function Login() {
  const {
    user,
    loginActivity,
    loading: authLoading,
    needsEmailVerification,
    pendingEmail,
    loginWithGoogle,
    login,
    resendVerificationEmail,
    refreshVerificationStatus,
    resetPassword,
    logout,
  } = useAuth();

  const navigate = useNavigate();
  const location = useLocation();
  const fromPath = location.state?.from?.pathname;

  const [form, setForm] = useState({ email: "", password: "" });
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [submitting, setSubmitting] = useState(false);

  // Auto-redirect in real time if user arrived from a protected route and signs in
  useEffect(() => {
    if (user && fromPath) {
      navigate(fromPath, { replace: true });
    }
  }, [user, fromPath, navigate]);

  const handleChange = (e) =>
    setForm((prev) => ({ ...prev, [e.target.name]: e.target.value }));

  const handleGoogleSignIn = async () => {
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      await loginWithGoogle();
      navigate(fromPath || "/dashboard", { replace: true });
    } catch (err) {
      setError(err.message || "Google sign-in failed.");
    } finally {
      setSubmitting(false);
    }
  };


  const handleEmailSubmit = async (e) => {
    e.preventDefault();
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      await login(form.email, form.password);
      navigate(fromPath || "/dashboard", { replace: true });
    } catch (err) {
      setError(err.message || "Login failed. Please check your credentials.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async () => {
    setError("");
    setNotice("");
    if (!form.email.trim()) {
      setError("Enter your email address first to receive a reset link.");
      return;
    }
    setSubmitting(true);
    try {
      await resetPassword(form.email);
      setNotice(`Password reset email sent to ${form.email.trim()}.`);
    } catch (err) {
      setError(err.message || "Could not send password reset email.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="min-h-screen flex items-center justify-center p-4 sm:p-6"
      style={{
        background: "linear-gradient(135deg, #061b32 0%, #0b4d78 55%, #145374 100%)",
      }}
    >
      <div
        className="w-full max-w-[440px] bg-white rounded-2xl p-5 sm:px-8 sm:py-9"
        style={{
          boxShadow: "0 20px 50px rgba(4, 18, 34, 0.35)",
        }}
      >
        <div className="mb-5 flex flex-wrap justify-between items-center gap-2">
          <Link to="/" style={{ color: "#0b4d78", fontSize: "0.85rem", fontWeight: 600 }}>
            ← Back to Home
          </Link>
          <span
            style={{
              fontSize: "0.75rem",
              fontWeight: 700,
              color: "#166534",
              background: "#dcfce7",
              padding: "4px 10px",
              borderRadius: "999px",
            }}
          >
            Real-Time Auth
          </span>
        </div>

        {authLoading ? (
          <div style={{ padding: "32px 0", textAlign: "center", color: "#536878" }}>
            Synchronizing authentication state…
          </div>
        ) : user ? (
          <div>
            <h1 style={{ color: "#061b32", margin: "0 0 6px", fontSize: "1.55rem", fontWeight: 700 }}>
              Signed In
            </h1>
            <p style={{ color: "#536878", margin: "0 0 20px", fontSize: "0.9rem" }}>
              Your account is verified and synced in real time with Firestore.
            </p>

            <div
              style={{
                border: "1px solid #d0e2f2",
                background: "#f4f9fd",
                borderRadius: "12px",
                padding: "16px",
                marginBottom: "18px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "10px" }}>
                {user.photoURL ? (
                  <img
                    src={user.photoURL}
                    alt={user.displayName}
                    style={{ width: "44px", height: "44px", borderRadius: "50%", objectFit: "cover" }}
                  />
                ) : (
                  <div
                    style={{
                      width: "44px",
                      height: "44px",
                      borderRadius: "50%",
                      background: "#0b4d78",
                      color: "#fff",
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "center",
                      fontWeight: 700,
                    }}
                  >
                    {(user.displayName || "U").slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div>
                  <div style={{ fontWeight: 700, color: "#061b32" }}>{user.displayName}</div>
                  <div style={{ fontSize: "0.84rem", color: "#536878" }}>
                    {user.email}
                  </div>
                </div>
              </div>
              <div className="text-[0.78rem] text-[#0b4d78] flex flex-wrap justify-between gap-2">
                <span>
                  Provider:{" "}
                  <strong>
                    {user.authProvider === "google.com"
                      ? "Google / Gmail"
                      : "Email"}
                  </strong>
                </span>
                <span>Logins: {user.loginCount || 1}</span>
              </div>
            </div>

            {loginActivity.length > 0 && (
              <div style={{ marginBottom: "18px" }}>
                <div style={{ fontSize: "0.78rem", fontWeight: 700, color: "#334155", marginBottom: "8px", textTransform: "uppercase", letterSpacing: "0.04em" }}>
                  Recent Verified Sessions
                </div>
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {loginActivity.slice(0, 3).map((item) => (
                    <div
                      key={item.id}
                      style={{
                        fontSize: "0.78rem",
                        color: "#475569",
                        background: "#f8fafc",
                        border: "1px solid #e2e8f0",
                        borderRadius: "8px",
                        padding: "8px 10px",
                        display: "flex",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        gap: "4px 8px",
                      }}
                    >
                      <span className="break-words">{item.deviceSummary}</span>
                      <span className="text-slate-500">{formatTimestamp(item.signedInAt)}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <button
              type="button"
              onClick={() => navigate("/dashboard")}
              style={primaryBtnStyle}
            >
              Continue to Dashboard →
            </button>
            <button
              type="button"
              onClick={logout}
              style={{
                ...secondaryBtnStyle,
                marginTop: "10px",
              }}
            >
              Sign out
            </button>
          </div>
        ) : needsEmailVerification ? (
          <div>
            <h1 style={{ color: "#061b32", margin: "0 0 8px", fontSize: "1.6rem", fontWeight: 700 }}>
              Verify Your Email
            </h1>
            <p style={{ color: "#536878", marginBottom: "18px", fontSize: "0.92rem" }}>
              Click the verification link sent to <strong>{pendingEmail}</strong>, then continue.
            </p>
            {error && <div role="alert" style={errorBoxStyle}>{error}</div>}
            {notice && <div role="status" style={noticeBoxStyle}>{notice}</div>}
            <button
              type="button"
              disabled={submitting}
              onClick={async () => {
                setError("");
                setSubmitting(true);
                try {
                  await refreshVerificationStatus();
                  navigate(fromPath || "/dashboard", { replace: true });
                } catch (err) {
                  setError(err.message);
                } finally {
                  setSubmitting(false);
                }
              }}
              style={primaryBtnStyle}
            >
              {submitting ? "Checking…" : "I've Verified — Continue"}
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={async () => {
                setError("");
                setSubmitting(true);
                try {
                  await resendVerificationEmail();
                  setNotice("Verification email resent.");
                } catch (err) {
                  setError(err.message);
                } finally {
                  setSubmitting(false);
                }
              }}
              style={{ ...secondaryBtnStyle, marginTop: "10px" }}
            >
              Resend Verification Link
            </button>
            <button
              type="button"
              onClick={logout}
              style={{ ...secondaryBtnStyle, marginTop: "10px" }}
            >
              Sign out
            </button>
          </div>
        ) : (
          <div>
            <h1
              style={{
                color: "#0b4d78",
                margin: "0 0 6px",
                fontSize: "1.75rem",
                fontWeight: "700",
              }}
            >
              Sign In
            </h1>
            <p style={{ color: "#536878", margin: "0 0 22px", fontSize: "0.92rem" }}>
              Access Jal Sanchay with Google / Gmail or verified Email
            </p>

            <button
              type="button"
              onClick={handleGoogleSignIn}
              disabled={submitting}
              style={{
                width: "100%",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                gap: "10px",
                padding: "12px 16px",
                borderRadius: "10px",
                border: "1px solid #cbd5e1",
                background: "#fff",
                color: "#0f172a",
                fontWeight: 700,
                fontSize: "0.95rem",
                cursor: submitting ? "not-allowed" : "pointer",
                boxShadow: "0 2px 6px rgba(15, 23, 42, 0.06)",
              }}
            >
              <GoogleIcon />
              {submitting ? "Connecting…" : "Continue with Google / Gmail"}
            </button>

            <div className="flex items-center gap-2.5 my-[18px] text-[#64748b] text-[0.7rem] sm:text-[0.78rem] font-semibold">
              <span style={{ flex: 1, height: "1px", background: "#e2e8f0" }} />
              <span className="whitespace-nowrap text-center">OR SIGN IN WITH EMAIL</span>
              <span style={{ flex: 1, height: "1px", background: "#e2e8f0" }} />
            </div>

            {error && <div role="alert" style={errorBoxStyle}>{error}</div>}
            {notice && <div role="status" style={noticeBoxStyle}>{notice}</div>}

            <form onSubmit={handleEmailSubmit} style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
              <label style={labelStyle}>
                Email
                <input
                  type="email"
                  name="email"
                  value={form.email}
                  onChange={handleChange}
                  required
                  autoComplete="email"
                  placeholder="you@institution.edu"
                  style={inputStyle}
                />
              </label>

              <label style={labelStyle}>
                Password
                <input
                  type="password"
                  name="password"
                  value={form.password}
                  onChange={handleChange}
                  required
                  autoComplete="current-password"
                  placeholder="••••••••"
                  style={inputStyle}
                />
              </label>

              <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                  type="button"
                  onClick={handleForgotPassword}
                  style={{
                    background: "none",
                    border: "none",
                    color: "#0b4d78",
                    fontSize: "0.84rem",
                    fontWeight: 600,
                    cursor: "pointer",
                    padding: 0,
                  }}
                >
                  Forgot password?
                </button>
              </div>

              <button type="submit" disabled={submitting} style={primaryBtnStyle}>
                {submitting ? "Signing in…" : "Sign In"}
              </button>
            </form>

            <p style={{ textAlign: "center", marginTop: "22px", fontSize: "0.9rem", color: "#536878" }}>
              Don&apos;t have an account?{" "}
              <Link to="/register" style={{ color: "#0b4d78", fontWeight: "700" }}>
                Create Account
              </Link>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const labelStyle = {
  display: "flex",
  flexDirection: "column",
  gap: "6px",
  fontSize: "0.88rem",
  fontWeight: 600,
  color: "#1e293b",
};

const inputStyle = {
  border: "1px solid #cbd5e1",
  borderRadius: "8px",
  padding: "11px 14px",
  fontSize: "16px",
  outline: "none",
  color: "#0f172a",
};

const primaryBtnStyle = {
  width: "100%",
  background: "#0b4d78",
  color: "#fff",
  border: "none",
  borderRadius: "8px",
  padding: "12px",
  fontSize: "0.96rem",
  fontWeight: "600",
  cursor: "pointer",
};

const secondaryBtnStyle = {
  width: "100%",
  background: "#f8fafc",
  color: "#0b4d78",
  border: "1px solid #cbd5e1",
  borderRadius: "8px",
  padding: "10px",
  fontSize: "0.9rem",
  fontWeight: "600",
  cursor: "pointer",
};


const errorBoxStyle = {
  background: "#fef2f2",
  border: "1px solid #fecaca",
  color: "#b91c1c",
  borderRadius: "8px",
  padding: "10px 14px",
  marginBottom: "14px",
  fontSize: "0.86rem",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};

const noticeBoxStyle = {
  background: "#ecfdf5",
  border: "1px solid #a7f3d0",
  color: "#065f46",
  borderRadius: "8px",
  padding: "10px 14px",
  marginBottom: "14px",
  fontSize: "0.86rem",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};
