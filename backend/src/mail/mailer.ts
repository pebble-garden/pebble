import nodemailer from 'nodemailer'

export interface Mail {
  to: string
  subject: string
  text: string
  html: string
}

export interface Mailer {
  send(mail: Mail): Promise<void>
}

export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url)
  return { async send(mail) { await transport.sendMail({ from, ...mail }) } }
}

/** Development fallback: prints mail instead of sending it. */
export function consoleMailer(log: (line: string) => void = console.log): Mailer {
  return { async send(mail) { log(`[mail] to=${mail.to} subject=${JSON.stringify(mail.subject)}\n${mail.text}`) } }
}

/** Test helper: keeps sent mail in memory. */
export function captureMailer(): Mailer & { sent: Mail[], last(to?: string): Mail | undefined, clear(): void } {
  const sent: Mail[] = []
  return {
    sent,
    async send(mail) { sent.push(mail) },
    last(to) { return [...sent].reverse().find(mail => !to || mail.to.toLowerCase() === to.toLowerCase()) },
    clear() { sent.length = 0 },
  }
}
