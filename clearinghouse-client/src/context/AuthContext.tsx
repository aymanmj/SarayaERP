import React, { createContext, useContext, useEffect, useState } from "react";
import { clhApi, type ActorProfile } from "../api/client";

interface AuthContextValue {
  user: ActorProfile | null;
  loading: boolean;
  login: (username: string, password: string) => Promise<ActorProfile>;
  logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<ActorProfile | null>(null);
  const [loading, setLoading] = useState<boolean>(true);

  useEffect(() => {
    const token = localStorage.getItem("clh_token");
    if (!token) {
      setLoading(false);
      return;
    }
    clhApi
      .get<ActorProfile>("/auth/me")
      .then((res) => setUser(res.data))
      .catch(() => {
        localStorage.removeItem("clh_token");
        setUser(null);
      })
      .finally(() => setLoading(false));
  }, []);

  const login = async (username: string, password: string) => {
    const res = await clhApi.post<{ accessToken: string; user: ActorProfile }>("/auth/login", {
      username,
      password,
    });
    localStorage.setItem("clh_token", res.data.accessToken);
    setUser(res.data.user);
    return res.data.user;
  };

  const logout = () => {
    localStorage.removeItem("clh_token");
    setUser(null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth must be used inside AuthProvider");
  }
  return ctx;
}

export { AuthContext };
