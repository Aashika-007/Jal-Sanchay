import React from "react";

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false, message: "" };
  }

  static getDerivedStateFromError(error) {
    return {
      hasError: true,
      message: error?.message || "An unexpected application error occurred.",
    };
  }

  componentDidCatch(error, errorInfo) {
    console.error("Application ErrorBoundary caught:", error, errorInfo);
  }

  render() {
    if (this.state.hasError) {
      let friendlyMessage = "Something went wrong while syncing your session.";
      try {
        const parsed = JSON.parse(this.state.message);
        if (parsed?.error) {
          friendlyMessage = parsed.error.includes("Missing or insufficient permissions")
            ? "Access denied by security rules. Please sign in with a verified Google / Gmail or Email account."
            : parsed.error;
        }
      } catch {
        if (this.state.message) {
          friendlyMessage = this.state.message;
        }
      }

      return (
        <div
          style={{
            minHeight: "100vh",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: "#f4f8f7",
            padding: "24px",
          }}
        >
          <div
            style={{
              maxWidth: "460px",
              width: "100%",
              background: "#ffffff",
              border: "1px solid rgba(11, 77, 120, 0.16)",
              borderRadius: "16px",
              padding: "28px",
              boxShadow: "0 14px 36px rgba(6, 27, 50, 0.1)",
            }}
          >
            <h2 style={{ margin: "0 0 8px", color: "#061b32", fontFamily: "Georgia, serif" }}>
              Session Security Notice
            </h2>
            <p style={{ margin: "0 0 18px", color: "#536878", fontSize: "0.92rem", lineHeight: 1.5 }}>
              {friendlyMessage}
            </p>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: "" });
                window.location.href = "/";
              }}
              style={{
                background: "#0b4d78",
                color: "#fff",
                border: "none",
                borderRadius: "8px",
                padding: "10px 18px",
                fontWeight: 600,
                cursor: "pointer",
              }}
            >
              Return Home
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
