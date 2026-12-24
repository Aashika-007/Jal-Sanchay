import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import "../styles/homepage.css";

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

export default function Hero() {
  const navigate = useNavigate();
  const {
    user,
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

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const handleGoogleSignIn = async () => {
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      await loginWithGoogle();
      navigate("/dashboard");
    } catch (err) {
      setError(err.message || "Google sign-in failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleEmailLogin = async (e) => {
    e.preventDefault();
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      await login(email, password);
      navigate("/dashboard");
    } catch (err) {
      setError(err.message || "Sign in failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleForgotPassword = async (e) => {
    e.preventDefault();
    setError("");
    setNotice("");
    if (!email.trim()) {
      setError("Enter your email address above first to reset your password.");
      return;
    }
    setSubmitting(true);
    try {
      await resetPassword(email);
      setNotice(`Password reset link sent to ${email.trim()}.`);
    } catch (err) {
      setError(err.message || "Could not send password reset email.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendVerification = async () => {
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      await resendVerificationEmail();
      setNotice("Verification email resent. Check your inbox.");
    } catch (err) {
      setError(err.message || "Could not resend verification email.");
    } finally {
      setSubmitting(false);
    }
  };

  const handleConfirmVerification = async () => {
    setError("");
    setNotice("");
    setSubmitting(true);
    try {
      await refreshVerificationStatus();
      navigate("/dashboard");
    } catch (err) {
      setError(err.message || "Verification not confirmed yet.");
    } finally {
      setSubmitting(false);
    }
  };

  const providerLabel =
    user?.authProvider === "google.com" ? "Google / Gmail Verified" : "Email Verified";

  return (
    <section className="hero" id="home">
      <div className="hero-content">
        {/* Left — headline + CTA */}
        <div>
          <div className="eyebrow">
            <span className="pulse"></span>
            National Development Mission Research
          </div>

          <h1>
            An Impact Analysis Platform for
            <br />
            developmental initiatives.
          </h1>

          <p className="lede">
            A geospatial decision-support system for monitoring farm ponds,
            understanding temporal change, and assessing sustainable development
            outcomes through satellite intelligence.
          </p>

          <div className="hero-actions">
            <a
              className="button ghost"
              href="#capabilities"
              style={{ fontFamily: "Georgia, serif" }}
            >
              Explore capabilities
            </a>
            <a
              className="button ghost"
              href="#about"
              style={{ fontFamily: "Georgia, serif" }}
            >
              Our research
            </a>
          </div>

          <div className="statline">
            <div>
              <b>03</b>
              <span>Satellite data sources</span>
            </div>
            <div>
              <b>05+</b>
              <span>Geospatial analysis layers</span>
            </div>
            <div>
              <b>17</b>
              <span>SDG goals in view</span>
            </div>
          </div>
        </div>

        {/* Right — real-time secure login card */}
        <aside className="login-card">
          {authLoading ? (
            <div style={{ padding: "24px 0", textAlign: "center", color: "#d4e6e8" }}>
              Restoring verified session…
            </div>
          ) : user ? (
            <div>
              <h2>Authenticated Session</h2>
              <p style={{ marginBottom: "18px" }}>
                Real-time verified access to Jal Sanchay.
              </p>

              <div
                style={{
                  background: "rgba(255, 255, 255, 0.1)",
                  border: "1px solid rgba(189, 238, 200, 0.35)",
                  borderRadius: "14px",
                  padding: "16px",
                  marginBottom: "18px",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: "12px", marginBottom: "10px" }}>
                  {user.photoURL ? (
                    <img
                      src={user.photoURL}
                      alt={user.displayName}
                      style={{
                        width: "42px",
                        height: "42px",
                        borderRadius: "50%",
                        objectFit: "cover",
                        border: "2px solid #bdeec8",
                      }}
                    />
                  ) : (
                    <div
                      style={{
                        width: "42px",
                        height: "42px",
                        borderRadius: "50%",
                        background: "#bdeec8",
                        color: "#073528",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        fontWeight: 700,
                      }}
                    >
                      {(user.displayName || "R").slice(0, 1).toUpperCase()}
                    </div>
                  )}
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 700, fontSize: "1rem", color: "#fff" }}>
                      {user.displayName}
                    </div>
                    <div
                      style={{
                        fontSize: "0.8rem",
                        color: "#d4e6e8",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                      }}
                    >
                      {user.email}
                    </div>
                  </div>
                </div>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    fontSize: "0.75rem",
                    color: "#bdeec8",
                    paddingTop: "8px",
                    borderTop: "1px solid rgba(255, 255, 255, 0.14)",
                  }}
                >
                  <span>{providerLabel}</span>
                  <span>Sign-ins: {user.loginCount || 1}</span>
                </div>
              </div>

              <button
                type="button"
                className="button primary"
                onClick={() => navigate("/dashboard")}
              >
                Open Research Dashboard →
              </button>

              <button
                type="button"
                className="button ghost"
                style={{ marginTop: "10px", width: "100%" }}
                onClick={logout}
              >
                Sign out
              </button>
            </div>
          ) : needsEmailVerification ? (
            <div>
              <h2>Verify your email</h2>
              <p>
                A verification link was sent to{" "}
                <strong style={{ color: "#fff" }}>{pendingEmail}</strong>. Verify your
                inbox to activate database access.
              </p>

              {error && (
                <div role="alert" style={alertErrorStyle}>
                  {error}
                </div>
              )}
              {notice && (
                <div role="status" style={alertSuccessStyle}>
                  {notice}
                </div>
              )}

              <button
                type="button"
                className="button primary"
                disabled={submitting}
                onClick={handleConfirmVerification}
              >
                {submitting ? "Checking…" : "I've Verified — Continue →"}
              </button>
              <button
                type="button"
                className="button ghost"
                style={{ marginTop: "10px", width: "100%" }}
                disabled={submitting}
                onClick={handleResendVerification}
              >
                Resend verification link
              </button>
              <button
                type="button"
                className="button ghost"
                style={{ marginTop: "10px", width: "100%" }}
                onClick={logout}
              >
                Use another account
              </button>
            </div>
          ) : (
            <div>
              <h2>Secure Sign In</h2>
              <p style={{ marginBottom: "16px" }}>
                Sign in with Google / Gmail or verified Email.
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
                  border: "none",
                  background: "#ffffff",
                  color: "#0f172a",
                  fontWeight: 700,
                  fontSize: "0.92rem",
                  cursor: submitting ? "not-allowed" : "pointer",
                  boxShadow: "0 6px 18px rgba(0, 0, 0, 0.2)",
                }}
              >
                <GoogleIcon />
                {submitting ? "Connecting…" : "Continue with Google / Gmail"}
              </button>

              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  margin: "14px 0",
                  color: "rgba(212, 230, 232, 0.75)",
                  fontSize: "0.75rem",
                }}
              >
                <span style={{ flex: 1, height: "1px", background: "rgba(255,255,255,0.22)" }} />
                OR SIGN IN WITH EMAIL
                <span style={{ flex: 1, height: "1px", background: "rgba(255,255,255,0.22)" }} />
              </div>

              {error && (
                <div role="alert" style={alertErrorStyle}>
                  {error}
                </div>
              )}
              {notice && (
                <div role="status" style={alertSuccessStyle}>
                  {notice}
                </div>
              )}

              <form onSubmit={handleEmailLogin}>
                <label className="field">
                  <span>Email address</span>
                  <input
                    type="email"
                    placeholder="name@institution.edu"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    autoComplete="email"
                    required
                  />
                </label>

                <label className="field">
                  <span>Password</span>
                  <input
                    type="password"
                    placeholder="••••••••"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    required
                  />
                </label>

                <div className="card-meta" style={{ margin: "10px 0 14px" }}>
                  <span style={{ opacity: 0.85 }}>Verified access</span>
                  <button
                    type="button"
                    onClick={handleForgotPassword}
                    style={{
                      background: "none",
                      border: "none",
                      color: "#bff0c6",
                      cursor: "pointer",
                      padding: 0,
                      font: "inherit",
                    }}
                  >
                    Forgot password?
                  </button>
                </div>

                <button
                  className="button primary"
                  type="submit"
                  disabled={submitting}
                >
                  {submitting ? "Signing in..." : "Secure sign in →"}
                </button>
              </form>

              <div className="register">
                New research collaborator?{" "}
                <Link to="/register">Create an account</Link>
              </div>
            </div>
          )}
        </aside>
      </div>
    </section>
  );
}

const alertErrorStyle = {
  background: "rgba(220, 38, 38, 0.24)",
  border: "1px solid rgba(248, 113, 113, 0.55)",
  color: "#fecaca",
  borderRadius: "8px",
  padding: "8px 12px",
  fontSize: "0.8rem",
  marginBottom: "10px",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};

const alertSuccessStyle = {
  background: "rgba(45, 155, 111, 0.28)",
  border: "1px solid rgba(189, 238, 200, 0.55)",
  color: "#d1fae5",
  borderRadius: "8px",
  padding: "8px 12px",
  fontSize: "0.8rem",
  marginBottom: "10px",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};