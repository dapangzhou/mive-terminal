// 产品标记：与官网同一枚脉冲线（内联矢量，离线可用、不引外部资源）。外层首页链接提供可读名称。
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 64 64" aria-hidden="true" focusable="false" preserveAspectRatio="xMidYMid meet">
      <path d="M8 38h12l6-22 9 34 8-26 6 14h7" fill="none" stroke="currentColor" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
