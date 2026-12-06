import { useRef, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { apiUrl, markAuthenticated } from "../auth";

type Props = {
  onLogin: () => void;
};

export default function LoginPage({ onLogin }: Props) {
  const navigate = useNavigate();
  const location = useLocation();
  const [companyCode, setCompanyCode] = useState(location.state?.companyCode ?? "");
  const [loginId, setLoginId] = useState(location.state?.loginId ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const submitting = useRef(false);
  const [retryAt, setRetryAt] = useState(0);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (submitting.current) return;
    setError("");
    if (Date.now() < retryAt) {
      setError(`試行回数の上限に達しました。あと${Math.ceil((retryAt - Date.now()) / 60000)}分ほど待ってください。`);
      return;
    }
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(companyCode)) {
      setError("会社IDは半角英数字・ハイフン・アンダースコアで1〜50文字を入力してください（全角・空白不可）。");
      return;
    }
    if (!/^[A-Za-z0-9_-]{1,50}$/.test(loginId)) { setError("個人IDは半角英数字・ハイフン・アンダースコアで1〜50文字を入力してください。"); return; }
    if (!/^[\x21-\x7e]{8,72}$/.test(password)) {
      setError("パスワードは半角英数字・記号で8〜72文字を入力してください（全角・空白不可）。");
      return;
    }

    submitting.current = true;
    setIsSubmitting(true);

    try {
      const response = await fetch(`${apiUrl}/auth/login`, {
        method: "POST",
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          companyCode,
          loginId,
          password,
        }),
      });

      if (response.status === 429) {
        const seconds = Number(response.headers.get("Retry-After")) || 900;
        setRetryAt(Date.now() + seconds * 1000);
        setError(`ログインの試行回数が上限に達しました。${Math.ceil(seconds / 60)}分ほど待ってから再試行してください。`);
        return;
      }
      if (response.status === 401) {
        setError("会社ID・個人IDまたはパスワードが違います。");
        return;
      }

      if (!response.ok) {
        setError("ログインに失敗しました。入力内容を確認してください。");
        return;
      }

      markAuthenticated();
      onLogin();
      navigate("/projects", { replace: true });
    } catch {
      setError("通信に失敗しました。APIが起動しているか確認してください。");
    } finally {
      submitting.current = false;
      setIsSubmitting(false);
    }
  };

  return (
    <div className="page">
      <form className="login-card" onSubmit={handleSubmit}>
        <h1>Genba Insight</h1>
        <p className="subtitle">個人アカウントでログインしてください</p>
        {location.state?.passwordChanged === true && <p role="status">パスワードを変更しました。新しいパスワードでログインしてください。</p>}

        <div>
          <label htmlFor="company-code">会社ID</label>
          <input
            id="company-code"
            value={companyCode}
            onChange={(event) => setCompanyCode(event.target.value)}
            autoComplete="organization"
            autoCapitalize="none"
            spellCheck={false}
            maxLength={50}
            aria-describedby="company-code-help"
            disabled={isSubmitting}
          />
          <small id="company-code-help">半角英数字・ハイフン・アンダースコア（1〜50文字）</small>
        </div>

        <div><label htmlFor="login-id">個人ID</label><input id="login-id" value={loginId} onChange={e => setLoginId(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} maxLength={50} disabled={isSubmitting} /></div>
        <div>
          <label htmlFor="password">パスワード</label>
          <div className="password-input">
          <input
            id="password"
            type={showPassword ? "text" : "password"}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
            maxLength={72}
            aria-describedby="password-help"
            disabled={isSubmitting}
          />
          <button
            type="button"
            className="password-toggle"
            aria-label={showPassword ? "パスワードを非表示にする" : "パスワードを表示する"}
            aria-controls="password"
            aria-pressed={showPassword}
            title={showPassword ? "パスワードを非表示にする" : "パスワードを表示する"}
            onClick={() => setShowPassword(value => !value)}
            disabled={isSubmitting}
          >
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
              <circle cx="12" cy="12" r="3" />
              {showPassword && <path d="m3 3 18 18" />}
            </svg>
          </button>
          </div>
          <small id="password-help">半角英数字・記号（8〜72文字、空白不可）</small>
        </div>

        <details><summary>会社ID・個人ID・パスワードを忘れた場合</summary><p>会社ID・個人IDの確認やパスワードの再設定は、会社の管理者に依頼してください。</p></details>
        {error && <p role="alert">{error}</p>}

        <button type="submit" disabled={isSubmitting}>
          {isSubmitting ? "ログイン中..." : "ログイン"}
        </button>
      </form>
    </div>
  );
}
