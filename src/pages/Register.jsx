import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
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

export default function Register() {
  const {
    user,
    loginWithGoogle,
    register,
    needsEmailVerification,
    pendingEmail,
    resendVerificationEmail,
    refreshVerificationStatus,
    logout,
  } = useAuth();

  const navigate = useNavigate();

  const [formData, setFormData] = useState({
    name: "",
    email: "",
    password: "",
    confirm: "",
  });

  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (user) {
      navigate("/dashboard", { replace: true });
    }
  }, [user, navigate]);

  const handleChange = (e) => {
    setFormData((prev) => ({
      ...prev,
      [e.target.name]: e.target.value,
    }));
  };

  const handleGoogleSignUp = async () => {
    setError("");
    setNotice("");
    setLoading(true);
    try {
      await loginWithGoogle();
      navigate("/dashboard", { replace: true });
    } catch (err) {
      setError(err.message || "Google sign-up failed.");
    } finally {
      setLoading(false);
    }
  };


  const handleEmailRegister = async (e) => {
    e.preventDefault();
    setError("");
    setNotice("");

    if (formData.password !== formData.confirm) {
      setError("Passwords do not match.");
      return;
    }

    if (
      formData.password.length < 8 ||
      !/[A-Za-z]/.test(formData.password) ||
      !/\d/.test(formData.password)
    ) {
      setError(
        "Password must be at least 8 characters and include both letters and numbers."
      );
      return;
    }

    setLoading(true);
    try {
      const res = await register(
        formData.name,
        formData.email,
        formData.password
      );
      if (res?.verificationSent) {
        setNotice(
          `Verification link sent to ${res.email}. Please check your inbox and confirm.`
        );
      }
    } catch (err) {
      setNotice("");
      setError(err.message || "Registration failed.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div
      className="min-h-screen flex justify-center items-center p-4 sm:p-6"
      style={{
        background: "linear-gradient(135deg, #061b32 0%, #0b4d78 55%, #145374 100%)",
      }}
    >
      <div
        className="w-full max-w-[440px] bg-white p-5 sm:px-8 sm:py-9 rounded-2xl"
        style={{
          boxShadow: "0 20px 50px rgba(4, 18, 34, 0.35)",
        }}
      >
        <div className="mb-[18px] flex flex-wrap justify-between items-center gap-2">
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
            Verified Onboarding
          </span>
        </div>

        {needsEmailVerification ? (
          <div>
            <h2 style={{ color: "#0b4d78", margin: "0 0 8px" }}>
              Verify Your Email
            </h2>
            <p style={{ color: "#536878", marginBottom: "18px", fontSize: "0.92rem" }}>
              We sent a verification link to <strong>{pendingEmail}</strong>. Click
              the link in your email to activate your Jal Sanchay workspace.
            </p>
            {error && <div role="alert" style={errorBoxStyle}>{error}</div>}
            {notice && <div role="status" style={noticeBoxStyle}>{notice}</div>}
            <button
              type="button"
              disabled={loading}
              style={buttonStyle}
              onClick={async () => {
                setError("");
                setNotice("");
                setLoading(true);
                try {
                  await refreshVerificationStatus();
                  navigate("/dashboard", { replace: true });
                } catch (err) {
                  setNotice("");
                  setError(err.message);
                } finally {
                  setLoading(false);
                }
              }}
            >
              {loading ? "Checking…" : "I've Verified — Continue →"}
            </button>
            <button
              type="button"
              disabled={loading}
              style={{ ...secondaryBtnStyle, marginTop: "10px" }}
              onClick={async () => {
                setError("");
                setNotice("");
                setLoading(true);
                try {
                  await resendVerificationEmail();
                  setNotice("Verification email resent.");
                } catch (err) {
                  setError(err.message);
                } finally {
                  setLoading(false);
                }
              }}
            >
              Resend Verification Email
            </button>
            <button
              type="button"
              style={{ ...secondaryBtnStyle, marginTop: "10px" }}
              onClick={logout}
            >
              Use another method
            </button>
          </div>
        ) : (
          <div>
            <h2 style={{ color: "#0b4d78", margin: "0 0 6px", fontSize: "1.65rem" }}>
              Create Account
            </h2>
            <p style={{ color: "#536878", margin: "0 0 20px", fontSize: "0.92rem" }}>
              Join Jal Sanchay with Google / Gmail or Email
            </p>

            <button
              type="button"
              onClick={handleGoogleSignUp}
              disabled={loading}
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
                cursor: loading ? "not-allowed" : "pointer",
                boxShadow: "0 2px 6px rgba(15, 23, 42, 0.06)",
              }}
            >
              <GoogleIcon />
              {loading ? "Connecting…" : "Continue with Google / Gmail"}
            </button>

            <div className="flex items-center gap-2.5 my-[18px] text-[#64748b] text-[0.7rem] sm:text-[0.78rem] font-semibold">
              <span style={{ flex: 1, height: "1px", background: "#e2e8f0" }} />
              <span className="whitespace-nowrap text-center">OR REGISTER WITH EMAIL</span>
              <span style={{ flex: 1, height: "1px", background: "#e2e8f0" }} />
            </div>

            {error && <div role="alert" style={errorBoxStyle}>{error}</div>}
            {notice && <div role="status" style={noticeBoxStyle}>{notice}</div>}

            <form onSubmit={handleEmailRegister}>
              <input
                type="text"
                name="name"
                placeholder="Full Name"
                value={formData.name}
                onChange={handleChange}
                style={inputStyle}
                required
              />

              <input
                type="email"
                name="email"
                placeholder="Email Address"
                value={formData.email}
                onChange={handleChange}
                style={inputStyle}
                required
              />

              <input
                type="password"
                name="password"
                placeholder="Password (min 8 chars, letters + numbers)"
                value={formData.password}
                onChange={handleChange}
                style={inputStyle}
                required
              />

              <input
                type="password"
                name="confirm"
                placeholder="Confirm Password"
                value={formData.confirm}
                onChange={handleChange}
                style={inputStyle}
                required
              />

              <button type="submit" disabled={loading} style={buttonStyle}>
                {loading ? "Creating Account..." : "Create Verified Account"}
              </button>
            </form>

            <p style={{ marginTop: "20px", textAlign: "center", fontSize: "0.9rem", color: "#536878" }}>
              Already have an account?{" "}
              <Link to="/login" style={{ color: "#0b4d78", fontWeight: 700 }}>
                Sign In
              </Link>
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

const inputStyle = {
  width: "100%",
  padding: "11px 14px",
  marginBottom: "14px",
  borderRadius: "8px",
  border: "1px solid #cbd5e1",
  fontSize: "16px",
  boxSizing: "border-box",
  color: "#0f172a",
};

const buttonStyle = {
  width: "100%",
  padding: "12px",
  border: "none",
  borderRadius: "8px",
  background: "#0b4d78",
  color: "white",
  fontSize: "0.96rem",
  fontWeight: 600,
  cursor: "pointer",
};

const secondaryBtnStyle = {
  width: "100%",
  padding: "10px",
  border: "1px solid #cbd5e1",
  borderRadius: "8px",
  background: "#f8fafc",
  color: "#0b4d78",
  fontSize: "0.9rem",
  fontWeight: 600,
  cursor: "pointer",
};


const errorBoxStyle = {
  background: "#fef2f2",
  border: "1px solid #fecaca",
  color: "#b91c1c",
  padding: "10px 14px",
  borderRadius: "8px",
  marginBottom: "14px",
  fontSize: "0.86rem",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};

const noticeBoxStyle = {
  background: "#ecfdf5",
  border: "1px solid #a7f3d0",
  color: "#065f46",
  padding: "10px 14px",
  borderRadius: "8px",
  marginBottom: "14px",
  fontSize: "0.86rem",
  overflowWrap: "anywhere",
  wordBreak: "break-word",
};