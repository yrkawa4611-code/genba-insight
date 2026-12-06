import { createContext, useContext } from "react";

export type Identity = { company: { id: number; code: string; name: string }; user: { id: string; loginId: string; displayName: string; role: "ADMIN" | "MEMBER" } };
export const IdentityContext = createContext<Identity | null>(null);
export const useIdentity = () => useContext(IdentityContext);
export const useIsAdmin = () => useIdentity()?.user.role === "ADMIN";
