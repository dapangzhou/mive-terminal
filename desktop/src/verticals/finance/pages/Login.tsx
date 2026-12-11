import { useEffect, useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { KeyRound, LogOut, ShieldCheck, Sparkles, Ticket, User, UserPlus } from "lucide-react";
import { cn } from "@/lib/utils";
import {
  changePassword,
  loginAccount,
  logoutAccount,
  registerAccount,
  updateProfile,
  useAuth,
} from "../lib/auth";

const INPUT = "w-full rounded-lg border border-border bg-background/60 px-3 py-2 text-sm";
const BTN = "inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-sm font-medium disabled:opacity-50";

export function Login({ defaultTab = "login" }: { defaultTab?: "login" | "register" } = {}) {
  const nav = useNavigate();
  const [searchParams] = useSearchParams();
  const auth = useAuth();
  const urlInvite = (searchParams.get("invite") ?? "").trim().toUpperCase();
  const initialTab: "login" | "register" = (urlInvite || searchParams.get("tab") === "register") ? "register" : defaultTab;
  const [tab, setTab] = useState<"login" | "register">(initialTab);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [inviteCode, setInviteCode] = useState(urlInvite);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);

  // 已登录用户账户设置
  const [nextDisplay, setNextDisplay] = useState("");
  const [profileMsg, setProfileMsg] = useState("");
  const [profileErr, setProfileErr] = useState("");
  const [curPw, setCurPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [newPw2, setNewPw2] = useState("");
  const [pwMsg, setPwMsg] = useState("");
  const [pwErr, setPwErr] = useState("");
  const [savingProfile, setSavingProfile] = useState(false);
  const [savingPw, setSavingPw] = useState(false);

  useEffect(() => {
    if (auth.user) setNextDisplay(auth.user.display_name || auth.user.username);
  }, [auth.user]);

  const submitLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setErr("");
    const r = await loginAccount(username.trim(), password);
    setBusy(false);
    if (!r.ok) {
      setErr(r.message || "登录失败");
      return;
    }
    setPassword("");
    nav("/", { replace: true });
  };

  const submitRegister = async (e: FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (auth.registration_mode === "closed") {
      setErr("当前站点已暂停新用户注册，请联系管理员");
      return;
    }
    if (password !== confirmPassword) {
      setErr("两次输入的密码不一致");
      return;
    }
    if (auth.registration_mode === "invite" && !inviteCode.trim()) {
      setErr("当前仅支持邀请码注册，请填写有效邀请码");
      return;
    }
    setBusy(true);
    setErr("");
    const r = await registerAccount({
      username: username.trim(),
      password,
      ...(displayName.trim() ? { display_name: displayName.trim() } : {}),
      ...(inviteCode.trim() ? { invite_code: inviteCode.trim() } : {}),
    });
    setBusy(false);
    if (!r.ok) {
      setErr(r.message || "注册失败");
      return;
    }
    setPassword("");
    setConfirmPassword("");
    nav("/", { replace: true });
  };

  const submitProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (savingProfile) return;
    setSavingProfile(true);
    setProfileMsg("");
    setProfileErr("");
    const r = await updateProfile(nextDisplay.trim());
    setSavingProfile(false);
    if (!r.ok) setProfileErr(r.message || "保存失败");
    else setProfileMsg("显示昵称已更新");
  };

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    if (savingPw) return;
    if (newPw !== newPw2) {
      setPwErr("两次输入的新密码不一致");
      return;
    }
    setSavingPw(true);
    setPwMsg("");
    setPwErr("");
    const r = await changePassword(curPw, newPw);
    setSavingPw(false);
    if (!r.ok) {
      setPwErr(r.message || "修改密码失败");
      return;
    }
    setCurPw("");
    setNewPw("");
    setNewPw2("");
    setPwMsg("密码已更新，其余设备会话已失效");
  };

  const roleText =
    auth.role === "admin"
      ? `管理员（${auth.admin_user || auth.user?.username || "admin"}）`
      : auth.role === "user"
        ? `注册用户（${auth.user?.display_name || auth.user?.username || "user"}）`
        : "访客";

  const quota = auth.quota;

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-lg font-bold">账号中心</h1>
      <p className="mt-1 text-xs leading-6 text-muted-foreground">
        支持开放注册、邀请码准入、独立数据隔离工作台与跨端云端会话同步。当前身份：
        <b className={auth.role !== "visitor" ? "text-primary" : "text-foreground"}>{roleText}</b>
      </p>

      {auth.role === "visitor" ? (
        <div className="mt-4 grid gap-4 md:grid-cols-5">
          <section className="glass flex flex-col gap-3 p-4 md:col-span-2">
            <div className="flex items-center gap-2">
              <User className="h-4 w-4 text-muted-foreground" />
              <h2 className="text-sm font-semibold">匿名访客权益</h2>
            </div>
            <p className="text-xs leading-6 text-muted-foreground">
              无需登录即可浏览大盘复盘、资讯雷达、产业信号、板块图谱，每日享 <b>{quota?.chat_limit ?? 5} 次</b> 免费 AI 对话试用（今日已用 {quota?.chat_used ?? 0} 次）。
            </p>
            <div className="rounded-lg border border-border/70 bg-muted/30 p-3 text-xs leading-5 text-muted-foreground">
              <p className="font-medium text-foreground">注册后立即解锁：</p>
              <ul className="mt-1 list-disc space-y-1 pl-4">
                <li>独立加密隔离的私人自选股、交易台账与绊线提醒</li>
                <li>个人资料库（50 MB 免费额度）与研究笔记沉淀</li>
                <li>每日 20 次免费对话 + 1 次深度研究，或配置个人 API Key 无限畅聊</li>
                <li>AI 历史会话云端自动同步，切换设备不丢失</li>
              </ul>
            </div>
            <Link to="/" className={cn(BTN, "mt-auto border border-border hover:bg-muted/50")}>
              先以访客身份浏览 →
            </Link>
          </section>

          <section className="glass flex flex-col gap-3 p-4 md:col-span-3">
            <div role="tablist" aria-label="登录或注册" className="grid grid-cols-2 gap-1 rounded-lg border border-border bg-muted/30 p-1">
              <button
                type="button"
                role="tab"
                aria-selected={tab === "login"}
                onClick={() => { setTab("login"); setErr(""); }}
                className={cn(
                  "inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  tab === "login" ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <KeyRound className="h-3.5 w-3.5" /> 账号登录
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "register"}
                onClick={() => { setTab("register"); setErr(""); }}
                className={cn(
                  "inline-flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors",
                  tab === "register" ? "bg-card text-primary shadow-sm" : "text-muted-foreground hover:text-foreground",
                )}
              >
                <UserPlus className="h-3.5 w-3.5" /> 注册新账号
              </button>
            </div>

            {tab === "login" ? (
              <form onSubmit={submitLogin} className="flex flex-col gap-2.5">
                <div>
                  <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="login-user">用户名</label>
                  <input
                    id="login-user"
                    className={INPUT}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    spellCheck={false}
                    placeholder="输入注册用户名或管理员账号"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="login-pass">密码</label>
                  <input
                    id="login-pass"
                    className={INPUT}
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="current-password"
                    placeholder="输入登录密码"
                  />
                </div>
                {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
                <button
                  type="submit"
                  disabled={busy || !username.trim() || !password}
                  className={cn(BTN, "mt-1 bg-primary/15 text-primary hover:bg-primary/25")}
                >
                  {busy ? "登录中…" : "登录工作台"}
                </button>
              </form>
            ) : auth.registration_mode === "closed" ? (
              <div className="rounded-lg border border-warning/30 bg-warning/5 p-4 text-xs leading-6 text-muted-foreground">
                <p className="font-semibold text-foreground">暂未开放新用户注册</p>
                <p className="mt-1">当前管理员已关闭自助注册，请联系站点管理员获取账号后使用「账号登录」进入。</p>
              </div>
            ) : (
              <form onSubmit={submitRegister} className="flex flex-col gap-2.5">
                {auth.registration_mode === "invite" && (
                  <p className="flex items-center gap-1.5 rounded-md border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-[11px] text-primary">
                    <Ticket className="h-3.5 w-3.5 shrink-0" />
                    当前为邀请码注册模式，请填写有效邀请码后创建账号。
                  </p>
                )}
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="reg-user">用户名（3–24 位字母/数字/_/-）</label>
                    <input
                      id="reg-user"
                      className={INPUT}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      autoComplete="username"
                      spellCheck={false}
                      placeholder="例如 investor_01"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="reg-display">显示昵称（选填）</label>
                    <input
                      id="reg-display"
                      className={INPUT}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="页面展示名称"
                    />
                  </div>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="reg-pass">密码（至少 8 位）</label>
                    <input
                      id="reg-pass"
                      className={INPUT}
                      type="password"
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="不少于 8 位字符"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="reg-pass2">确认密码</label>
                    <input
                      id="reg-pass2"
                      className={INPUT}
                      type="password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      autoComplete="new-password"
                      placeholder="再次输入密码"
                    />
                  </div>
                </div>
                {(auth.registration_mode === "invite" || inviteCode.trim().length > 0) && (
                  <div>
                    <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="reg-invite">{auth.registration_mode === "invite" ? "邀请码（必填）" : "邀请码（链接已预填，选填）"}</label>
                    <input
                      id="reg-invite"
                      className={cn(INPUT, "font-mono uppercase")}
                      value={inviteCode}
                      onChange={(e) => setInviteCode(e.target.value)}
                      placeholder="例如 MIVE-XXXX"
                    />
                  </div>
                )}
                {err && <p role="alert" className="text-xs text-destructive">{err}</p>}
                <button
                  type="submit"
                  disabled={busy || !username.trim() || !password || !confirmPassword}
                  className={cn(BTN, "mt-1 bg-primary/15 text-primary hover:bg-primary/25")}
                >
                  {busy ? "创建账号中…" : "注册并登录"}
                </button>
              </form>
            )}
          </section>
        </div>
      ) : auth.role === "admin" ? (
        <section className="glass mt-4 flex flex-col gap-3 p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck className="h-5 w-5 text-primary" />
            <h2 className="text-base font-semibold">已登录管理员工作台</h2>
          </div>
          <p className="text-xs leading-6 text-muted-foreground">
            当前管理员账号：<b className="text-foreground">{auth.admin_user}</b>。享有全站运维权限、无限 AI 额度，并继续访问原 `.local` 历史自选、持仓、报告与配置数据。
          </p>
          <div className="flex flex-wrap gap-2">
            <Link to="/admin" className={cn(BTN, "border border-primary/40 bg-primary/15 text-primary hover:bg-primary/25")}>
              进入后台面板与用户管理 →
            </Link>
            <Link to="/settings" className={cn(BTN, "border border-border hover:bg-muted/50")}>
              接入 AI 与系统配置
            </Link>
            <button type="button" onClick={() => void logoutAccount()} className={cn(BTN, "border border-border hover:bg-muted/50")}>
              <LogOut className="h-3.5 w-3.5" /> 退出登录
            </button>
          </div>
        </section>
      ) : (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <section className="glass flex flex-col gap-3 p-4">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="h-4 w-4 text-primary" />
                <h2 className="text-sm font-semibold">我的账号与今日配额</h2>
              </div>
              <span className="rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-medium text-primary">注册用户</span>
            </div>
            <div className="space-y-2 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs">
              <div className="flex justify-between">
                <span className="text-muted-foreground">登录用户名</span>
                <span className="font-mono font-medium">{auth.user?.username}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">今日免费对话（{quota?.day ?? "今日"}）</span>
                <span className="tabular-nums font-medium">{quota?.chat_used ?? 0} / {quota?.chat_limit ?? 20} 次</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">今日深度任务</span>
                <span className="tabular-nums font-medium">{quota?.deep_used ?? 0} / {quota?.deep_limit ?? 1} 次</span>
              </div>
              <div className="flex justify-between">
                <span className="text-muted-foreground">资料库存储上限</span>
                <span className="tabular-nums font-medium">{quota?.report_quota_mb ?? 50} MB / 30 份</span>
              </div>
            </div>
            <form onSubmit={submitProfile} className="space-y-2 pt-1">
              <label className="block text-[11px] text-muted-foreground" htmlFor="profile-display">显示昵称</label>
              <div className="flex gap-2">
                <input
                  id="profile-display"
                  className={cn(INPUT, "flex-1")}
                  value={nextDisplay}
                  onChange={(e) => setNextDisplay(e.target.value)}
                  placeholder="设置显示昵称"
                />
                <button type="submit" disabled={savingProfile} className={cn(BTN, "border border-border hover:bg-muted/50")}>
                  {savingProfile ? "保存中…" : "保存昵称"}
                </button>
              </div>
              {profileMsg && <p className="text-xs text-success">{profileMsg}</p>}
              {profileErr && <p role="alert" className="text-xs text-destructive">{profileErr}</p>}
            </form>
            <div className="mt-auto flex flex-wrap gap-2 pt-2">
              <Link to="/settings" className={cn(BTN, "border border-primary/40 bg-primary/15 text-primary hover:bg-primary/25")}>
                配置个人 API Key（解除次数限制）
              </Link>
              <button type="button" onClick={() => void logoutAccount()} className={cn(BTN, "border border-border hover:bg-muted/50")}>
                <LogOut className="h-3.5 w-3.5" /> 退出登录
              </button>
            </div>
          </section>

          <section className="glass flex flex-col gap-3 p-4">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-primary" />
              <h2 className="text-sm font-semibold">修改登录密码</h2>
            </div>
            <form onSubmit={submitPassword} className="flex flex-col gap-2.5">
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="cur-pw">当前密码</label>
                <input id="cur-pw" type="password" className={INPUT} value={curPw} onChange={(e) => setCurPw(e.target.value)} autoComplete="current-password" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="new-pw">新密码（8–128 位）</label>
                <input id="new-pw" type="password" className={INPUT} value={newPw} onChange={(e) => setNewPw(e.target.value)} autoComplete="new-password" />
              </div>
              <div>
                <label className="mb-1 block text-[11px] text-muted-foreground" htmlFor="new-pw2">确认新密码</label>
                <input id="new-pw2" type="password" className={INPUT} value={newPw2} onChange={(e) => setNewPw2(e.target.value)} autoComplete="new-password" />
              </div>
              {pwMsg && <p className="text-xs text-success">{pwMsg}</p>}
              {pwErr && <p role="alert" className="text-xs text-destructive">{pwErr}</p>}
              <button type="submit" disabled={savingPw || !curPw || !newPw || !newPw2} className={cn(BTN, "mt-1 bg-primary/15 text-primary hover:bg-primary/25")}>
                {savingPw ? "修改中…" : "更新密码"}
              </button>
            </form>
          </section>
        </div>
      )}

      <p className="mt-4 text-[11px] leading-5 text-muted-foreground">
        登录态通过 HttpOnly + SameSite=Strict Cookie 保存在服务端会话表，7 天内有效；同一账号的个人台账、资料库、研究运行与 AI 对话历史均与站点其他账号物理隔离。
      </p>
    </div>
  );
}
