import { accountingNote, taxReviewNote } from "../profit";
import { useUnsavedChanges } from "../components/UnsavedChanges";
import { apiUrl, authFetch } from "../auth";
import ScheduleFields from "../components/ScheduleFields";
import { japanToday, dateKey } from "../schedule";
import { useEffect, useState } from "react";
import {
  useNavigate,
  useParams,
} from "react-router-dom";

type Project = {
  id: number;
  laborUnitPrice: number | null;
  hasAdditionalWork: boolean | null; targetProfitMargin: number | null;
  name: string | null;
  address: string;
  structure: string;
  areaTsubo: number;
  contractPrice: number;
  taxBasisConfirmed: boolean;
  profitFinalizedAt: string | null;
  startDate: string;
  plannedEndDate: string | null;
  completedDate: string | null;
  originalPlannedEndDate?: string | null;
  cost: number;
};

type UpdateProjectInput = Omit<
  Project,
  "id" | "cost" | "profitFinalizedAt"
>;

type Props = {
  updateProject: (
    id: number,
    project: UpdateProjectInput,
  ) => Promise<void>;
};

const toDateInputValue = (value: string) =>
  new Intl.DateTimeFormat("sv-SE", {
    timeZone: "Asia/Tokyo",
  }).format(new Date(value));

export default function ProjectEditPage({ updateProject }: Props) {
  const { id } = useParams();
  // Mount a fresh loader per project; parent list refreshes never reset the draft.
  return <ProjectEditLoader key={id} id={Number(id)} updateProject={updateProject} />;
}

function ProjectEditLoader({ id, updateProject }: { id: number } & Props) {
  const [project, setProject] = useState<Project | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await authFetch(apiUrl + "/projects/" + id);
        if (!response.ok) throw new Error("現場の取得に失敗しました。");
        const latest: Project = await response.json();
        if (!cancelled) setProject(latest);
      } catch (error) {
        if (!cancelled) setError(error instanceof Error ? error.message : "通信エラーが発生しました。");
      }
    })();
    return () => { cancelled = true; };
  }, [id]);
  if (error) return <div className="project-page" role="alert">{error}</div>;
  if (!project) return <div className="project-page">現場を読み込み中です...</div>;
  if (project.profitFinalizedAt) return <div className="project-page"><p>採算確定済みのため編集できません。現場詳細で確定を解除してください。</p><a href={`/projects/${id}`}>現場詳細を開く</a></div>;
  return <ProjectEditForm project={project} updateProject={updateProject} />;
}

type FormProps = {
  project: Project;
  updateProject: (
    id: number,
    project: UpdateProjectInput,
  ) => Promise<void>;
};

