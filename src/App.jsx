import React, { Suspense, lazy, useEffect } from "react";
import {
  BrowserRouter,
  Navigate,
  Route,
  Routes,
  useLocation,
} from "react-router-dom";

import { AuthProvider } from "./context/AuthContext";
import { ThemeProvider } from "./context/ThemeContext";
import ProtectedRoute from "./components/ProtectedRoute.jsx";
import Navbar from "./components/Navbar.jsx";
import Loader from "./components/Loader.jsx";
import ErrorBoundary from "./components/ErrorBoundary.jsx";

import HomePage from "./pages/HomePage.jsx";
import Login from "./pages/Login.jsx";
import Register from "./pages/Register.jsx";

const loadDashboard = () => import("./pages/Dashboard.jsx");
const Dashboard = lazy(loadDashboard);
const PhenologicalAnalysis = lazy(() =>
  import("./components/PhenologicalAnalysis").then((m) => ({
    default: m.PhenologicalAnalysis,
  }))
);

function AnimatedRoutes() {
  const location = useLocation();

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadDashboard();
    }, 800);
    return () => clearTimeout(timer);
  }, []);

  return (
    <div key={location.pathname} className="animate-routeFade">
      <Suspense fallback={<Loader message="Loading workspace…" />}>
        <Routes location={location}>
          <Route path="/" element={<HomePage />} />
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<Register />} />

          <Route
            path="/dashboard"
            element={
              <ProtectedRoute>
                <Dashboard />
              </ProtectedRoute>
            }
          />

          <Route
            path="/phenology"
            element={
              <ProtectedRoute>
                <div className="min-h-screen bg-[#f4f8f7] pt-[62px] sm:pt-[70px]">
                  <Navbar />
                  <PhenologicalAnalysis />
                </div>
              </ProtectedRoute>
            }
          />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </Suspense>
    </div>
  );
}

function App() {
  return (
    <ErrorBoundary>
      <ThemeProvider>
        <BrowserRouter>
          <AuthProvider>
            <AnimatedRoutes />
          </AuthProvider>
        </BrowserRouter>
      </ThemeProvider>
    </ErrorBoundary>
  );
}

export default App;
