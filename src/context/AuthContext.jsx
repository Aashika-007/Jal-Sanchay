import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  reload,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
} from "firebase/auth";
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from "firebase/firestore";
import {
  FIREBASE_LIMITS,
  OperationType,
  auth,
  db,
  googleProvider,
  handleFirestoreError,
} from "../firebase";

const AuthContext = createContext(null);

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}

function clampStr(val, maxLen) {
  if (typeof val !== "string") return "";
  return val.trim().slice(0, maxLen);
}

function getProviderType(firebaseUser) {
  const providers = firebaseUser?.providerData || [];
  if (providers.some((p) => p.providerId === "google.com")) return "google.com";
  return "password";
}

function isUserVerified(firebaseUser) {
  if (!firebaseUser) return false;
  return Boolean(firebaseUser.emailVerified);
}

function getDeviceSummary() {
  if (typeof navigator === "undefined") return "Web Browser";
  const ua = navigator.userAgent || "Web Browser";
  let browser = "Browser";
  if (ua.includes("Edg")) browser = "Edge";
  else if (ua.includes("Chrome")) browser = "Chrome";
  else if (ua.includes("Firefox")) browser = "Firefox";
  else if (ua.includes("Safari")) browser = "Safari";

  let os = "Desktop";
  if (ua.includes("Android")) os = "Android";
  else if (ua.includes("iPhone") || ua.includes("iPad")) os = "iOS";
  else if (ua.includes("Windows")) os = "Windows";
  else if (ua.includes("Mac")) os = "macOS";
  else if (ua.includes("Linux")) os = "Linux";

  return clampStr(`${browser} on ${os}`, FIREBASE_LIMITS.DEVICE_SUMMARY_MAX);
}

export function formatAuthError(error) {
  const rawMessage = error?.message || "";
  if (rawMessage.startsWith("{")) {
    try {
      const parsed = JSON.parse(rawMessage);
      if (parsed?.error?.includes("Missing or insufficient permissions")) {
        return "Firestore permission denied while syncing your profile. Make sure your email is verified and Firestore security rules are published for this database.";
      }
      if (parsed?.error) return parsed.error;
    } catch {
      // fall through
    }
  }

  const code = error?.code || "";
  switch (code) {
    case "auth/popup-closed-by-user":
      return "Google sign-in window was closed before completing authentication.";
    case "auth/popup-blocked":
      return "Pop-up was blocked by your browser. Please allow pop-ups and try again.";
    case "auth/cancelled-popup-request":
      return "Previous Google sign-in attempt was cancelled. Please try again.";
    case "auth/operation-not-allowed":
      return "Email/Password sign-in is not enabled yet in Firebase Console (Authentication → Sign-in method). Please use Continue with Google / Gmail above.";
    case "auth/too-many-requests":
      return "Too many attempts detected. Please wait a moment before trying again.";
    case "auth/invalid-credential":
    case "auth/wrong-password":
    case "auth/user-not-found":
      return "Invalid email or password. Or continue securely with Google / Gmail.";
    case "auth/email-already-in-use":
      return "An account with this email already exists. Try signing in instead.";
    case "auth/weak-password":
      return "Password is too weak. Use at least 8 characters with letters and numbers.";
    case "auth/unauthorized-domain":
      return "This domain is not yet authorized in Firebase Console → Authentication → Settings.";
    default:
      if (rawMessage.includes("Missing or insufficient permissions")) {
        return "Firestore permission denied while syncing your profile. Make sure your email is verified and Firestore security rules are published for this database.";
      }
      return rawMessage || "Authentication failed. Please try again.";
  }
}

