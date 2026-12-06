import { accountingNote } from "../profit";
import DisposalCostDescription, { type DisposalSnapshot } from "../components/DisposalCostDescription";
import LaborCostDescription from "../components/LaborCostDescription";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { apiUrl, authFetch } from "../auth";
import { categoryLabels, isMetalSale, normalizeCostDetail, type CostCategory } from "../costCategories";

type CostEntry = DisposalSnapshot & {
  id: number;
  category: CostCategory;
  detail: string | null;
  amount: number;
  laborCount: number | null;
  laborUnitPrice: number | null;
  occurredAt: string;
  memo: string | null;
  project: {
    id: number;
    name: string | null;
    address: string;
  };
};

const yen = (value: number) => `¥${value.toLocaleString("ja-JP")}`;
type CategoryFilter = "ALL" | CostCategory | "SALE";
const categoryFilters: { value: CategoryFilter; label: string }[] = [
  { value: "ALL", label: "すべて" },
  ...(Object.keys(categoryLabels) as CostCategory[]).map((value) => ({ value, label: categoryLabels[value] })),
  { value: "SALE", label: "売却収入" },
];

const date = (value: string) => new Intl.DateTimeFormat("ja-JP", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  timeZone: "Asia/Tokyo",
}).format(new Date(value));

export default function CostListPage() {
  const navigate = useNavigate();
  const [costs, setCosts] = useState<CostEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<CategoryFilter>("ALL");
  const filteredCosts = costs.filter((entry) => {
    if (selectedCategory === "ALL") return true;
    if (selectedCategory === "SALE") return isMetalSale(entry);
    return entry.category === selectedCategory && !isMetalSale(entry);
  });

  useEffect(() => {
    let isCancelled = false;

    const loadCosts = async () => {
      try {
        const response = await authFetch(`${apiUrl}/costs`);

        if (!response.ok) {
          throw new Error("原価一覧の取得に失敗しました。");
        }

        const data = await response.json() as CostEntry[];
        if (!isCancelled) {
          setCosts(data);
          setError("");
        }
      } catch (loadError) {
        if (!isCancelled) {
          setError(loadError instanceof Error ? loadError.message : "通信エラーが発生しました。");
        }
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadCosts();
    return () => { isCancelled = true; };
  }, []);

  return (
    <main className="project-page cost-list-page">
      <header className="page-header">
        <div>
          <p className="eyebrow">COSTS</p>
          <h1>原価一覧</h1>
          <p className="page-description">会社内の全現場に登録された原価を新しい順に確認できます</p>
        </div>
        <button className="button button-secondary" type="button" onClick={() => navigate("/projects")}>← 現場一覧</button>
      </header>

      <p>税込金額を基準に集計。支払額（税込）・受取額（税込）、人工は内部原価です。</p><p className="accounting-note">{accountingNote}</p>
      {!isLoading && !error && (
        <div className="cost-filters">
          <div className="cost-filter-chips" role="group" aria-label="カテゴリー絞り込み">
            {categoryFilters.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                className="cost-filter-chip"
                aria-pressed={selectedCategory === value}
                onClick={() => setSelectedCategory(value)}
              >{label}</button>
            ))}
          </div>
          <p className="cost-filter-count" role="status">
            表示件数：{filteredCosts.length.toLocaleString("ja-JP")}件 / 全{costs.length.toLocaleString("ja-JP")}件
          </p>
        </div>
      )}
      {isLoading && <div className="state-panel" role="status"><span className="loading-dot" />原価一覧を読み込み中です...</div>}
      {!isLoading && error && <div className="state-panel state-panel-error" role="alert">{error}</div>}
      {!isLoading && !error && costs.length === 0 && selectedCategory === "ALL" && (
        <div className="empty-state"><h2>登録された原価はありません</h2><p>各現場の詳細画面から原価を登録できます。</p></div>
      )}
      {!isLoading && !error && filteredCosts.length === 0 && selectedCategory !== "ALL" && (
        <div className="empty-state"><h2>該当する原価はありません</h2><p>別のカテゴリー、または「すべて」を選択してください。</p></div>
      )}
      {!isLoading && !error && filteredCosts.length > 0 && (
        <section className="cost-list" aria-label="原価">
          <div className="cost-list-header" aria-hidden="true">
            <span>発生日</span><span>現場</span><span>カテゴリー</span><span>税込額／内部原価</span><span>メモ</span><span />
          </div>
          {filteredCosts.map((entry) => {
            const openProject = () => navigate(`/projects/${entry.project.id}`);
            const sale = isMetalSale(entry);
            return (
              <article
                key={entry.id}
                className="cost-list-row"
                role="link"
                tabIndex={0}
                onClick={openProject}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    openProject();
                  }
                }}
              >
                <span className="cost-list-date" data-label="発生日">{date(entry.occurredAt)}</span>
                <strong className="cost-list-project" data-label="現場">
                  <span>{entry.project.name || entry.project.address}{entry.project.name && <small className="cost-project-address">{entry.project.address}</small>}</span>
                </strong>
                <span className="cost-list-category" data-label="カテゴリー">
                  <span>{sale ? "売却収入" : categoryLabels[entry.category]}</span>
                  {entry.detail && <small>{normalizeCostDetail(entry.category, entry.detail)}</small>}
                  <LaborCostDescription {...entry} />
              <DisposalCostDescription {...entry} />
                </span>
                <strong className={`cost-list-amount${sale ? " text-success" : ""}`} data-label={sale ? "受取額（税込）" : entry.category === "LABOR" ? "内部原価" : "支払額（税込）"}>{sale ? "+" : ""}{yen(entry.amount)}</strong>
                <span className="cost-list-memo" data-label="メモ">{entry.memo || "—"}</span>
                <span className="cost-list-arrow" aria-hidden="true">→</span>
              </article>
            );
          })}
        </section>
      )}
    </main>
  );
}
