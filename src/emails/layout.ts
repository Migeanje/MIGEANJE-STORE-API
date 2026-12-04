export type EmailContent = { subject: string; html: string; text: string }

export const escapeHtml = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")

type Parts = {
  title: string
  intro: string
  buttonLabel: string
  link: string
  outro: string
}

/** One small layout shared by the transactional emails: paragraph, button, fallback link. */
export const renderEmail = (parts: Parts): Omit<EmailContent, "subject"> => {
  const href = escapeHtml(parts.link)
  const html =
    `<div style="font-family:Arial,sans-serif;max-width:480px;margin:0 auto">` +
    `<h1 style="font-size:20px">${escapeHtml(parts.title)}</h1>` +
    `<p>${escapeHtml(parts.intro)}</p>` +
    `<p><a href="${href}" style="display:inline-block;padding:12px 20px;` +
    `background:#111;color:#fff;text-decoration:none;border-radius:6px">` +
    `${escapeHtml(parts.buttonLabel)}</a></p>` +
    `<p style="font-size:13px;color:#555">Si el botón no funciona, copia este enlace en tu navegador:<br>${href}</p>` +
    `<p style="font-size:13px;color:#555">${escapeHtml(parts.outro)}</p>` +
    `</div>`
  const text = [
    parts.title,
    "",
    parts.intro,
    "",
    `${parts.buttonLabel}: ${parts.link}`,
    "",
    parts.outro,
  ].join("\n")
  return { html, text }
}