function buildClientUser(firebaseUser, firestoreProfile) {
  if (!firebaseUser) return null;
  const authProvider =
    firestoreProfile?.authProvider || getProviderType(firebaseUser);
  const displayName =
    firestoreProfile?.displayName ||
    clampStr(
      firebaseUser.displayName ||
        (firebaseUser.email ? firebaseUser.email.split("@")[0] : "") ||
        "Researcher",
      FIREBASE_LIMITS.DISPLAY_NAME_MAX
    );

  return {
    id: firebaseUser.uid,
    uid: firebaseUser.uid,
    name: displayName,
    displayName,
    email: firestoreProfile?.email ?? firebaseUser.email ?? "",
    photoURL: firestoreProfile?.photoURL ?? firebaseUser.photoURL ?? "",
    authProvider,
    emailVerified: Boolean(firebaseUser.emailVerified),
    phoneVerified: false,
    loginCount: firestoreProfile?.loginCount ?? 1,
    lastLoginAt: firestoreProfile?.lastLoginAt ?? null,
    createdAt: firestoreProfile?.createdAt ?? null,
  };
}

export function AuthProvider({ children }) {
  const [firebaseUser, setFirebaseUser] = useState(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [sessionTick, setSessionTick] = useState(0);
  const [profile, setProfile] = useState(null);
  const [loginActivity, setLoginActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [authSyncing, setAuthSyncing] = useState(false);
  const [needsEmailVerification, setNeedsEmailVerification] = useState(false);
  const [pendingEmail, setPendingEmail] = useState("");

  const inFlightSyncRef = useRef(null);
  const profileRef = useRef(null);

  const syncVerifiedUserToFirestore = useCallback(
    async (fbUser, recordLoginEvent = true) => {
      if (!fbUser || !isUserVerified(fbUser)) return null;
      const uid = fbUser.uid;
      if (
        !uid ||
        uid.length > FIREBASE_LIMITS.UID_MAX_LENGTH ||
        !FIREBASE_LIMITS.UID_PATTERN.test(uid)
      ) {
        throw new Error("Invalid user identifier.");
      }

      if (inFlightSyncRef.current) {
        return inFlightSyncRef.current;
      }

      const task = (async () => {
        setAuthSyncing(true);
        const userPath = `users/${uid}`;
        const userRef = doc(db, "users", uid);

        try {
          // Always force-refresh the ID token so email_verified claim is current in Firestore rules
          const tokenResult = await fbUser.getIdTokenResult(true);
          const emailVerified = tokenResult?.claims?.email_verified === true;
          if (!emailVerified) {
            throw new Error(
              "Your verification token is not active yet. Please sign out and sign in again after verifying your email."
            );
          }

          let existingData =
            profileRef.current?.uid === uid ? profileRef.current : null;

          if (!existingData) {
            let existingSnap;
            try {
              existingSnap = await getDoc(userRef);
            } catch (err) {
              handleFirestoreError(err, OperationType.GET, userPath);
            }
            existingData = existingSnap?.exists() ? existingSnap.data() : null;
          }

          const provider =
            tokenResult?.signInProvider === "google.com" ||
            tokenResult?.signInProvider === "password"
              ? tokenResult.signInProvider
              : getProviderType(fbUser);

          const safeName =
            clampStr(
              fbUser.displayName ||
                (fbUser.email ? fbUser.email.split("@")[0] : "") ||
                "Research Collaborator",
              FIREBASE_LIMITS.DISPLAY_NAME_MAX
            ) || "Research Collaborator";

          const safeEmail = clampStr(fbUser.email || "", FIREBASE_LIMITS.EMAIL_MAX);
          const safePhoto = clampStr(
            fbUser.photoURL || "",
            FIREBASE_LIMITS.PHOTO_URL_MAX
          );

          const batch = writeBatch(db);
          const prevCount =
            typeof existingData?.loginCount === "number" &&
            existingData.loginCount >= 1
              ? existingData.loginCount
              : 1;

          const nextCount = existingData
            ? recordLoginEvent
              ? Math.min(prevCount + 1, 1000000)
              : prevCount
            : 1;

          const mutableFields = {
            displayName: safeName,
            authProvider: provider,
            emailVerified: true,
            phoneVerified: false,
            loginCount: nextCount,
            lastLoginAt: serverTimestamp(),
          };

          if (safeEmail) mutableFields.email = safeEmail;
          if (safePhoto) mutableFields.photoURL = safePhoto;

          if (existingData) {
            if (recordLoginEvent) {
              batch.update(userRef, mutableFields);
            }
          } else {
            batch.set(userRef, {
              uid,
              ...mutableFields,
              createdAt: serverTimestamp(),
            });
          }

          if (recordLoginEvent || !existingData) {
            const activityId = `act_${Date.now()}_${Math.random()
              .toString(36)
              .slice(2, 8)}`;
            const activityRef = doc(db, "users", uid, "loginActivity", activityId);
            const identifier =
              safeEmail || clampStr(uid, FIREBASE_LIMITS.EMAIL_MAX);
            batch.set(activityRef, {
              uid,
              provider,
              identifier,
              signedInAt: serverTimestamp(),
              deviceSummary: getDeviceSummary(),
            });
          }

          if (!existingData || recordLoginEvent) {
            try {
              await batch.commit();
            } catch (err) {
              handleFirestoreError(
                err,
                existingData ? OperationType.UPDATE : OperationType.CREATE,
                userPath
              );
            }
          }

          return true;
        } finally {
          inFlightSyncRef.current = null;
          setAuthSyncing(false);
        }
      })();

      inFlightSyncRef.current = task;
      return task;
    },
    []
  );

  // Real-time Firebase Auth state listener
  useEffect(() => {
    let active = true;

    const unsubscribe = onAuthStateChanged(auth, async (nextUser) => {
      if (!active) return;

      if (!nextUser) {
        setFirebaseUser(null);
        setTokenReady(false);
        setProfile(null);
        profileRef.current = null;
        setLoginActivity([]);
        setNeedsEmailVerification(false);
        setPendingEmail("");
        setLoading(false);
        return;
      }

      if (!isUserVerified(nextUser)) {
        setFirebaseUser(nextUser);
        setTokenReady(false);
        setProfile(null);
        profileRef.current = null;
        setLoginActivity([]);
        setNeedsEmailVerification(true);
        setPendingEmail(nextUser.email || "");
        setLoading(false);
        return;
      }

      try {
        await nextUser.getIdToken(true);
      } catch {
        // Proceed with current token if offline
      }

      if (!active) return;
      setFirebaseUser(nextUser);
      setTokenReady(true);
      setNeedsEmailVerification(false);
      setPendingEmail("");
      setLoading(false);
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  // Real-time Firestore profile & login activity listeners (only when verified & token refreshed)
  useEffect(() => {
    if (!firebaseUser || !isUserVerified(firebaseUser) || !tokenReady) {
      return undefined;
    }

    const uid = firebaseUser.uid;
    const userPath = `users/${uid}`;
    const activityPath = `users/${uid}/loginActivity`;

    const unsubProfile = onSnapshot(
      doc(db, "users", uid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          profileRef.current = data;
          setProfile(data);
        } else if (!inFlightSyncRef.current) {
          profileRef.current = null;
          void syncVerifiedUserToFirestore(firebaseUser, false).catch((err) => {
            console.error("Background profile sync error:", formatAuthError(err));
          });
        }
      },
      (error) => {
        console.error("Profile snapshot error:", userPath, error.message);
      }
    );

    const activityQuery = query(
      collection(db, "users", uid, "loginActivity"),
      where("uid", "==", uid),
      limit(10)
    );

    const unsubActivity = onSnapshot(
      activityQuery,
      (snap) => {
        const items = snap.docs
          .map((d) => ({ id: d.id, ...d.data() }))
          .sort((a, b) => {
            const aMs = a.signedInAt?.toMillis ? a.signedInAt.toMillis() : 0;
            const bMs = b.signedInAt?.toMillis ? b.signedInAt.toMillis() : 0;
            return bMs - aMs;
          })
          .slice(0, 5);
        setLoginActivity(items);
      },
      (error) => {
        console.error("LoginActivity snapshot error:", activityPath, error.message);
      }
    );

    return () => {
      unsubProfile();
      unsubActivity();
    };
  }, [firebaseUser, tokenReady, sessionTick, syncVerifiedUserToFirestore]);

  const loginWithGoogle = async () => {
    try {
      const cred = await signInWithPopup(auth, googleProvider);
      await syncVerifiedUserToFirestore(cred.user, true);
      setTokenReady(true);
      setNeedsEmailVerification(false);
      setPendingEmail("");
      setSessionTick((t) => t + 1);
      return cred.user;
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  };

  const login = async (email, password) => {
    const cleanEmail = clampStr(email, FIREBASE_LIMITS.EMAIL_MAX);
    if (!cleanEmail || !password) {
      throw new Error("Email and password are required.");
    }

    try {
      const cred = await signInWithEmailAndPassword(auth, cleanEmail, password);
      if (!cred.user.emailVerified) {
        setNeedsEmailVerification(true);
        setPendingEmail(cred.user.email || cleanEmail);
        throw new Error(
          "Please verify your email address using the link sent to your inbox before accessing your workspace, or sign in with Google / Gmail."
        );
      }
      await syncVerifiedUserToFirestore(cred.user, true);
      setTokenReady(true);
      setNeedsEmailVerification(false);
      setPendingEmail("");
      setSessionTick((t) => t + 1);
      return cred.user;
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  };

  const register = async (name, email, password) => {
    const cleanName = clampStr(name, FIREBASE_LIMITS.DISPLAY_NAME_MAX);
    const cleanEmail = clampStr(email, FIREBASE_LIMITS.EMAIL_MAX);

    if (!cleanName || !cleanEmail || !password) {
      throw new Error("Full name, email, and password are required.");
    }
    if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
      throw new Error(
        "Password must be at least 8 characters and include both letters and numbers."
      );
    }

    try {
      const cred = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      await updateProfile(cred.user, { displayName: cleanName });
      await sendEmailVerification(cred.user);
      setNeedsEmailVerification(true);
      setPendingEmail(cleanEmail);
      return { verificationSent: true, email: cleanEmail };
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  };

  const resendVerificationEmail = async () => {
    if (!auth.currentUser) {
      throw new Error("No active session found. Please sign in again.");
    }
    try {
      await sendEmailVerification(auth.currentUser);
      return true;
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  };

  const refreshVerificationStatus = async () => {
    if (!auth.currentUser) {
      throw new Error("No active session found. Please sign in again.");
    }
    try {
      await reload(auth.currentUser);
      const refreshed = auth.currentUser;
      if (!refreshed.emailVerified) {
        throw new Error(
          "Email is still unverified. Click the verification link in your inbox, then try again."
        );
      }
      await refreshed.getIdToken(true);
      await syncVerifiedUserToFirestore(refreshed, true);
      setFirebaseUser(refreshed);
      setTokenReady(true);
      setNeedsEmailVerification(false);
      setPendingEmail("");
      setSessionTick((t) => t + 1);
      return true;
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  };

  const resetPassword = async (email) => {
    const cleanEmail = clampStr(email, FIREBASE_LIMITS.EMAIL_MAX);
    if (!cleanEmail) {
      throw new Error("Enter your email address to receive a password reset link.");
    }
    try {
      await sendPasswordResetEmail(auth, cleanEmail);
      return true;
    } catch (err) {
      throw new Error(formatAuthError(err));
    }
  };

  const logout = async () => {
    await signOut(auth);
    setFirebaseUser(null);
    setTokenReady(false);
    setProfile(null);
    profileRef.current = null;
    setLoginActivity([]);
    setNeedsEmailVerification(false);
    setPendingEmail("");
  };

  const user =
    firebaseUser && isUserVerified(firebaseUser)
      ? buildClientUser(firebaseUser, profile)
      : null;

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loginActivity,
        loading,
        authSyncing,
        needsEmailVerification,
        pendingEmail,
        loginWithGoogle,
        login,
        register,
        resendVerificationEmail,
        refreshVerificationStatus,
        resetPassword,
        logout,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}
