import type { ReactNode } from "react";
import { Navigate } from "react-router-dom";
import { hasSession } from "../auth";

type Props = {
  children: ReactNode;
};

export default function RequireAuth({ children }: Props) {
  if (!hasSession()) {
    return <Navigate to="/" replace />;
  }

  return children;
}
