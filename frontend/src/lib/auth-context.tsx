"use client";

import { createContext, useCallback, useContext, useEffect, useState } from "react";
import {
  apiFetch,
  clearTokens,
  discardStoredSession,
  endCookieSession,
  endSession,
  restoreCookieSession,
  SESSION_EXPIRED_EVENT,
  setTokens,
} from "./api";
import { clearAutoSignInMarkers, markSignedOut } from "./auto-sign-in";
import { listenForAppSignIn, workeasy360SignOut } from "./workeasy360-app";
import { CurrentUser, Organization } from "./types";

type LoginResult = { mfaRequired: true; mfaToken: string } | { mfaRequired: false };

interface AuthContextValue {
  user: CurrentUser | null;
  loading: boolean;
  login: (organizationSlug: string, email: string, password: string) => Promise<LoginResult>;
  completeMfaLogin: (mfaToken: string, token: string) => Promise<void>;
  register: (input: {
    organizationName: string;
    organizationSlug: string;
    firstName: string;
    lastName: string;
    email: string;
    password: string;
  }) => Promise<Organization>;
  /** Signs out of HRMS; with `workeasy360`, then goes on to WorkEasy360's own sign-out. */
  logout: (options?: { workeasy360?: boolean }) => void;
  hasPermission: (permission: string) => boolean;
  refetchUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<CurrentUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refetchUser = useCallback(async () => {
    try {
      const me = await apiFetch<CurrentUser>("/auth/me");
      setUser(me);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    // A WorkEasy360 sign-in keeps its session in an httpOnly cookie: renew the in-memory access
    // token from it (this is also how the page picks up a sign-in that just landed). It wins over
    // a password session stored in this browser, which a WorkEasy360 sign-in replaces; a password
    // sign-in ends the cookie session in turn (endCookieSession below).
    restoreCookieSession()
      .then(async (restored) => {
        if (restored) {
          discardStoredSession();
          await refetchUser();
        } else if (localStorage.getItem("accessToken")) {
          await refetchUser();
        }
      })
      .finally(() => setLoading(false));
  }, [refetchUser]);

  // In the Android app: receive the system browser's return from a WorkEasy360 sign-in.
  useEffect(() => listenForAppSignIn(), []);

  // Any completed sign-in (WorkEasy360 or password) allows automatic sign-in again.
  useEffect(() => {
    if (user) clearAutoSignInMarkers();
  }, [user]);

  // apiFetch signals when the refresh token is no longer valid.
  useEffect(() => {
    const onExpired = () => setUser(null);
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired);
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired);
  }, []);

  const login = useCallback(
    async (organizationSlug: string, email: string, password: string): Promise<LoginResult> => {
      const data = await apiFetch<
        { accessToken: string; refreshToken: string } | { mfaRequired: true; mfaToken: string }
      >("/auth/login", {
        method: "POST",
        body: JSON.stringify({ organizationSlug, email, password }),
      });
      if ("mfaRequired" in data) {
        return { mfaRequired: true, mfaToken: data.mfaToken };
      }
      await endCookieSession();
      setTokens(data.accessToken, data.refreshToken);
      await refetchUser();
      return { mfaRequired: false };
    },
    [refetchUser],
  );

  const completeMfaLogin = useCallback(
    async (mfaToken: string, token: string) => {
      const data = await apiFetch<{ accessToken: string; refreshToken: string }>("/auth/2fa/login-verify", {
        method: "POST",
        body: JSON.stringify({ mfaToken, token }),
      });
      await endCookieSession();
      setTokens(data.accessToken, data.refreshToken);
      await refetchUser();
    },
    [refetchUser],
  );

  const register = useCallback(
    async (input: {
      organizationName: string;
      organizationSlug: string;
      firstName: string;
      lastName: string;
      email: string;
      password: string;
    }) => {
      const data = await apiFetch<{
        accessToken: string;
        refreshToken: string;
        organization: Organization;
      }>("/auth/register", {
        method: "POST",
        body: JSON.stringify(input),
      });
      await endCookieSession();
      setTokens(data.accessToken, data.refreshToken);
      await refetchUser();
      return data.organization;
    },
    [refetchUser],
  );

  const logout = useCallback((options?: { workeasy360?: boolean }) => {
    // End the session server-side (its access tokens stop working at once); sign out locally
    // regardless of the result. WorkEasy360 sign-out, if asked for, comes after: it is a page
    // of WorkEasy360's that asks the person to confirm.
    // Both sign-outs leave the marker first, so the sign-in page is not skipped straight back
    // into an automatic WorkEasy360 sign-in (auto-sign-in.ts).
    markSignedOut();
    const ended = endSession();
    clearTokens();
    setUser(null);
    if (options?.workeasy360) {
      // In the app WorkEasy360's session is in the system browser, so its sign-out runs there.
      ended.finally(() => workeasy360SignOut());
    }
  }, []);

  const hasPermission = useCallback(
    (permission: string) => user?.permissions.includes(permission) ?? false,
    [user],
  );

  return (
    <AuthContext.Provider
      value={{ user, loading, login, completeMfaLogin, register, logout, hasPermission, refetchUser }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
