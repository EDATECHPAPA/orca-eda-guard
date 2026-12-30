import type { OrcaWorkerApi } from 'orca/worker'

// A lightweight lexer for common shell syntax, not a shell parser or access control.
function tokenize(text: string): string[][] {
  const commands: string[][] = [[]]
  let word = '', started = false, quote = ''
  const push = () => { if (started) commands[commands.length - 1].push(word); word = ''; started = false }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && quote !== "'") {
      if (text[i + 1] === '\n') { i++; continue }
      if (text[i + 1] === '\r' && text[i + 2] === '\n') { i += 2; continue }
      if (i + 1 < text.length) { word += text[++i]; started = true; continue }
    }
    if (quote) { if (c === quote) quote = ''; else word += c; started = true; continue }
    if (c === '"' || c === "'") { quote = c; started = true; continue }
    const redirect = text.slice(i).match(/^(?:&>>|&>|>>&|>>!|>>|>!|>\||>&|>)/)
    if (redirect) { push(); commands[commands.length - 1].push(redirect[0]); i += redirect[0].length - 1; continue }
    if (';|&()\n\r'.includes(c)) { push(); commands.push([]); continue }
    if (/\s/.test(c)) { push(); continue }
    word += c; started = true
  }
  push()
  return commands
}

export function inspect(text: string, maxCores = 16): string | undefined {
  if (typeof text !== 'string' || !Number.isSafeInteger(maxCores) || maxCores < 1) throw new Error('Invalid guard input or core limit')
  const extra = (process.env.EDA_GUARD_PATTERNS || '').split(',').map(s => s.trim()).filter(Boolean)
  const protectedPath = (s: string) => /(?:^|[\s=:/])AAPDK(?:\/|\b)/.test(s) || /(?:^|[\s=:/])[^\s/]*\.oa(?:\/|\b)/i.test(s) || /(?:^|[\s=:/])golden_[^\s/]*/i.test(s) || extra.some(p => s.includes(p))
  const blocked = 'EDA Guard: destructive operation targets a protected IC path (/AAPDK, *.oa, golden_*, or configured pattern); choose a safe destination.'
  const name = (s: string) => s.slice(s.lastIndexOf('/') + 1)
  const assignment = (s: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(s)
  const redirections = new Set(['>', '>>', '>!', '>|', '>&', '>>&', '>>!', '&>', '&>>'])
  // Return operands and an explicitly selected target directory, allowing options
  // anywhere in the argument list as GNU tools do.
  const operands = (args: string[], valueOptions: Set<string>, shortValues: string, targetFlag: boolean) => {
    const positional: string[] = []
    let target: string | undefined, end = false
    for (let i = 0; i < args.length; i++) {
      const w = args[i]
      if (!end && w === '--') { end = true; continue }
      if (!end && w.startsWith('--')) {
        const [option, ...value] = w.split('=')
        if (option === '--target-directory') target = value.length ? value.join('=') : args[++i]
        else if (valueOptions.has(option) && !value.length) i++
        continue
      }
      if (!end && /^-[^-]/.test(w)) {
        for (let j = 1; j < w.length; j++) {
          const flag = w[j]
          if ((flag === 't' && targetFlag) || shortValues.includes(flag)) {
            const value = w.slice(j + 1) || args[++i]
            if (flag === 't' && targetFlag) target = value
            break
          }
        }
        continue
      }
      positional.push(w)
    }
    return { positional, target }
  }
  const inspectCommand = (words: string[], depth = 0): string | undefined => {
    if (!words.length || depth > 6) return undefined
    for (let i = 0; i < words.length; i++) {
      if (redirections.has(words[i]) && words[i + 1] && protectedPath(words[i + 1])) return blocked
    }
    // Redirections are not command operands.
    words = words.filter((w, i) => !redirections.has(w) && !(i > 0 && redirections.has(words[i - 1])))
    let index = 0
    while (index < words.length) {
      if (assignment(words[index])) { index++; continue }
      const wrapper = name(words[index])
      if (!['env', 'command', 'builtin', 'nohup', 'nice', 'timeout', 'time', 'sudo', 'stdbuf', 'ionice', 'exec'].includes(wrapper)) break
      index++
      const takes = wrapper === 'env' ? ['-u', '--unset', '-C', '--chdir'] : wrapper === 'sudo' ? ['-u', '-g', '-h', '-p', '-C', '-D', '-R'] : wrapper === 'nice' ? ['-n', '--adjustment'] : wrapper === 'stdbuf' ? ['-i', '-o', '-e'] : wrapper === 'ionice' ? ['-c', '-n', '-p', '-P', '-u'] : wrapper === 'timeout' ? ['-k', '--kill-after', '-s', '--signal'] : []
      while (index < words.length) {
        const w = words[index]
        if (w === '--') { index++; break }
        if (wrapper === 'env' && assignment(w)) { index++; continue }
        if (!w.startsWith('-')) break
        index++
        if (takes.includes(w)) index++
      }
      if (wrapper === 'timeout' && index < words.length) index++ // duration
    }
    if (index >= words.length) return undefined
    const cmd = name(words[index]), args = words.slice(index + 1)
    if ((cmd === 'sh' || cmd === 'bash' || cmd === 'csh' || cmd === 'tcsh') && args.includes('-c')) {
      const script = args[args.indexOf('-c') + 1]
      if (script) for (const segment of tokenize(script)) { const result = inspectCommand(segment, depth + 1); if (result) return result }
    }
    if (cmd === 'xargs') {
      let i = 0
      const valueFlags = new Set(['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-L', '-n', '-P', '-s'])
      while (i < args.length && args[i].startsWith('-')) { const flag = args[i++]; if (flag === '--') break; if (valueFlags.has(flag)) i++ }
      return inspectCommand(args.slice(i), depth + 1)
    }
    if (cmd === 'bsub') {
      const takesValue = new Set(['-oo', '-eo', '-o', '-e', '-i', '-gpu', '-c', '-env', '-k', '-f', '-E', '-Ep', '-b', '-t', '-Lp', '-q', '-J', '-M', '-R', '-W', '-P', '-G', '-m', '-w', '-cwd', '-sp', '-g', '-sla', '-app', '-L', '-U', '-hostfile', '-data', '-network', '-u', '-a'])
      for (let i = 0; i < args.length; i++) {
        const w = args[i]
        if (w === '--') break
        if (!w.startsWith('-')) { if (i + 1 < args.length && args[i + 1].startsWith('-')) continue; break }
        if (w === '-n' || /^-n(?:=|[0-9])/.test(w)) {
          const value = w === '-n' ? args[++i] : w.slice(w[2] === '=' ? 3 : 2)
          const range = value?.match(/^(\d+)(?:,(\d+))?$/)
          if (!range) return 'EDA Guard: cannot verify bsub -n; use a literal core count or min,max.'
          const min = Number(range[1]), max = Number(range[2] || range[1])
          if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min || max > maxCores) return `EDA Guard: bsub -n exceeds or violates the permitted range of 1–${maxCores} cores; lower the request.`
        } else if (takesValue.has(w)) i++
      }
      return undefined
    }
    if (['cp', 'install', 'mv', 'ln', 'rsync'].includes(cmd)) {
      const values = new Set(['--suffix', '--backup', '--exclude', '--include', '--filter', '--exclude-from', '--include-from', '--files-from', '--rsh', '--chmod', '--chown', '--mode', '--owner', '--group', '--compare-dest', '--copy-dest', '--link-dest', '--password-file'])
      // --backup has an optional value, so it never consumes the next operand.
      values.delete('--backup')
      const { positional, target } = operands(args, values, cmd === 'rsync' ? 'efM' : 'Smog', cmd !== 'rsync')
      const destination = target ?? positional[positional.length - 1]
      if (destination && protectedPath(destination)) return blocked
      if ((cmd === 'mv' || (cmd === 'rsync' && args.includes('--remove-source-files'))) && positional.slice(0, target ? undefined : -1).some(protectedPath)) return blocked
    } else if (cmd === 'find') {
      if (args.some(a => ['-delete', '-exec', '-execdir', '-ok', '-okdir'].includes(a)) && args.some(protectedPath)) return blocked
    } else if (cmd === 'sed') {
      if (args.some(a => /^-[^-]*i/.test(a) || /^--in-place(?:=|$)/.test(a)) && args.some(protectedPath)) return blocked
    } else if (cmd === 'git') {
      if (args.some(a => ['clean', 'reset', 'rm', 'mv', 'checkout', 'restore'].includes(a)) && args.some(protectedPath)) return blocked
    } else if (cmd === 'tar') {
      let writeArchive = false, extract = false, archive: string | undefined, directory: string | undefined, end = false
      for (let i = 0; i < args.length; i++) {
        const w = args[i]
        if (w === '--') { end = true; continue }
        if (end) continue
        if (w.startsWith('--')) {
          const [option, ...value] = w.split('=')
          if (['--create', '--append', '--update', '--delete'].includes(option)) writeArchive = true
          if (['--extract', '--get'].includes(option)) extract = true
          if (option === '--file') archive = value.length ? value.join('=') : args[++i]
          if (option === '--directory') directory = value.length ? value.join('=') : args[++i]
        } else if (w.startsWith('-') || (i === 0 && /^[A-Za-z]+$/.test(w))) {
          const flags = w.startsWith('-') ? w.slice(1) : w
          for (let j = 0; j < flags.length; j++) {
            const flag = flags[j]
            if ('cru'.includes(flag)) writeArchive = true
            if (flag === 'x') extract = true
            if (flag === 'f' || flag === 'C') {
              const value = flags.slice(j + 1) || args[++i]
              if (flag === 'f') archive = value; else directory = value
              break
            }
          }
        }
      }
      if ((writeArchive && archive && protectedPath(archive)) || (extract && directory && protectedPath(directory))) return blocked
    } else if (cmd.startsWith('python')) {
      if (args.includes('-c') && args.some(protectedPath)) return blocked
    } else if (['rm', 'chmod', 'chown', 'truncate', 'dd', 'unlink', 'shred', 'rmdir', 'tee', 'gzip', 'gunzip'].includes(cmd) && args.some(protectedPath)) return blocked
    return undefined
  }
  for (const words of tokenize(text)) {
    const result = inspectCommand(words)
    if (result) return result
  }
  return undefined
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.hooks.on('terminal.send', (event) => {
    const raw = process.env.EDA_GUARD_MAX_CORES
    const limit = raw === undefined ? 16 : Number(raw)
    const reason = inspect(event.text, limit)
    return reason ? { deny: reason } : undefined
  })
}
