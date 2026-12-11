import { useState } from "react";
import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import { useAuth, type SiteAnnouncement } from "@/lib/auth";
import { cn } from "@/lib/utils";

const DISMISS_KEY = "vr-dismissed-announcement";

function readDismissed(): string {
  try {
    return typeof sessionStorage !== "undefined" ? (sessionStorage.getItem(DISMISS_KEY) ?? "") : "";
  } catch {
    return "";
  }
}

export function SiteAnnouncementBannerView({
  announcement,
  onDismiss,
}: {
  announcement: SiteAnnouncement | null | undefined;
  onDismiss?: () => void;
}) {
  if (!announcement || announcement.enabled === false) return null;
  if (!announcement.title.trim() && !announcement.message.trim()) return null;

  const tone = announcement.level === "warn"
    ? "border-warning/40 bg-warning/10 text-foreground"
    : announcement.level === "success"
      ? "border-success/40 bg-success/10 text-foreground"
      : "border-primary/35 bg-primary/10 text-foreground";
  const Icon = announcement.level === "warn" ? AlertTriangle : announcement.level === "success" ? CheckCircle2 : Info;
  const iconTone = announcement.level === "warn" ? "text-warning" : announcement.level === "success" ? "text-success" : "text-primary";

  return (
    <div
      role="status"
      data-testid="site-announcement-banner"
      className={cn("flex items-start justify-between gap-3 border-b px-4 py-2 text-xs leading-5 print:hidden", tone)}
    >
      <div className="flex min-w-0 items-start gap-2">
        <Icon className={cn("mt-0.5 h-3.5 w-3.5 shrink-0", iconTone)} />
        <p className="min-w-0 break-words">
          {announcement.title && <strong className="mr-2 font-semibold">{announcement.title}</strong>}
          <span className="text-muted-foreground">{announcement.message}</span>
        </p>
      </div>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="关闭公告"
          title="在本次会话中隐藏此公告"
          className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}

export function SiteAnnouncementBanner() {
  const auth = useAuth();
  const [dismissedAt, setDismissedAt] = useState<string>(() => readDismissed());
  const ann = auth.announcement;
  if (!ann) return null;
  const stamp = ann.updated_at || `${ann.title}|${ann.message}`;
  if (dismissedAt && dismissedAt === stamp) return null;

  const dismiss = () => {
    setDismissedAt(stamp);
    try {
      if (typeof sessionStorage !== "undefined") sessionStorage.setItem(DISMISS_KEY, stamp);
    } catch { /* 隐私模式忽略 */ }
  };

  return <SiteAnnouncementBannerView announcement={ann} onDismiss={dismiss} />;
}
