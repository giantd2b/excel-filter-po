import type { AuthorizeRequest } from './oauth-core';

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);

const shell = (title: string, body: string) => `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; background: #f4f6f8; color: #1c2430;
    font: 16px/1.55 system-ui, -apple-system, "Segoe UI", "Noto Sans Thai", "Leelawadee UI", sans-serif; }
  main { width: 100%; max-width: 420px; background: #fff; border: 1px solid #dde3ea; border-radius: 16px; padding: 28px; }
  .brand { font-size: 13px; letter-spacing: .08em; text-transform: uppercase; color: #1f6f5c; font-weight: 600; margin: 0 0 6px; }
  h1 { font-size: 21px; line-height: 1.3; margin: 0 0 8px; }
  p { margin: 0 0 14px; }
  .muted { color: #5b6675; font-size: 14px; }
  ul { margin: 0 0 16px; padding: 12px 14px 12px 32px; background: #f4f6f8; border-radius: 10px; font-size: 14.5px; }
  li + li { margin-top: 4px; }
  label { display: block; font-size: 14px; font-weight: 600; margin: 12px 0 4px; }
  input[type=email], input[type=password] { width: 100%; padding: 10px 12px; font: inherit; border: 1px solid #c9d2dc; border-radius: 10px; background: #fff; color: inherit; }
  input:focus-visible, button:focus-visible { outline: 2px solid #1f6f5c; outline-offset: 2px; }
  .error { background: #fdeceb; color: #8f1f17; border-radius: 10px; padding: 10px 12px; font-size: 14.5px; margin: 0 0 12px; }
  .actions { display: flex; gap: 10px; margin-top: 20px; }
  button { flex: 1; padding: 11px 14px; font: inherit; font-weight: 600; border-radius: 10px; border: 1px solid #c9d2dc; background: #fff; color: #1c2430; cursor: pointer; }
  button.primary { background: #1f6f5c; border-color: #1f6f5c; color: #fff; }
  .foot { margin: 16px 0 0; font-size: 13px; color: #5b6675; }
</style>
</head>
<body><main>${body}</main></body>
</html>`;

/** หน้ายืนยันการเชื่อมต่อ: เข้าสู่ระบบด้วยบัญชี IRIS CRM (เฉพาะ Admin / Super Admin) แล้วอนุญาตให้ client อ่านข้อมูล */
export function consentPage(r: AuthorizeRequest, opts: { error?: string; email?: string } = {}): string {
  const hidden = Object.entries({
    client_id: r.clientId,
    redirect_uri: r.redirectUri,
    state: r.state ?? '',
    code_challenge: r.codeChallenge,
    code_challenge_method: 'S256',
    response_type: 'code',
    scope: r.scope,
  })
    .map(([k, v]) => `<input type="hidden" name="${k}" value="${esc(v)}">`)
    .join('');
  const host = new URL(r.redirectUri).host;
  return shell(
    'เชื่อมต่อ IRIS CRM',
    `<p class="brand">IRIS CRM</p>
<h1>อนุญาตให้ ${esc(r.client.name)} อ่านข้อมูลลูกค้า แชท และใบเสนอราคา</h1>
<p class="muted">คำขอนี้มาจาก <strong>${esc(host)}</strong> ถ้าคุณไม่ได้กำลังเพิ่ม connector เอง ให้กดยกเลิก</p>
<ul>
  <li>ค้นหาและดูข้อมูลลูกค้า แท็ก โน้ต และประวัติแชท</li>
  <li>ดูใบเสนอราคา สถานะ ยอดขาย ยอดมัดจำ และรายการจอง</li>
  <li>เฉพาะบัญชีระดับ Admin / Super Admin เท่านั้น</li>
  <li>ส่งข้อความ แก้ไข หรือลบข้อมูลไม่ได้</li>
</ul>
${opts.error ? `<p class="error" role="alert">${esc(opts.error)}</p>` : ''}
<form method="post" action="/api/oauth/authorize" autocomplete="on">
  ${hidden}
  <label for="email">อีเมลบัญชี IRIS CRM</label>
  <input id="email" name="email" type="email" autocomplete="username" autocapitalize="none" spellcheck="false" value="${esc(opts.email ?? '')}" ${opts.email ? '' : 'autofocus'}>
  <label for="password">รหัสผ่าน</label>
  <input id="password" name="password" type="password" autocomplete="current-password" ${opts.email ? 'autofocus' : ''}>
  <div class="actions">
    <button type="submit" name="action" value="deny" formnovalidate>ยกเลิก</button>
    <button type="submit" name="action" value="allow" class="primary">เข้าสู่ระบบและอนุญาต</button>
  </div>
</form>
<p class="foot">ยกเลิกสิทธิ์ภายหลังได้ทุกเมื่อ และสิทธิ์จะหมดเองถ้าบัญชีถูกปิดใช้งานหรือถูกลดระดับ</p>`,
  );
}

export function errorPage(message: string): string {
  return shell('เชื่อมต่อ IRIS CRM ไม่สำเร็จ', `<p class="brand">IRIS CRM</p><h1>เชื่อมต่อไม่สำเร็จ</h1><p>${esc(message)}</p>`);
}
