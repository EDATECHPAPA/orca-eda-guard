import type { OrcaWorkerApi } from 'orca/worker'

// A lightweight lexer for common shell syntax, not a shell parser or access control.
function tokenize(text: string): string[][][] {
  const pipelines: string[][][] = [[[]]]
  let word = '', started = false, quote = ''
  const current = () => {
    const pipeline = pipelines[pipelines.length - 1]
    return pipeline[pipeline.length - 1]
  }
  const push = () => { if (started) current().push(word); word = ''; started = false }
  const nextCommand = () => { push(); pipelines[pipelines.length - 1].push([]) }
  const nextPipeline = () => { push(); pipelines.push([[]]) }
  for (let i = 0; i < text.length; i++) {
    const c = text[i]
    if (c === '\\' && quote !== "'") {
      if (text[i + 1] === '\n') { i++; continue }
      if (text[i + 1] === '\r' && text[i + 2] === '\n') { i += 2; continue }
      if (i + 1 < text.length) { word += text[++i]; started = true; continue }
    }
    if (quote) { if (c === quote) quote = ''; else word += c; started = true; continue }
    if (c === '"' || c === "'") { quote = c; started = true; continue }
    if (!started) {
      const fdRedirect = text.slice(i).match(/^\d+(?:>>!|>>&|>>|>!|>\||>&|>)/)
      if (fdRedirect) { current().push(fdRedirect[0]); i += fdRedirect[0].length - 1; continue }
    }
    const redirect = text.slice(i).match(/^(?:&>>|&>|>>&|>>!|>>|>!|>\||>&|>)/)
    if (redirect) { push(); current().push(redirect[0]); i += redirect[0].length - 1; continue }
    if (c === '|' && text[i + 1] === '|') { nextPipeline(); i++; continue }
    if (c === '|' && text[i + 1] === '&') { nextCommand(); i++; continue }
    if (c === '|') { nextCommand(); continue }
    if (c === '&' && text[i + 1] === '&') { nextPipeline(); i++; continue }
    if (';&()\n\r'.includes(c)) { nextPipeline(); continue }
    if (/\s/.test(c)) { push(); continue }
    word += c; started = true
  }
  push()
  return pipelines
}

export function inspect(text: string, maxCores = 16): string | undefined {
  if (typeof text !== 'string' || !Number.isSafeInteger(maxCores) || maxCores < 1) throw new Error('Invalid guard input or core limit')
  const extra = (process.env.EDA_GUARD_PATTERNS || '').split(',').map(s => s.trim()).filter(Boolean)
  const protectedPath = (s: string) => /(?:^|[\s=:/])AAPDK(?:\/|\b)/.test(s) || /(?:^|[\s=:/])[^\s/]*\.oa(?:\/|\b)/i.test(s) || /(?:^|[\s=:/])golden_[^\s/]*/i.test(s) || extra.some(p => s.includes(p))
  const blocked = 'EDA Guard: destructive operation targets a protected IC path (/AAPDK, *.oa, golden_*, or configured pattern); choose a safe destination.'
  const name = (s: string) => s.slice(s.lastIndexOf('/') + 1)
  const assignment = (s: string) => /^[A-Za-z_][A-Za-z0-9_]*=/.test(s)
  const isRedirection = (s: string) => /^(?:\d*(?:>>!|>>&|>>|>!|>\||>&|>)|&>>|&>)$/.test(s)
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
  const inspectPipelines = (pipelines: string[][][], depth = 0): string | undefined => {
    for (const pipeline of pipelines) {
      const pipedProtected: string[] = []
      for (let stage = 0; stage < pipeline.length; stage++) {
        const words = pipeline[stage]
        const result = inspectCommand(words, depth, pipedProtected)
        if (result) return result
        // Only discard provenance when the entire input and rewrite are known.
        // Anything involving shell expansion, regex syntax, sed flags, multiple
        // inputs, or an unknown producer keeps the conservative protection.
        const producer = pipeline[0]
        const rewrite = words.length === 2 && words[0] === 'sed'
          ? words[1].match(/^s@([A-Za-z0-9_/-]+)@([A-Za-z0-9_./-]+)@$/)
          : null
        if (stage === 1 && producer.length === 2 && producer[0] === 'printf' &&
            rewrite && producer[1] === rewrite[1] && !protectedPath(rewrite[2])) {
          pipedProtected.length = 0
          continue
        }
        for (const w of words) {
          if (protectedPath(w) && !pipedProtected.includes(w)) pipedProtected.push(w)
        }
      }
    }
    return undefined
  }
  const inspectCommand = (words: string[], depth = 0, pipedProtected: string[] = []): string | undefined => {
    if (!words.length || depth > 6) return undefined
    for (let i = 0; i < words.length; i++) {
      if (isRedirection(words[i]) && words[i + 1] && protectedPath(words[i + 1])) return blocked
    }
    // Redirections are not command operands.
    words = words.filter((w, i) => !isRedirection(w) && !(i > 0 && isRedirection(words[i - 1])))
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
      if (script) {
        const result = inspectPipelines(tokenize(script), depth + 1)
        if (result) return result
      }
    }
    if (cmd === 'xargs') {
      let i = 0
      let replaceStr: string | undefined
      const valueFlags = new Set(['-a', '--arg-file', '-d', '--delimiter', '-E', '-I', '-L', '-n', '-P', '-s'])
      while (i < args.length && args[i].startsWith('-')) {
        const flag = args[i++]
        if (flag === '--') break
        if (flag === '-I') { replaceStr = args[i++]; continue }
        if (flag.startsWith('-I') && flag.length > 2) { replaceStr = flag.slice(2); continue }
        if (flag === '-i' || flag === '--replace') { replaceStr = '{}'; continue }
        if (flag.startsWith('--replace=')) { replaceStr = flag.slice('--replace='.length) || '{}'; continue }
        if (valueFlags.has(flag)) i++
      }
      let sub = args.slice(i)
      if (pipedProtected.length && sub.length) {
        if (replaceStr && sub.some(w => w.includes(replaceStr!))) {
          sub = sub.map(w => w.includes(replaceStr!) ? w.split(replaceStr!).join(pipedProtected[0]) : w)
        } else {
          sub = [...sub, ...pipedProtected]
        }
      }
      return inspectCommand(sub, depth + 1)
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
  return inspectPipelines(tokenize(text))
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.hooks.on('terminal.send', (event) => {
    const raw = process.env.EDA_GUARD_MAX_CORES
    const limit = raw === undefined ? 16 : Number(raw)
    const reason = inspect(event.text, limit)
    return reason ? { deny: reason } : undefined
  })
}
