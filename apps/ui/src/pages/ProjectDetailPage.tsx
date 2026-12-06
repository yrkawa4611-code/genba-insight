import { useIsAdmin } from "../identity";
import { useUnsavedChanges } from "../components/UnsavedChanges";
import { accountingNote, marginNote, missingCostNote, profitPresentation, taxReviewNote } from "../profit";
import { isLegacyDisposal } from "../disposal";
import DisposalCostDescription, { type DisposalSnapshot } from "../components/DisposalCostDescription";
import LaborCostDescription from "../components/LaborCostDescription";
import { useCallback, useEffect, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { dateKey, japanToday, scheduleStatus } from "../schedule";
import TargetProfitMargin from "../components/TargetProfitMargin";
import { apiUrl, authFetch } from "../auth";
import { categoryLabels, isMetalSale, normalizeCostDetail, type CostCategory } from "../costCategories";

type CostEntry = DisposalSnapshot & {
  id: number;
  projectId: number;
  category: CostCategory;
  detail: string | null;
  amount: number;
  laborCount: number | null;
  laborUnitPrice: number | null;
  occurredAt: string;
  memo: string | null;
};

type Project = {
  id: number;
  startDate: string;
  plannedEndDate: string | null;
  originalPlannedEndDate?: string | null;
  completedDate: string | null;
  profitFinalizedAt: string | null;
  taxBasisConfirmed: boolean;
  laborUnitPrice: number | null;
  hasAdditionalWork: boolean | null; targetProfitMargin: number | null;
  name: string | null;
  address: string;
  structure: string;
  areaTsubo: number;
  contractPrice: number;
  cost: number;
  saleIncome: number;
};

type ProjectDetail = Project & {
  costs: CostEntry[];
};

type Props = {
  projects: Project[];
  deleteProject: (id: number) => Promise<void>;
  updateProjectCost: (id: number, cost: number, saleIncome: number) => void;
};

const categoryColors: Record<CostCategory, string> = {
  DISPOSAL: "#ff6b2c",
  LABOR: "#f4b942",
  VEHICLE: "#2dd4bf",
  MACHINERY: "#60a5fa",
  ATTACHMENT: "#a78bfa",
  LEASE: "#f472b6",
  SUBCONTRACT: "#84cc16",
  MISC: "#94a3b8",
};

const detailOptions: Partial<Record<CostCategory, string[]>> = {
  DISPOSAL: [
    "木くず",
    "生木",
    "コンクリートガラ",
    "アスファルトガラ",
    "石膏ボード",
    "金属",
    "混合",
    "紙",
    "ガラス・陶器",
    "土",
    "畳",
    "布",
    "廃プラスチック",
    "タイヤ",
    "家電",
    "家財",
    "石",
    "その他",
  ],
  VEHICLE: ["2t", "3t", "4t", "8t", "10t"],
  MACHINERY: ["30クラス", "40クラス", "0.25㎥", "0.45㎥", "0.7㎥"],
  ATTACHMENT: ["フォーク", "クラッシャー", "パクラ", "ブレーカー", "カッター"],
};

export default function ProjectDetailPage({
  projects,
  deleteProject,
  updateProjectCost,
}: Props) {
  const { id } = useParams();
  const navigate = useNavigate();
  const isAdmin = useIsAdmin();
  const projectId = Number(id);

  const [project, setProject] = useState<ProjectDetail | null>(null);

  const [expandedCategory, setExpandedCategory] = useState<CostCategory | null>(
    null,
  );

  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState("");

  const [category, setCategory] = useState<CostCategory>("DISPOSAL");

  const [detail, setDetail] = useState("");
  const [preserveLegacyDisposal, setPreserveLegacyDisposal] = useState(true);

  const [amount, setAmount] = useState("");
  const [laborCount, setLaborCount] = useState("");
  const [disposalQuantity, setDisposalQuantity] = useState("");
  const [disposalUnit, setDisposalUnit] = useState("㎥");
  const [disposalUnitPrice, setDisposalUnitPrice] = useState("");
  const [disposalTaxRate, setDisposalTaxRate] = useState("10");

  const [occurredAt, setOccurredAt] = useState(
    japanToday(),
  );

  const [memo, setMemo] = useState("");

  const [editingCostId, setEditingCostId] = useState<number | null>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");

  const [isDeleting, setIsDeleting] = useState(false);

  const [deleteError, setDeleteError] = useState("");

  const [deletingCostId, setDeletingCostId] = useState<number | null>(null);

  const [costActionError, setCostActionError] = useState("");
  const actionBusy = useRef(false);
  const [financialBusy, setFinancialBusy] = useState(false);
  const [financialError, setFinancialError] = useState("");
  const [reviewAcknowledged, setReviewAcknowledged] = useState(false);
  const [refreshError, setRefreshError] = useState("");
  const [isRefreshing, setIsRefreshing] = useState(false);
  const locked = Boolean(project?.profitFinalizedAt);
  const mutationBusy = financialBusy || isSubmitting || isDeleting || deletingCostId !== null || isRefreshing || Boolean(refreshError);


  const fetchProject = useCallback(async () => {
    if (!Number.isInteger(projectId) || projectId <= 0) {
      throw new Error("現場IDが正しくありません。");
    }

    const response = await authFetch(`${apiUrl}/projects/${projectId}`);

    if (response.status === 404) {
      throw new Error("現場が見つかりません");
    }

    if (!response.ok) {
      throw new Error("現場詳細の取得に失敗しました。");
    }

    return (await response.json()) as ProjectDetail;
  }, [projectId]);

  const refreshProjectAfterMutation = async (successMessage: string) => {
    try {
      const latest = await fetchProject();
      setProject(latest);
      updateProjectCost(latest.id, latest.cost, latest.saleIncome);
      setRefreshError("");
    } catch {
      setRefreshError(`${successMessage}。最新の現場情報を取得できませんでした。再入力せず「現場情報を再取得」を押してください。`);
    }
  };

  const retryProjectRefresh = async () => {
    if (actionBusy.current) return;
    actionBusy.current = true;
    setIsRefreshing(true);
    try { await refreshProjectAfterMutation("変更は反映済みです"); }
    finally { actionBusy.current = false; setIsRefreshing(false); }
  };

  useEffect(() => {
    let isCancelled = false;

    const loadProject = async () => {
      try {
        const data = await fetchProject();

        if (isCancelled) {
          return;
        }

        setProject(data);
        setLoadError("");
        updateProjectCost(data.id, data.cost, data.saleIncome);
      } catch (error) {
        if (isCancelled) {
          return;
        }

        setLoadError(
          error instanceof Error ? error.message : "通信エラーが発生しました。",
        );
      } finally {
        if (!isCancelled) {
          setIsLoading(false);
        }
      }
    };

    void loadProject();

    return () => {
      isCancelled = true;
    };
  }, [fetchProject, updateProjectCost]);

  const editingEntry = project?.costs.find((entry) => entry.id === editingCostId);
  const legacyLabor = category === "LABOR" && editingEntry?.category === "LABOR" && editingEntry.laborUnitPrice === null && editingEntry.laborCount === null;
  const disposal = category === "DISPOSAL" && detail !== "金属";
  const legacyDisposal = preserveLegacyDisposal && disposal && editingEntry !== undefined && isLegacyDisposal(editingEntry);
  const unsaved = useUnsavedChanges([category, detail, amount, laborCount, disposalQuantity, disposalUnit, disposalUnitPrice, disposalTaxRate, occurredAt, memo, legacyDisposal]);
  const calculatedDisposal = disposal && !legacyDisposal;
  const quantityValue = Number(disposalQuantity);
  const priceValue = Number(disposalUnitPrice);
  const validDisposalInput = disposalQuantity !== "" && disposalUnitPrice !== "" && quantityValue > 0 && quantityValue <= 100000 && Math.abs(quantityValue * 10 - Math.round(quantityValue * 10)) < 1e-8 && Number.isInteger(priceValue) && priceValue >= 0 && priceValue <= 1000000;
  const disposalSubtotal = validDisposalInput ? Math.floor(Math.round(quantityValue * 10) * priceValue / 10) : null;
  const disposalTax = disposalSubtotal === null ? null : Math.floor(disposalSubtotal * Number(disposalTaxRate) / 100);
  const disposalTotal = disposalSubtotal === null || disposalTax === null ? null : disposalSubtotal + disposalTax;
  const calculatedLabor = category === "LABOR" && !legacyLabor;
  const effectiveLaborRate = editingEntry?.category === "LABOR" ? editingEntry.laborUnitPrice : project?.laborUnitPrice;
  const laborPreview = effectiveLaborRate != null && laborCount !== "" ? Math.round(Number(laborCount) * effectiveLaborRate) : null;

  const handleCostSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (actionBusy.current || refreshError || locked) return;
    actionBusy.current = true;
    setSubmitError("");
    setIsSubmitting(true);

    try {
      const isEditing = editingCostId !== null;

      const url = isEditing
        ? `${apiUrl}/projects/${projectId}/costs/${editingCostId}`
        : `${apiUrl}/projects/${projectId}/costs`;

      const response = await authFetch(url, {
        method: isEditing ? "PUT" : "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          category,
          detail: isEditing ? detail || null : detail || undefined,
          amount: calculatedLabor || calculatedDisposal ? undefined : Number(amount),
          ...(calculatedDisposal ? { disposalQuantity: Number(disposalQuantity), disposalUnit, disposalUnitPrice: Number(disposalUnitPrice), disposalTaxRate: Number(disposalTaxRate) } : {}),
          laborCount: calculatedLabor ? Number(laborCount) : undefined,
          occurredAt,
          memo: isEditing ? memo.trim() || null : memo.trim() || undefined,
        }),
      });

      if (!response.ok) {
        throw new Error(
          (await response.json()).message || (isEditing ? "工事原価の更新に失敗しました。" : "工事原価の登録に失敗しました。"),
        );
      }

      cancelCostEdit();

      await refreshProjectAfterMutation(isEditing ? "原価は更新済みです" : "原価は登録済みです");
    } catch (error) {
      setSubmitError(
        error instanceof Error ? error.message : "通信エラーが発生しました。",
      );
    } finally {
      setIsSubmitting(false);
      actionBusy.current = false;
    }
  };

  const startCostEdit = (entry: CostEntry) => {
    if (actionBusy.current || refreshError || locked) return;
    unsaved.confirmDiscard(() => loadCostEdit(entry));
  };

  const loadCostEdit = (entry: CostEntry) => {
    unsaved.reset([entry.category, normalizeCostDetail(entry.category, entry.detail) ?? "", entry.amount.toString(), entry.laborCount?.toString() ?? "", entry.disposalQuantity?.toString() ?? "", entry.disposalUnit ?? "㎥", entry.disposalUnitPrice?.toString() ?? "", entry.disposalTaxRate?.toString() ?? "10", entry.occurredAt.slice(0, 10), entry.memo ?? "", isLegacyDisposal(entry)]);
    setEditingCostId(entry.id);
    setPreserveLegacyDisposal(true);
    setCategory(entry.category);
    setDetail(normalizeCostDetail(entry.category, entry.detail) ?? "");
    setAmount(entry.amount.toString());
    setDisposalQuantity(entry.disposalQuantity?.toString() ?? "");
    setDisposalUnit(entry.disposalUnit ?? "㎥");
    setDisposalUnitPrice(entry.disposalUnitPrice?.toString() ?? "");
    setDisposalTaxRate(entry.disposalTaxRate?.toString() ?? "10");
    setLaborCount(entry.laborCount?.toString() ?? "");
    setOccurredAt(entry.occurredAt.slice(0, 10));
    setMemo(entry.memo ?? "");
    setSubmitError("");
  };

  const cancelCostEdit = () => {
    const today = japanToday();
    unsaved.reset(["DISPOSAL", "", "", "", "", "㎥", "", "10", today, "", false]);
    setPreserveLegacyDisposal(true);
    setEditingCostId(null);
    setCategory("DISPOSAL");
    setDetail("");
    setAmount("");
    setLaborCount("");
    setDisposalQuantity("");
    setDisposalUnit("㎥");
    setDisposalUnitPrice("");
    setDisposalTaxRate("10");
    setOccurredAt(today);
    setMemo("");
    setSubmitError("");
  };

  const handleCostDelete = async (costId: number) => {
    if (actionBusy.current || refreshError || locked) return;
    if (!window.confirm("この工事原価を削除しますか？")) {
      return;
    }

    actionBusy.current = true;
    setCostActionError("");
    setDeletingCostId(costId);

    try {
      const response = await authFetch(
        `${apiUrl}/projects/${projectId}/costs/${costId}`,
        {
          method: "DELETE",
        },
      );

      if (!response.ok) {
        throw new Error((await response.json()).message || "工事原価の削除に失敗しました。");
      }

      if (editingCostId === costId) cancelCostEdit();
      await refreshProjectAfterMutation("原価は削除済みです");
    } catch (error) {
      setCostActionError(
        error instanceof Error ? error.message : "通信エラーが発生しました。",
      );
    } finally {
      setDeletingCostId(null);
      actionBusy.current = false;
    }
  };

  const handleDelete = async () => {
    if (actionBusy.current || refreshError || locked) return;
    if (!window.confirm("本当に削除しますか？")) {
      return;
    }

    actionBusy.current = true;
    setDeleteError("");
    setIsDeleting(true);

    try {
      await deleteProject(projectId);
      unsaved.reset();
      navigate("/projects");
    } catch (error) {
      setDeleteError(
        error instanceof Error ? error.message : "通信エラーが発生しました。",
      );
    } finally {
      setIsDeleting(false);
      actionBusy.current = false;
    }
  };

  const changeFinancialState = async (action: "finalize" | "reopen" | "tax-basis", confirmed = true) => {
    if (action === "finalize") {
      unsaved.confirmDiscard(() => { void performFinancialState(action, confirmed); });
      return;
    }
    await performFinancialState(action, confirmed);
  };

  const performFinancialState = async (action: "finalize" | "reopen" | "tax-basis", confirmed: boolean) => {
    if (actionBusy.current || refreshError) return;
    actionBusy.current = true;
    setFinancialBusy(true);
    setFinancialError("");
    try {
      const response = await authFetch(`${apiUrl}/projects/${projectId}/${action}`, {
        method: action === "tax-basis" ? "PUT" : "POST",
        ...(action === "tax-basis" ? { headers: { "Content-Type": "application/json" }, body: JSON.stringify({ taxBasisConfirmed: confirmed }) } : {}),
      });
      if (!response.ok) throw new Error((await response.json()).message || "採算状態を更新できませんでした。");
      // Reflect committed status immediately, even if refreshing costs fails afterwards.
      const saved = await response.json() as Project;
      setProject(current => current ? { ...current, profitFinalizedAt: saved.profitFinalizedAt, taxBasisConfirmed: saved.taxBasisConfirmed } : current);
      if (saved.profitFinalizedAt) cancelCostEdit();
      setReviewAcknowledged(false);
      await refreshProjectAfterMutation("採算状態は更新済みです");
    } catch (error) {
      setFinancialError(error instanceof Error ? error.message : "通信に失敗しました。");
    } finally {
      actionBusy.current = false;
      setFinancialBusy(false);
    }
  };

  if (isLoading) {
    return <div className="project-page">現場詳細を読み込み中です...</div>;
  }

  if (loadError || !project) {
    const projectExistsInList = projects.some((item) => item.id === projectId);

    return (
      <div className="project-page">
        {loadError ||
          (projectExistsInList
            ? "現場詳細を取得できませんでした。"
            : "現場が見つかりません")}
      </div>
    );
  }

  const presentation = profitPresentation(project);
  const profit = presentation.amount;
  const profitMargin =
    project.contractPrice > 0
      ? (profit / project.contractPrice) * 100
      : null;
  const isLoss = profit < 0;

  const categoryTotals = project.costs.reduce<Record<string, number>>(
    (totals, entry) => {
      if (isMetalSale(entry)) {
        return totals;
      }

      totals[entry.category] = (totals[entry.category] ?? 0) + entry.amount;

      return totals;
    },
    {},
  );

  const detailTotals = project.costs.reduce<Record<string, number>>(
    (totals, entry) => {
      if (!entry.detail || isMetalSale(entry)) {
        return totals;
      }

      const key = `${entry.category}:${normalizeCostDetail(entry.category, entry.detail)}`;

      totals[key] = (totals[key] ?? 0) + entry.amount;

      return totals;
    },
    {},
  );

  const costBreakdown = (
    Object.entries(categoryLabels) as [CostCategory, string][]
  )
    .map(([categoryKey, label]) => ({
      category: categoryKey,
      label,
      amount: categoryTotals[categoryKey] ?? 0,
      color: categoryColors[categoryKey],
    }))
    .filter((item) => item.amount > 0);
  const breakdownTotal = costBreakdown.reduce(
    (total, item) => total + item.amount,
    0,
  );
  let segmentStart = 0;
  const chartGradient = `conic-gradient(${costBreakdown
    .map((item) => {
      const segmentEnd = segmentStart + (item.amount / breakdownTotal) * 100;
      const segment = `${item.color} ${segmentStart}% ${segmentEnd}%`;
      segmentStart = segmentEnd;
      return segment;
    })
    .join(", ")})`;
  const chartLabel = `工事原価合計${project.cost.toLocaleString("ja-JP")}円。${costBreakdown
    .map(
      (item) =>
        `${item.label}${item.amount.toLocaleString("ja-JP")}円、${((item.amount / breakdownTotal) * 100).toFixed(1)}パーセント`,
    )
    .join("。")}`;

  return (
    <main className="project-page project-detail-page">
      {unsaved.confirmation}
      <header className="detail-header">
        <button className="back-button" type="button" onClick={() => navigate("/projects")}>
          <span aria-hidden="true">←</span> 現場一覧
        </button>
        <div className="detail-actions">
          <button className="button button-secondary" type="button" onClick={() => navigate("/projects/calendar")}>カレンダー</button>
          <button className="button button-secondary" type="button" disabled={locked || mutationBusy} onClick={() => navigate(`/projects/${project.id}/edit`)}>編集</button>
          {isAdmin && <button className="button button-danger" type="button" onClick={() => void handleDelete()} disabled={locked || mutationBusy}>
            {isDeleting ? "削除中..." : "削除"}
          </button>}
        </div>
      </header>

      {deleteError && <p role="alert">{deleteError}</p>}
      {refreshError && <div role="alert"><p>{refreshError}</p><button type="button" className="button button-secondary" disabled={isRefreshing} onClick={() => void retryProjectRefresh()}>{isRefreshing ? "取得中…" : "現場情報を再取得"}</button></div>}

      <section className="detail-hero">
        <div className="detail-title-row">
          <div>
            <p className="eyebrow">PROJECT DETAIL</p>
            <h1>{project.name || project.address}</h1>
            {project.name && <p className="project-address">{project.address}</p>}
            <span className="additional-work-badge">付帯工事：{project.hasAdditionalWork == null ? "未設定" : project.hasAdditionalWork ? "あり" : "なし"}</span>
            <div className="schedule-summary">
              <strong>{scheduleStatus(project).label}</strong>
              <span>着工日：{dateKey(project.startDate)}</span>
              <span>完工予定日：{dateKey(project.plannedEndDate) || "未設定"}</span>
              <span>実際の完工日：{dateKey(project.completedDate) || "未完工"}</span>
              {project.originalPlannedEndDate && dateKey(project.originalPlannedEndDate) !== dateKey(project.plannedEndDate) && <span>当初の完工予定日：{dateKey(project.originalPlannedEndDate)}</span>}
            </div>
            <p className="detail-subtitle">{project.structure} ・ {project.areaTsubo.toLocaleString("ja-JP")}坪</p>
          </div>
          {presentation.badge && <span className={`status-badge ${isLoss ? "status-loss" : profit > 0 ? "status-profit" : "status-neutral"}`}><span className="status-dot" />{presentation.badge}</span>}
        </div>
        <div className="detail-kpis">
          <div className="detail-kpi"><span>請負金額（税込）</span><strong>¥{project.contractPrice.toLocaleString("ja-JP")}</strong></div>
          <div className="detail-kpi"><span>登録済み原価</span><strong>¥{project.cost.toLocaleString("ja-JP")}</strong></div>
          <div className="detail-kpi"><span>{presentation.label}</span><strong className={isLoss ? "text-danger" : locked ? "text-success" : ""}>¥{profit.toLocaleString("ja-JP")}</strong></div>
          <div className="detail-kpi">
            <span>{presentation.rateLabel}</span><strong className={isLoss ? "text-danger" : ""}>{profitMargin === null ? "—" : `${Math.floor(profitMargin)}%`}</strong>
          </div>
        </div>
        <p>金属売却収入（受取額・税込）：¥{project.saleIncome.toLocaleString("ja-JP")}</p>
        {!locked && <p>{missingCostNote}</p>}
        {presentation.warning && <p className="text-danger">{presentation.warning}</p>}
        <p>税込金額を基準に集計</p><p className="accounting-note">{accountingNote}</p><p className="accounting-note">{marginNote}</p>
        <section className="detail-target-panel" aria-labelledby="target-profit-margin-title">
          <h2 id="target-profit-margin-title">目標粗利率</h2>
          <TargetProfitMargin label={presentation.rateLabel} current={profitMargin} target={project.targetProfitMargin} showDifference />
        </section>
      </section>

      <section className="project-card profit-controls" aria-label="採算状態">
        <h2>{presentation.label}</h2>
        <p>{project.taxBasisConfirmed ? "税込基準の金額確認済み" : "税込基準の金額が未確認です。既存金額は自動変換していません。"}</p>
        {!locked && <>
          <p>{taxReviewNote}</p>
          {!project.taxBasisConfirmed ? <>
            <label className="tax-check"><input type="checkbox" checked={reviewAcknowledged} disabled={mutationBusy} onChange={event => setReviewAcknowledged(event.target.checked)} />請負金額・原価・売却収入を確認・修正しました</label>
            <button className="button button-secondary" disabled={!reviewAcknowledged || mutationBusy} onClick={() => void changeFinancialState("tax-basis")}>税込基準の確認済みにする</button>
          </> : <button className="button button-secondary" disabled={mutationBusy} onClick={() => void changeFinancialState("tax-basis", false)}>金額基準を未確認に戻す</button>}
          <p>すべての原価・売却収入の入力が完了したことを確認してから採算を確定してください。完工だけでは確定されません。</p>
          {!project.completedDate && <p>確定するには現場編集で実際の完工日を入力してください。</p>}
          {isAdmin && <button className="button button-primary" disabled={!project.completedDate || !project.taxBasisConfirmed || mutationBusy} onClick={() => void changeFinancialState("finalize")}>{financialBusy ? "更新中…" : "採算を確定"}</button>}
        </>}
        {locked && <>
          <p>確定日時：{new Date(project.profitFinalizedAt!).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })}</p>
          <p>現場・日程・原価・売却収入は変更できません。修正する場合は確定を解除し、修正後に再確定してください。</p>
          {isAdmin && <button className="button button-secondary" disabled={mutationBusy} onClick={() => void changeFinancialState("reopen")}>{financialBusy ? "更新中…" : "確定を解除"}</button>}
        </>}
        {financialError && <p role="alert">{financialError}</p>}
      </section>

      <div className="detail-content-grid">
        <div className="detail-main-column">

      <section className="project-card detail-section-card">
        <div className="section-heading"><div><p className="eyebrow">COST BREAKDOWN</p><h2>工事原価内訳</h2></div><strong>¥{project.cost.toLocaleString("ja-JP")}</strong></div>

        {breakdownTotal > 0 ? (
          <div className="cost-chart-layout">
            <div
              className="cost-donut"
              role="img"
              aria-label={chartLabel}
              style={{ background: chartGradient }}
            >
              <div className="cost-donut-center" aria-hidden="true">
                <span>工事原価</span>
                <strong>¥{project.cost.toLocaleString("ja-JP")}</strong>
              </div>
            </div>
            <ul className="cost-chart-legend" aria-label="原価カテゴリー別の内訳">
              {costBreakdown.map((item) => {
                const percentage = (item.amount / breakdownTotal) * 100;

                return (
                  <li key={item.category}>
                    <span
                      className="legend-color"
                      style={{ backgroundColor: item.color }}
                      aria-hidden="true"
                    />
                    <span className="legend-name">{item.label}</span>
                    <strong>{item.amount.toLocaleString("ja-JP")}円</strong>
                    <span className="legend-percentage">
                      {percentage.toFixed(1)}%
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
        ) : (
          <div className="cost-chart-empty">原価データがありません</div>
        )}

          <div className="sale-income-panel">
            <div><p className="eyebrow">SALE INCOME</p><strong>金属売却収入</strong></div>
            <strong className="text-success">+¥{project.saleIncome.toLocaleString("ja-JP")}</strong>
          </div>

        {(Object.entries(categoryLabels) as [CostCategory, string][]).map(
          ([categoryKey, label]) => {
            const registeredDetails =
              detailOptions[categoryKey]?.filter(
                (detailName) =>
                  (detailTotals[`${categoryKey}:${detailName}`] ?? 0) > 0,
              ) ?? [];

            const canExpand = registeredDetails.length > 0;

            const isExpanded = expandedCategory === categoryKey;

            return (
              <div key={categoryKey}>
                <button
                  type="button"
                  className="cost-row"
                  aria-expanded={canExpand ? isExpanded : undefined}
                  onClick={() => {
                    if (canExpand) {
                      setExpandedCategory(isExpanded ? null : categoryKey);
                    }
                  }}
                  style={{ cursor: canExpand ? "pointer" : "default" }}
                >
                  <span>
                    {canExpand ? `${isExpanded ? "▼" : "▶"} ${label}` : label}
                  </span>

                  <span>
                    {(categoryTotals[categoryKey] ?? 0).toLocaleString()}円
                  </span>
                </button>

                {isExpanded &&
                  registeredDetails.map((detailName) => (
                    <div key={detailName} className="cost-row">
                      <span
                        style={{
                          paddingLeft: "24px",
                        }}
                      >
                        └ {detailName}
                      </span>

                      <span>
                        {detailTotals[
                          `${categoryKey}:${detailName}`
                        ].toLocaleString()}
                        円
                      </span>
                    </div>
                  ))}
              </div>
            );
          },
        )}
      </section>

      {!locked && <form className="project-card cost-form-card" onSubmit={handleCostSubmit}>
        <fieldset disabled={mutationBusy} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div className="section-heading"><div><p className="eyebrow">ADD COST</p><h2>{editingCostId === null ? "工事原価を登録" : "工事原価を編集"}</h2></div></div>

        <div className="form-field">
          <label htmlFor="cost-category">カテゴリ</label>

          <select
            id="cost-category"
            value={category}
            onChange={(event) => {
              setPreserveLegacyDisposal(false);
              setCategory(event.target.value as CostCategory);
              setDetail("");
            }}
            style={{
              width: "100%",
              padding: "14px",
              marginBottom: "12px",
            }}
          >
            {(Object.entries(categoryLabels) as [CostCategory, string][]).map(
              ([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ),
            )}
          </select>
        </div>

        {detailOptions[category] && (
          <div className="form-field">
            <label htmlFor="cost-detail">詳細</label>

            <select
              id="cost-detail"
              value={detail}
              onChange={(event) => {
                if (event.target.value === "金属") setPreserveLegacyDisposal(false);
                setDetail(event.target.value);
              }}
              required
              style={{
                width: "100%",
                padding: "14px",
                marginBottom: "12px",
              }}
            >
              <option value="">選択してください</option>

              {detailOptions[category]?.map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
        )}

        {calculatedDisposal ? (
          <div className="disposal-inputs">
            <div className="form-field"><label htmlFor="disposal-quantity">数量</label><input id="disposal-quantity" type="number" min="0.1" max="100000" step="0.1" value={disposalQuantity} onChange={(event) => setDisposalQuantity(event.target.value)} required /></div>
            <div className="form-field"><label htmlFor="disposal-unit">単位</label><select id="disposal-unit" value={disposalUnit} onChange={(event) => setDisposalUnit(event.target.value)}><option>㎥</option><option>kg</option><option value="t">t（トン）</option></select></div>
            <div className="form-field"><label htmlFor="disposal-price">税抜単価（円）</label><input id="disposal-price" type="number" min="0" max="1000000" step="1" value={disposalUnitPrice} onChange={(event) => setDisposalUnitPrice(event.target.value)} required /></div>
            <div className="form-field"><label htmlFor="disposal-tax">税率</label><select id="disposal-tax" value={disposalTaxRate} onChange={(event) => setDisposalTaxRate(event.target.value)}><option value="10">10%</option><option value="8">8%</option><option value="0">0%（非課税）</option></select></div>
            <div className="disposal-preview" aria-live="polite"><span>小計 {disposalSubtotal === null ? "—" : disposalSubtotal.toLocaleString("ja-JP")}円</span><span>消費税 {disposalTaxRate}%：{disposalTax === null ? "—" : disposalTax.toLocaleString("ja-JP")}円</span><strong>税込合計 {disposalTotal === null ? "—" : disposalTotal.toLocaleString("ja-JP")}円</strong>{disposalTotal !== null && disposalTotal > 2147483647 && <p role="alert">税込合計は2,147,483,647円以下にしてください。</p>}</div>
          </div>
        ) : calculatedLabor ? (
          <div className="form-field">
            <p>原価計算用の人工単価×人工数で計上する内部原価です。消費税は加算しません。</p>
            <label htmlFor="labor-count">人数（1日分・0.5人単位）</label>
            <input id="labor-count" type="number" min="0.5" max="1000" step="0.5" value={laborCount} onChange={(event) => setLaborCount(event.target.value)} required />
            {effectiveLaborRate == null ? <p role="alert">人工単価が未設定です。<button type="button" className="button button-secondary" onClick={() => navigate(`/projects/${projectId}/edit`)}>現場編集で単価を設定</button></p>
              : <p className="labor-calculation" aria-live="polite">{laborCount || "—"}人 × {effectiveLaborRate.toLocaleString("ja-JP")}円 = {laborPreview === null ? "—" : laborPreview.toLocaleString("ja-JP")}円{editingEntry?.category === "LABOR" && "（登録時の単価）"}</p>}
          </div>
        ) : (
          <div className="form-field">
            <label htmlFor="cost-amount">{category === "DISPOSAL" && detail === "金属" ? "受取額（税込）" : legacyLabor ? "内部原価（税加算なし）" : "支払額（税込）"}</label>
            {legacyLabor && <p>旧形式・人数／単価未記録</p>}
            {legacyDisposal && <p>旧形式・数量／単価／税率未記録</p>}
            <input id="cost-amount" type="number" min="1" step="1" value={amount} onChange={(event) => setAmount(event.target.value)} required />
          </div>
        )}

        <div className="form-field">
          <label htmlFor="cost-occurred-at">発生日</label>

          <input
            id="cost-occurred-at"
            type="date"
            value={occurredAt}
            onChange={(event) => setOccurredAt(event.target.value)}
            required
          />
        </div>

        <div className="form-field">
          <label htmlFor="cost-memo">メモ</label>

          <input
            id="cost-memo"
            value={memo}
            maxLength={200}
            onChange={(event) => setMemo(event.target.value)}
            placeholder="例：木くず処分"
          />
        </div>

        {submitError && <p role="alert">{submitError}</p>}

        <button className="form-submit" type="submit" disabled={mutationBusy || (calculatedLabor && effectiveLaborRate == null) || (calculatedDisposal && (disposalTotal === null || disposalTotal > 2147483647))}>
          {isSubmitting
            ? editingCostId === null
              ? "登録中..."
              : "更新中..."
            : editingCostId === null
              ? "原価を登録"
              : "原価を更新"}
        </button>

        {editingCostId !== null && (
          <button className="button-secondary cancel-button" type="button" onClick={() => unsaved.confirmDiscard(cancelCostEdit)}>
            編集をキャンセル
          </button>
        )}
        </fieldset>
      </form>}

      <section className="project-card detail-section-card history-card">
        <div className="section-heading"><div><p className="eyebrow">HISTORY</p><h2>登録履歴</h2></div><span className="count-badge">{project.costs.length}件</span></div>

        {project.costs.length === 0 && <p>登録された工事原価はありません。</p>}

        {costActionError && <p role="alert">{costActionError}</p>}

        {project.costs.map((entry) => (
          <div key={entry.id} className="cost-row history-row">
            <span className="history-description">
              {isMetalSale(entry) ? "受取額（税込）" : entry.category === "LABOR" ? "人工（内部原価）" : `${categoryLabels[entry.category]}・支払額（税込）`}
              {entry.detail ? ` / ${normalizeCostDetail(entry.category, entry.detail)}` : ""}
              <LaborCostDescription {...entry} />
              <DisposalCostDescription {...entry} />
              {entry.memo ? `（${entry.memo}）` : ""}
            </span>

            <span className="history-amount">
              <span className={isMetalSale(entry) ? "text-success" : ""}>
                {isMetalSale(entry) ? "+¥" : "¥"}{entry.amount.toLocaleString("ja-JP")}
              </span>{" / "}
              {new Date(entry.occurredAt).toLocaleDateString("ja-JP")}
            </span>

            <span
              style={{
                display: "flex",
                gap: "8px",
              }}
            >
              <button className="row-action"
                type="button"
                style={{ width: "auto" }}
                disabled={locked || mutationBusy}
                onClick={() => startCostEdit(entry)}
              >
                編集
              </button>

              {isAdmin && <button className="row-action row-delete"
                type="button"
                style={{ width: "auto" }}
                disabled={locked || mutationBusy}
                onClick={() => void handleCostDelete(entry.id)}
              >
                {deletingCostId === entry.id ? "削除中..." : "削除"}
              </button>}
            </span>
          </div>
        ))}
      </section>
        </div>

        <aside className="detail-side-column">
          <div className="side-label">原価の追加・編集</div>
        </aside>
      </div>
    </main>
  );
}
