import { useCallback, useEffect, useState } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import { apiUrl, authFetch, clearSession, hasSession } from "./auth";
import RequireAuth from "./components/RequireAuth";
import LoginPage from "./pages/LoginPage";
import ProjectListPage from "./pages/ProjectListPage";
import "./App.css";
import ProjectDetailPage from "./pages/ProjectDetailPage";
import ProjectCreatePage from "./pages/ProjectCreatePage";
import ProjectEditPage from "./pages/ProjectEditPage";
import CalendarPage from "./pages/CalendarPage";
import CostListPage from "./pages/CostListPage";
import PasswordChangePage from "./pages/PasswordChangePage";

import { IdentityContext, type Identity } from "./identity";
import UsersPage from "./pages/UsersPage";
import AuditLogPage from "./pages/AuditLogPage";
import ActivationPage from "./pages/ActivationPage";

type Project = {
  id: number;
  laborUnitPrice: number | null;
  hasAdditionalWork: boolean | null; targetProfitMargin: number | null;
  name: string | null;
  address: string;
  structure: string;
  areaTsubo: number;
  contractPrice: number;
  startDate: string;
  plannedEndDate: string | null;
  completedDate: string | null;
  profitFinalizedAt: string | null;
  taxBasisConfirmed: boolean;
  originalPlannedEndDate?: string | null;
  cost: number;
  saleIncome: number;
};

type CreateProjectInput = Omit<Project, "id" | "cost" | "saleIncome" | "profitFinalizedAt"> & { calendarEntryId?: number };
type UpdateProjectInput = Omit<Project, "id" | "cost" | "saleIncome" | "profitFinalizedAt">;

function AppRoutes() {
  const location = useLocation();
  const [projects, setProjects] = useState<Project[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");
  const [isAuthenticated, setIsAuthenticated] = useState(hasSession);

  const [identity, setIdentity] = useState<Identity | null>(null);
  const [identityError, setIdentityError] = useState("");
  const [identityRetry, setIdentityRetry] = useState(0);
  useEffect(() => {
    if (!isAuthenticated) return;
    let active = true;
    authFetch(apiUrl + "/auth/me").then(async response => {
      if (!response.ok) throw new Error();
      return response.json();
    }).then(data => { if (active) { setIdentity(data); setIdentityError(""); } }).catch(() => { if (active) { setIdentityError("アカウントを確認できませんでした。通信状態を確認して再試行してください。"); } });
    return () => { active = false; };
  }, [isAuthenticated, location.pathname, identityRetry]);

  useEffect(() => {
    if (!isAuthenticated || !location.pathname.startsWith("/projects")) {
      return;
    }

    const loadProjects = async () => {
      try {
        setIsLoading(true);
        setLoadError("");

        const response = await authFetch(`${apiUrl}/projects`);

        if (!response.ok) {
          throw new Error("現場一覧の取得に失敗しました。");
        }

        const data: Project[] = await response.json();
        setProjects(data);
      } catch (error) {
        setLoadError(
          error instanceof Error
            ? error.message
            : "通信エラーが発生しました。",
        );
      } finally {
        setIsLoading(false);
      }
    };

    void loadProjects();
  }, [isAuthenticated, location.pathname]);

  const addProject = async (project: CreateProjectInput) => {
    const { calendarEntryId, ...input } = project;
    const response = await authFetch(calendarEntryId ? `${apiUrl}/calendar/${calendarEntryId}/register` : `${apiUrl}/projects`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify(input),
    });

    if (!response.ok) {
      throw new Error(
        "現場の登録に失敗しました。入力内容を確認してください。",
      );
    }

    const createdProject: Project = await response.json();

    setProjects((currentProjects) => [
      ...currentProjects,
      createdProject,
    ]);
  };

  const updateProject = async (
  id: number,
  project: UpdateProjectInput,
) => {
  const response = await authFetch(`${apiUrl}/projects/${id}`, {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify(project),
  });

  if (!response.ok) {
    throw new Error(
      (await response.json()).message || "現場の更新に失敗しました。入力内容を確認してください。",
    );
  }

  const updatedProject: Project = await response.json();

  setProjects((currentProjects) =>
    currentProjects.map((project) =>
      project.id === updatedProject.id
        ? updatedProject
        : project,
    ),
  );
};

  const updateProjectCost = useCallback(
    (id: number, cost: number, saleIncome: number) => {
      setProjects((currentProjects) =>
        currentProjects.map((project) =>
          project.id === id
            ? { ...project, cost, saleIncome }
            : project,
        ),
      );
    },
    [],
  );

  const deleteProject = async (id: number) => {
  const response = await authFetch(`${apiUrl}/projects/${id}`, {
    method: "DELETE",
  });

  if (!response.ok) {
    throw new Error((await response.json()).message || "現場の削除に失敗しました。");
  }

  setProjects((currentProjects) =>
    currentProjects.filter(
      (project) => project.id !== id,
    ),
  );
};

  const handleLogout = async () => {
    const response = await authFetch(`${apiUrl}/auth/logout`, { method: "POST" });
    if (!response.ok && response.status !== 401) throw new Error("ログアウトできませんでした。もう一度お試しください。");
    clearSession();
    setIsAuthenticated(false); setIdentity(null);
  };

  if (isAuthenticated && location.pathname !== "/" && location.pathname !== "/activate" && !identity) return <main className="project-page">{identityError ? <><p role="alert">{identityError}</p><button onClick={() => setIdentityRetry(x => x + 1)}>再試行</button><button onClick={() => { clearSession(); setIsAuthenticated(false); }}>ログインへ戻る</button></> : <p role="status">アカウントを確認中…</p>}</main>;
  return (
    <IdentityContext.Provider value={identity}><Routes>
      <Route path="/activate" element={<ActivationPage />} />
      <Route path="/account/users" element={<RequireAuth><UsersPage /></RequireAuth>} />
      <Route path="/account/history" element={<RequireAuth><AuditLogPage /></RequireAuth>} />
        <Route
          path="/"
          element={<LoginPage onLogin={() => { setIdentity(null); setIsAuthenticated(true); }} />}
        />

        <Route
          path="/projects"
          element={
            <RequireAuth>
              <ProjectListPage
                projects={projects}
                isLoading={isLoading}
                error={loadError}
                onLogout={handleLogout}
              />
            </RequireAuth>
          }
        />

        <Route path="/account/password" element={<RequireAuth><PasswordChangePage onPasswordChanged={() => { setIsAuthenticated(false); setIdentity(null); }} /></RequireAuth>} />
        <Route path="/projects/calendar" element={<RequireAuth><CalendarPage /></RequireAuth>} />
        <Route
          path="/costs"
          element={
            <RequireAuth>
              <CostListPage />
            </RequireAuth>
          }
        />

        <Route
          path="/projects/:id"
          element={
            <RequireAuth>
              <ProjectDetailPage
                key={location.pathname}
                projects={projects}
                deleteProject={deleteProject}
                updateProjectCost={updateProjectCost}
              />
            </RequireAuth>
          }
        />

        <Route
          path="/projects/:id/edit"
          element={
            <RequireAuth>
              <ProjectEditPage
                updateProject={updateProject}
              />
            </RequireAuth>
          }
        />

        <Route
          path="/projects/create"
          element={
            <RequireAuth>
              <ProjectCreatePage addProject={addProject} />
            </RequireAuth>
          }
        />
    </Routes></IdentityContext.Provider>
  );
}

export default AppRoutes;
