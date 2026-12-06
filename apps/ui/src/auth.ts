const sessionStorageKey = "genba_insight_authenticated";
// Remove credentials left by the previous localStorage-based implementation.
localStorage.removeItem("genba_insight_token");

export const apiUrl = (
  import.meta.env.VITE_API_URL ?? (import.meta.env.PROD ? "/api" : "http://localhost:3000")
).replace(/\/$/, "");

export const markAuthenticated = () => localStorage.setItem(sessionStorageKey, "yes");
export const hasSession = () => localStorage.getItem(sessionStorageKey) === "yes";
export const clearSession = () => localStorage.removeItem(sessionStorageKey);

export const authFetch = async (
  input: RequestInfo | URL,
  init: RequestInit = {},
) => {
  const response = await fetch(input, {
    ...init,
    credentials: "include",
  });

  if (response.status === 401) {
    clearSession();
    window.location.assign("/");
  }

  return response;
};
