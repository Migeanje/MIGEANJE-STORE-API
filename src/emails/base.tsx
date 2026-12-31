/** The base of the customer emails: one layout, rendered with React Email. */
import { render, toPlainText } from "@react-email/render"
import type { EmailContent } from "./layout"

type Props = {
  title: string
  paragraphs: string[]
  button?: { label: string; link: string }
}

const small = { fontSize: "13px", color: "#555" }

export const EmailLayout = ({ title, paragraphs, button }: Props) => (
  <html lang="es">
    <body style={{ fontFamily: "Arial,sans-serif" }}>
      <div style={{ maxWidth: "480px", margin: "0 auto" }}>
        <h1 style={{ fontSize: "20px" }}>{title}</h1>
        {paragraphs.map((paragraph) => (
          <p key={paragraph}>{paragraph}</p>
        ))}
        {button && (
          <>
            <p>
              <a
                href={button.link}
                style={{
                  display: "inline-block",
                  padding: "12px 20px",
                  background: "#111",
                  color: "#fff",
                  textDecoration: "none",
                  borderRadius: "6px",
                }}
              >
                {button.label}
              </a>
            </p>
            <p style={small}>
              Si el botón no funciona, copia este enlace en tu navegador:
              <br />
              {button.link}
            </p>
          </>
        )}
        <p style={small}>Migeanje Store</p>
      </div>
    </body>
  </html>
)

export const renderBaseEmail = async ({
  subject,
  ...props
}: Props & { subject: string }): Promise<EmailContent> => {
  const html = await render(<EmailLayout {...props} />)
  const text = toPlainText(html, {
    selectors: [{ selector: "h1", options: { uppercase: false } }],
  })
  return { subject, html, text }
}
