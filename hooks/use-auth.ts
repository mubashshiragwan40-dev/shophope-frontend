// hooks/use-auth.ts
"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AUTH_EVENT, getTokens, getViewer, type User } from "@/lib/auth";

export interface AuthState {
  user: User | null;
  loading: boolean;
  error: boolean;
  retry: () => void;
  refresh: () => Promise<void>;
}

export function useAuth(): AuthState {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<boolean>(false);
  const latest = useRef<number>(0);

  const loadSession = useCallback(async (): Promise<void> => {
    const id: number = ++latest.current;
    const isCurrent = (): boolean => id === latest.current;

    if (!getTokens()) {
      setUser(null);
      setError(false);
      setLoading(false);
      return;
    }

    try {
      const viewer: User = await getViewer();
      if (!isCurrent()) return;
      setUser(viewer);
      setError(false);
    } catch {
      if (!isCurrent()) return;
      if (getTokens()) {
        setError(true); // tokens still stored: network or server problem, not a sign-out
      } else {
        setUser(null); // authedRequest already logged out an expired session
        setError(false);
      }
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    const run = async (): Promise<void> => {
      if (!active) return;
      await loadSession();
    };
    void run();

    const onChange = (): void => {
      void run();
    };
    window.addEventListener(AUTH_EVENT, onChange);
    window.addEventListener("storage", onChange);
    return () => {
      active = false;
      window.removeEventListener(AUTH_EVENT, onChange);
      window.removeEventListener("storage", onChange);
    };
  }, [loadSession]);

  const retry = useCallback((): void => {
    setError(false);
    setLoading(true);
    void loadSession();
  }, [loadSession]);

  return { user, loading, error, retry, refresh: loadSession };
}