function ProjectEditForm({
  project,
  updateProject,
}: FormProps) {
  const navigate = useNavigate();
  const [additionalWork, setAdditionalWork] = useState(project.hasAdditionalWork == null ? "" : String(project.hasAdditionalWork));
  const [laborUnitPrice, setLaborUnitPrice] = useState(project.laborUnitPrice?.toString() ?? "");
  const [name, setName] = useState(project.name ?? "");
  const [targetProfitMargin, setTargetProfitMargin] = useState(project.targetProfitMargin?.toString() ?? "");

  const [address, setAddress] =
    useState(project.address);

  const [structure, setStructure] =
    useState(project.structure);

  const [areaTsubo, setAreaTsubo] = useState(
    project.areaTsubo.toString(),
  );

  const [taxBasisConfirmed, setTaxBasisConfirmed] = useState(project.taxBasisConfirmed);
  const [contractPrice, setContractPrice] =
    useState(project.contractPrice.toString());

  const [startDate, setStartDate] = useState(
    toDateInputValue(project.startDate),
  );

  const [plannedEndDate, setPlannedEndDate] = useState(dateKey(project.plannedEndDate));
  const [completedDate, setCompletedDate] = useState(dateKey(project.completedDate));
  const [isSubmitting, setIsSubmitting] =
    useState(false);

  const [error, setError] = useState("");

  const unitPrice =
    Number(areaTsubo) > 0
      ? Number(contractPrice) / Number(areaTsubo)
      : 0;
  const unsaved = useUnsavedChanges([additionalWork, laborUnitPrice, name, targetProfitMargin, address, structure, areaTsubo, taxBasisConfirmed, contractPrice, startDate, plannedEndDate, completedDate]);

  const handleSubmit = async (
    event: React.FormEvent,
  ) => {
    event.preventDefault();
    setError("");
    if ((plannedEndDate && plannedEndDate < startDate) || (completedDate && completedDate < startDate) || (completedDate && completedDate > japanToday())) {
      setError("完工予定日・完工日は着工日以降、完工日は今日以前で入力してください。");
      return;
    }
    setIsSubmitting(true);

    try {
      await updateProject(project.id, {
        hasAdditionalWork: additionalWork === "" ? null : additionalWork === "true",
        name: name.trim() || null,
        laborUnitPrice: laborUnitPrice === "" ? null : Number(laborUnitPrice),
        targetProfitMargin: targetProfitMargin === "" ? null : Number(targetProfitMargin),
        address,
        structure,
        areaTsubo: Number(areaTsubo),
        contractPrice: Number(contractPrice),
        taxBasisConfirmed,
        startDate,
        plannedEndDate: plannedEndDate || null,
        completedDate: completedDate || null,
      });

      unsaved.reset();
      navigate(`/projects/${project.id}`);
    } catch (requestError) {
      setError(
        requestError instanceof Error
          ? requestError.message
          : "通信エラーが発生しました。",
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="project-page">
      {unsaved.confirmation}
      <h1>現場編集</h1>

      <form
        className="project-card"
        onSubmit={handleSubmit}
      >
        <fieldset disabled={isSubmitting} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
        <div>
          <label htmlFor="labor-unit-price">原価計算用の人工単価（1人・1日／円・任意）</label>
          <input id="labor-unit-price" type="number" min="1" max="1000000" step="1" value={laborUnitPrice} onChange={(event) => setLaborUnitPrice(event.target.value)} placeholder="20000" />
        </div>
        <div>
          <label htmlFor="target-margin">目標粗利率（任意・％）</label>
          <input id="target-margin" type="number" min="0" max="100" step="1" placeholder="30" value={targetProfitMargin} onChange={(event) => setTargetProfitMargin(event.target.value)} />
        </div>
        <div>
          <label htmlFor="additional-work">付帯工事</label>
          <select id="additional-work" value={additionalWork} onChange={(event) => setAdditionalWork(event.target.value)}>
            <option value="">未設定</option>
            <option value="true">あり</option>
            <option value="false">なし</option>
          </select>
        </div>
        <div>
          <label htmlFor="project-name">工事名（任意）</label>
          <input id="project-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="田中様邸 解体工事" />
        </div>
        <div>
          <label htmlFor="project-address">住所</label>

          <input
            id="project-address"
            value={address}
            onChange={(event) =>
              setAddress(event.target.value)
            }
            required
          />
        </div>

        <div>
          <label>構造</label>

          <input
            value={structure}
            onChange={(event) =>
              setStructure(event.target.value)
            }
            required
          />
        </div>

        <div>
          <label>坪数</label>

          <input
            type="number"
            min="0.01"
            step="any"
            value={areaTsubo}
            onChange={(event) =>
              setAreaTsubo(event.target.value)
            }
            required
          />
        </div>

        <div>
          <label htmlFor="project-contract-price">請負金額（税込）</label>

          <input
            id="project-contract-price"
            type="number"
            min="0"
            max="2147483647"
            step="1"
            value={contractPrice}
            onChange={(event) =>
              setContractPrice(event.target.value)
            }
            required
          />
        </div>

        <div>
          <label>坪単価（自動計算）</label>

          <p>
            {unitPrice.toLocaleString()}円 / 坪
          </p>
        </div>

        <div>
          <label>着工日</label>

          <input
            type="date"
            value={startDate}
            onChange={(event) =>
              setStartDate(event.target.value)
            }
            required
          />
        </div>

        <ScheduleFields startDate={startDate} plannedEndDate={plannedEndDate} completedDate={completedDate} onPlannedChange={setPlannedEndDate} onCompletedChange={setCompletedDate} />
        <p className="accounting-note">{accountingNote}</p>
        <p>{taxReviewNote}</p>
        <label className="tax-check"><input type="checkbox" checked={taxBasisConfirmed} onChange={event => setTaxBasisConfirmed(event.target.checked)}  />税込基準の金額確認済み</label>
        {!taxBasisConfirmed && <p role="status">金額基準が未確認です。採算確定前に確認してください。</p>}
        {error && <p role="alert">{error}</p>}

        <button
          type="submit"
          disabled={isSubmitting}
        >
          {isSubmitting ? "更新中..." : "更新"}
        </button>
        </fieldset>
      </form>
    </div>
  );
}
