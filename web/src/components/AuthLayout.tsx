import type { ReactNode } from 'react';

export function AuthLayout({ eyebrow, headline, children }: { eyebrow: string; headline: ReactNode; children: ReactNode }) {
  return (
    <div className="auth">
      <div className="auth-art">
        <div>
          <div className="brand-mark">ŘEMESLNÍCI</div>
          <div className="brand-sub">{eyebrow}</div>
        </div>
        <h1>{headline}</h1>
        <div className="mono" style={{ color: 'rgba(245,243,238,.5)' }}>Platforma pro řemeslníky a stavební firmy</div>
      </div>
      <div className="auth-form">{children}</div>
    </div>
  );
}
