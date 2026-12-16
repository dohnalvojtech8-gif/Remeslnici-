/**
 * Jednoduchý a bezpečný formát šablon:
 *  - {{promenna}}            dynamická proměnná (HTML-escapovaná)
 *  - **tučně**               zvýraznění
 *  - [text](https://...)     odkaz
 *  - [[Text tlačítka|URL]]   tlačítko
 *  - řádek začínající "- "   odrážka
 *  - prázdný řádek           nový odstavec
 * Surové HTML v šabloně není povoleno (vše se escapuje).
 */

export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export type Vars = Record<string, string | number | null | undefined>;

export function substitute(text: string, vars: Vars): string {
  return text.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_, name: string) => {
    const v = vars[name];
    return v === undefined || v === null ? '' : String(v);
  });
}

export function findVariables(text: string): string[] {
  return [...new Set([...text.matchAll(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g)].map((m) => m[1]))];
}

function safeUrl(url: string): string | null {
  const u = url.trim();
  if (/^(https?:\/\/|mailto:)/i.test(u)) return u;
  return null;
}

function inline(escaped: string, color: string): string {
  return escaped
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (m, label: string, url: string) => {
      const href = safeUrl(url.replace(/&amp;/g, '&'));
      if (!href) return label;
      return `<a href="${escapeHtml(href)}" style="display:inline-block;background:${color};color:#F5F3EE;text-decoration:none;padding:12px 22px;font-weight:700;letter-spacing:.02em">${label}</a>`;
    })
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label: string, url: string) => {
      const href = safeUrl(url.replace(/&amp;/g, '&'));
      return href ? `<a href="${escapeHtml(href)}" style="color:${color}">${label}</a>` : label;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
}

export function renderEmail(opts: {
  subject: string;
  body: string;
  vars: Vars;
  primaryColor: string;
  logoUrl?: string;
  footer?: string;
}): { subject: string; html: string; text: string } {
  // Proměnné escapujeme před aplikací formátování, aby hodnota nemohla vložit HTML.
  const escVars: Vars = Object.fromEntries(Object.entries(opts.vars).map(([k, v]) => [k, v == null ? '' : escapeHtml(String(v))]));
  const subject = substitute(opts.subject, opts.vars).replace(/[\r\n]+/g, ' ');
  const color = /^#[0-9a-fA-F]{6}$/.test(opts.primaryColor) ? opts.primaryColor : '#B76B45';
  const bodyEsc = substitute(escapeHtml(opts.body), escVars);
  const blocks = bodyEsc.split(/\n\s*\n/).map((block) => {
    const lines = block.split('\n');
    if (lines.every((l) => l.trim().startsWith('- '))) {
      return `<ul style="margin:0 0 16px;padding-left:20px">${lines.map((l) => `<li style="margin:4px 0">${inline(l.trim().slice(2), color)}</li>`).join('')}</ul>`;
    }
    return `<p style="margin:0 0 16px;line-height:1.6">${lines.map((l) => inline(l, color)).join('<br>')}</p>`;
  });
  const logo = opts.logoUrl && safeUrl(opts.logoUrl) ? `<img src="${escapeHtml(opts.logoUrl)}" alt="" style="max-height:40px;display:block;margin-bottom:24px">` : '';
  const html = `<!doctype html><html lang="cs"><head><meta charset="utf-8"><title>${escapeHtml(subject)}</title></head>
<body style="margin:0;background:#F5F3EE;font-family:Manrope,Segoe UI,Arial,sans-serif;color:#18232E">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F5F3EE;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;background:#ffffff;border-top:4px solid ${color}">
<tr><td style="padding:32px 36px 8px">${logo}<div style="font-size:12px;letter-spacing:.14em;text-transform:uppercase;color:#333A40;border-bottom:1px solid #DCDDD8;padding-bottom:12px;margin-bottom:24px">${escapeHtml(subject)}</div>
${blocks.join('\n')}</td></tr>
<tr><td style="padding:16px 36px 28px;font-size:12px;color:#333A40;border-top:1px solid #DCDDD8">${escapeHtml(opts.footer ?? 'Tento e-mail byl odeslán automaticky platformou Řemeslníci.')}</td></tr>
</table></td></tr></table></body></html>`;
  const text = substitute(opts.body, opts.vars)
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, '$1: $2')
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, '$1 ($2)')
    .replace(/\*\*([^*]+)\*\*/g, '$1');
  return { subject, html, text };
}
