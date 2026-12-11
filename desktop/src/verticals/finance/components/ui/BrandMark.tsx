// 产品标记：Mive Terminal 几何 M 棱镜徽标（内联矢量，离线可用、不引外部资源）。外层首页链接提供可读名称。
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMid meet">
      <rect x="6" y="6" width="52" height="52" rx="12" fill="none" stroke="currentColor" strokeWidth="4" opacity="0.32" />
      <path
        d="M17 48V17l15 21 15-21v31"
        fill="none"
        stroke="currentColor"
        strokeWidth="5.5"
        strokeLinecap="square"
        strokeLinejoin="miter"
      />
      <path d="M17 17l15 14 15-14" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinejoin="miter" opacity="0.55" />
    </svg>
  );
}
