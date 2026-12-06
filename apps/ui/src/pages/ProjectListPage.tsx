import { accountingNote, marginNote, missingCostNote, profitPresentation, summarizeProfit, type ProfitProject } from "../profit";
import { useNavigate } from "react-router-dom";
import { useRef, useState } from "react";
import TargetProfitMargin from "../components/TargetProfitMargin";
import { japanToday, scheduleStatus, type Schedule } from "../schedule";

import { useIdentity } from "../identity";

type Project = ProfitProject & Schedule & { id: number; laborUnitPrice: number | null; hasAdditionalWork: boolean | null; targetProfitMargin: number | null; name: string | null; address: string; structure: string; areaTsubo: number; contractPrice: number; startDate: string; cost: number; saleIncome: number };
type Props = { projects: Project[]; isLoading: boolean; error: string; onLogout: () => Promise<void> };

const yen = (value: number) => `\u00a5${value.toLocaleString("ja-JP")}`;
const date = (value: string) => {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? value : new Intl.DateTimeFormat("ja-JP", {
    year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Tokyo",
  }).format(parsed);
};

export default function ProjectListPage({ projects, isLoading, error, onLogout }: Props) {
  const navigate = useNavigate();
  const identity = useIdentity();
  const loggingOut = useRef(false);
  const [logoutError, setLogoutError] = useState("");
  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const today = japanToday();
  const normalizedQuery = query.trim().normalize("NFKC").toLocaleLowerCase("ja-JP");
  const filteredProjects = projects.filter(project => {
    const matchesQuery = `${project.name ?? ""}\n${project.address}`.normalize("NFKC").toLocaleLowerCase("ja-JP").includes(normalizedQuery);
    const tone = scheduleStatus(project, today).tone;
    const matchesStatus = statusFilter === "all" || statusFilter === tone || (statusFilter === "active" && tone === "overdue");
    return matchesQuery && matchesStatus;
  });
  const logout = async () => {
    if (loggingOut.current) return;
    loggingOut.current = true;
    setLogoutError("");
    try { await onLogout(); navigate("/", { replace: true }); }
    catch { setLogoutError("ログアウトできませんでした。通信を確認して、もう一度お試しください。"); }
    finally { loggingOut.current = false; }
  };
  const summary = summarizeProfit(projects);
  const overallMargin = summary.contractPrice > 0 ? summary.difference / summary.contractPrice * 100 : null;

  return (
    <main className="project-page project-list-page">
      {logoutError && <p role="alert">{logoutError}</p>}
      <header className="page-header">
        <div>
          <p className="eyebrow">PROJECTS</p>
          <h1>現場一覧</h1>
          <p className="page-description">現場ごとの請負金額・登録済み原価・採算状態を確認できます</p>
        </div>
        <p>{identity?.user.displayName}（{identity?.user.loginId}）</p><div className="header-actions">
          {identity?.user.role === "ADMIN" && <><button className="button button-secondary" onClick={() => navigate("/account/users")}>社員管理</button><button className="button button-secondary" onClick={() => navigate("/account/history")}>変更履歴</button></>}
          <button className="button button-secondary" type="button" onClick={() => navigate("/projects/calendar")}>カレンダー</button>
          <button className="button button-secondary" type="button" onClick={logout}>ログアウト</button>
          <button className="button button-secondary" type="button" onClick={() => navigate("/account/password")}>パスワード変更</button>
          <button className="button button-secondary" type="button" onClick={() => navigate("/costs")}>原価一覧</button>
          <button className="button button-primary" type="button" onClick={() => navigate("/projects/create")}>＋ 現場登録</button>
        </div>
      </header>

      {isLoading && <div className="state-panel" role="status"><span className="loading-dot" />現場一覧を読み込み中です...</div>}
      {error && <div className="state-panel state-panel-error" role="alert">{error}</div>}
      {!isLoading && !error && (
        <section className="portfolio-summary" aria-labelledby="portfolio-summary-title">
          <div className="summary-heading">
            <div>
              <p className="eyebrow">PORTFOLIO</p>
              <h2 id="portfolio-summary-title">会社全体の採算</h2>
            </div>
            <span className="summary-period">登録済み現場の合計</span>
          </div>
          <p>税込金額を基準に集計</p>
          <div className="summary-grid">
            <div className="summary-item"><span>請負金額合計（税込）</span><strong>{yen(summary.contractPrice)}</strong></div>
            <div className="summary-item"><span>登録済み原価合計</span><strong>{yen(summary.cost)}</strong></div>
            <div className="summary-item"><span>現時点の差額合計（未確定を含む）</span><strong>{yen(summary.difference)}</strong></div>
            <div className="summary-item"><span>全体差額率（参考）</span><strong>{overallMargin === null ? "—" : `${Math.floor(overallMargin)}%`}</strong></div>
            <div className="summary-item"><span>確定粗利合計（確定済みのみ・{summary.finalizedCount}件）</span><strong>{yen(summary.confirmedProfit)}</strong></div>
            <div className="summary-item"><span>金属売却収入合計（税込）</span><strong>{yen(summary.saleIncome)}</strong></div>
            <div className="summary-item summary-count"><span>現場数</span><strong>{projects.length.toLocaleString("ja-JP")}<small>件</small></strong></div>
            <div className={`summary-item summary-count${summary.lossCount > 0 ? " summary-alert" : ""}`}><span>赤字現場数（確定済みのみ）</span><strong>{summary.lossCount.toLocaleString("ja-JP")}<small>件</small></strong></div>
          </div>
          {summary.finalizedCount < projects.length && <p>{missingCostNote}（未確定の現場）。</p>}
          {summary.unconfirmedCount > 0 && <p className="tax-warning" role="status">税込基準未確認の現場が{summary.unconfirmedCount}件含まれます。既存金額は変換していません。集計は参考値です。</p>}
          <p className="accounting-note">{accountingNote}</p><p className="accounting-note">{marginNote}</p>
        </section>
      )}
      {!isLoading && !error && projects.length === 0 && (
        <div className="empty-state">
          <div className="empty-state-icon">＋</div><h2>現場がまだ登録されていません</h2>
          <p>最初の現場を登録すると、ここに採算情報が表示されます。</p>
          <button className="button button-primary" onClick={() => navigate("/projects/create")}>現場を登録する</button>
        </div>
      )}

      {!isLoading && !error && projects.length > 0 && <>
        <section className="project-card" aria-label="現場の検索・絞り込み">
          <label htmlFor="project-search">現場名・住所で検索</label>
          <input id="project-search" type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="現場名・住所を入力" />
          <label htmlFor="project-status-filter">日程の状態</label>
          <select id="project-status-filter" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
            <option value="all">すべて</option>
            <option value="upcoming">着工前</option>
            <option value="active">施工中（予定超過を含む）</option>
            <option value="overdue">予定超過</option>
            <option value="completed">完工済み</option>
          </select>
          <button type="button" className="button button-secondary" onClick={() => { setQuery(""); setStatusFilter("all"); }}>絞り込みを解除</button>
          <p role="status">{projects.length}件中 {filteredProjects.length}件を表示。上の採算集計は会社全体です。</p>
        </section>
        {filteredProjects.length === 0 && <p>条件に一致する現場はありません。検索条件を変更してください。</p>}
        <section className="project-grid" aria-label="現場">
        {filteredProjects.map((project) => {
          const presentation = profitPresentation(project);
          const profit = presentation.amount;
          const margin = presentation.margin;
          const loss = profit < 0;
          const open = () => navigate(`/projects/${project.id}`);
          return (
            <article key={project.id} className={`project-card project-summary-card${loss && presentation.finalized ? " is-loss" : ""}`}
              tabIndex={0} role="link" onClick={open} onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); open(); }
              }}>
              <div className="project-card-header">
                <div><p className="project-meta">{project.structure} ・ {project.areaTsubo.toLocaleString("ja-JP")}坪</p><h2>{project.name || project.address}</h2>{project.name && <p className="project-address">{project.address}</p>}</div>
                {presentation.badge && <span className={`status-badge ${loss ? "status-loss" : profit > 0 ? "status-profit" : "status-neutral"}`}><span className="status-dot" />{presentation.badge}</span>}
              </div>
              <span className="additional-work-badge">付帯工事：{project.hasAdditionalWork == null ? "未設定" : project.hasAdditionalWork ? "あり" : "なし"}</span>
              <p className="project-date">開始日 {date(project.startDate)}</p>
              <p>{scheduleStatus(project, today).label}</p>
              <div className="project-financials">
                <div className="financial-item"><span>請負金額（税込）</span><strong>{yen(project.contractPrice)}</strong></div>
                <div className="financial-item"><span>登録済み原価</span><strong>{yen(project.cost)}</strong></div>
                <div className="financial-item"><span>{presentation.label}</span><strong className={loss ? "text-danger" : presentation.finalized ? "text-success" : ""}>{yen(profit)}</strong></div>
                <div className="financial-item"><span>{presentation.rateLabel}</span><strong className={loss ? "text-danger" : ""}>{margin === null ? "—" : `${Math.floor(margin)}%`}</strong></div>
              </div>
              <p className="accounting-note">{!presentation.finalized && missingCostNote}</p>
              {presentation.warning && <p className="text-danger">{presentation.warning}</p>}
              {!project.taxBasisConfirmed && <p className="tax-warning">税込基準の金額が未確認です</p>}
              <TargetProfitMargin label={presentation.rateLabel} current={margin} target={project.targetProfitMargin} />
              <div className="project-card-footer"><span>詳細を見る</span><span className="arrow-icon">→</span></div>
            </article>
          );
        })}
      </section></>}
    </main>
  );
}
