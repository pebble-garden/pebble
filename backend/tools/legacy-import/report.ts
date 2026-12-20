// What an import did, table by table, and what it left for a person to decide.

export interface Step {
  // The old table or tables read, and the new table written.
  from: string
  to: string
  read: number
  written: number
  // Rows not carried over, counted by reason.
  skipped: Map<string, number>
}

/** A row the mapping does not carry over automatically: someone has to decide what becomes of it. */
export interface Decision {
  table: string
  // What identifies the row: ids only, never an address or a secret.
  row: string
  reason: string
}

export class Report {
  readonly steps: Step[] = []
  readonly decisions: Decision[] = []
  // Facts about the old data worth knowing that change nothing in the import.
  readonly notes: string[] = []
  readonly dropped: Array<{ table: string, rows: number | null, reason: string }> = []
  readonly checks: Array<{ name: string, detail: string }> = []

  step(from: string, to: string): StepCounter {
    const step: Step = { from, to, read: 0, written: 0, skipped: new Map() }
    this.steps.push(step)
    return {
      read: (count = 1) => { step.read += count },
      written: (count = 1) => { step.written += count },
      skip: (reason, count = 1) => { step.skipped.set(reason, (step.skipped.get(reason) ?? 0) + count) },
    }
  }

  decide(table: string, row: string, reason: string) {
    this.decisions.push({ table, row, reason })
  }

  format(): string {
    const lines = ['Tables carried over (read, written, skipped):']
    for (const step of this.steps) {
      const skipped = [...step.skipped.values()].reduce((sum, count) => sum + count, 0)
      lines.push(`  ${step.from} -> ${step.to}: ${step.read} read, ${step.written} written, ${skipped} skipped`)
      for (const [reason, count] of step.skipped) lines.push(`      ${count} ${reason}`)
    }
    lines.push('', 'Tables not carried over:')
    for (const { table, rows, reason } of this.dropped) lines.push(`  ${table}: ${rows === null ? 'absent' : `${rows} rows left behind`} (${reason})`)
    lines.push('', `Reported for a decision: ${this.decisions.length}`)
    for (const { table, row, reason } of this.decisions) lines.push(`  ${table} ${row}: ${reason}`)
    if (this.notes.length > 0) {
      lines.push('', 'Notes:')
      for (const note of this.notes) lines.push(`  ${note}`)
    }
    lines.push('', 'Checks after writing:')
    for (const { name, detail } of this.checks) lines.push(`  ok  ${name}: ${detail}`)
    return lines.join('\n')
  }
}

export interface StepCounter {
  read(count?: number): void
  written(count?: number): void
  skip(reason: string, count?: number): void
}
