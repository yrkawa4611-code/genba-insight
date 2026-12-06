export type ProfitProject = {
  contractPrice: number;
  cost: number;
  saleIncome: number;
  completedDate: string | null;
  profitFinalizedAt: string | null;
  taxBasisConfirmed: boolean;
};

export const accountingNote = "税込ベースの管理用採算であり、会計上の利益とは異なります。人工は内部原価として税を加算しません。";
export const marginNote = "率の分母は請負金額（税込）です。（請負金額＋金属売却収入−登録済み原価）÷請負金額×100で計算します。";
export const missingCostNote = "未入力・今後発生する原価は含みません";
export const taxReviewNote = "請負金額・登録済み原価・金属売却収入を支払・受取の税込金額と照合し、必要な修正をしてください。人工は原価計算用の単価×人工数で確認してください。";

export function profitPresentation(project: ProfitProject) {
  const amount = project.contractPrice + project.saleIncome - project.cost;
  const finalized = Boolean(project.profitFinalizedAt);
  const label = finalized ? "確定粗利" : project.completedDate ? "暫定粗利" : "現時点の差額";
  return {
    amount, finalized, label,
    rateLabel: finalized ? "確定粗利率" : project.completedDate ? "暫定粗利率" : "現時点の差額率",
    margin: project.contractPrice > 0 ? amount / project.contractPrice * 100 : null,
    badge: finalized ? amount < 0 ? "赤字" : amount > 0 ? "黒字" : "収支同額" : null,
    warning: !finalized && amount < 0 ? "入力済み原価が収入を超過" : null,
  };
}

export function summarizeProfit(projects: ProfitProject[]) {
  return projects.reduce((totals, project) => {
    const profit = profitPresentation(project);
    return {
      contractPrice: totals.contractPrice + project.contractPrice,
      cost: totals.cost + project.cost,
      saleIncome: totals.saleIncome + project.saleIncome,
      difference: totals.difference + profit.amount,
      confirmedProfit: totals.confirmedProfit + (profit.finalized ? profit.amount : 0),
      finalizedCount: totals.finalizedCount + (profit.finalized ? 1 : 0),
      lossCount: totals.lossCount + (profit.finalized && profit.amount < 0 ? 1 : 0),
      unconfirmedCount: totals.unconfirmedCount + (project.taxBasisConfirmed ? 0 : 1),
    };
  }, { contractPrice: 0, cost: 0, saleIncome: 0, difference: 0, confirmedProfit: 0, finalizedCount: 0, lossCount: 0, unconfirmedCount: 0 });
}
