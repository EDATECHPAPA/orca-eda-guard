import { readFileSync } from 'node:fs'
import { assert, mountWorker, test } from 'orca/testing'
import * as main from './worker'

test('manifest declares the 0.2.0 release', () => {
  assert.equal(JSON.parse(readFileSync('orca-plugin.json', 'utf8')).version, '0.2.0')
})

const send = (text: string) => ({ terminalId: 't1', text, enter: true, inputKind: 'driving' as const })

test('blocks destructive operations on protected paths across shell separators', () => {
  for (const cmd of ['rm -rf /AAPDK/lib', 'mv chip.oa backup', 'chmod 777 golden_cell', 'chown user /AAPDK', 'truncate -s 0 chip.oa', 'dd if=x of=/AAPDK/file', 'echo x > golden_ref', 'echo x >> chip.oa', 'sed -i s/a/b/ /AAPDK/file', 'git clean -fd -- golden_cell', 'git reset --hard -- chip.oa', 'echo ok && rm golden_ref', 'ls; rm chip.oa', 'echo x | tee /AAPDK/x', '(rm golden_ref)']) assert.ok(main.inspect(cmd), cmd)
})

test('permits read-only operations and ordinary jobs', () => {
  for (const cmd of ['ls /AAPDK', 'cat chip.oa', 'grep foo golden_ref', 'find /AAPDK -name golden_ref', 'rm scratch.txt', 'bsub -n 16 job', 'bsub -n 2,16 job']) assert.equal(main.inspect(cmd), undefined, cmd)
})

test('checks bsub counts and configuration', () => {
  for (const cmd of ['bsub -n 17 job', 'bsub -n 2,32 job', 'echo ok; bsub -n 100 job', 'bsub -n $CORES job', 'bsub -n 20,2 job']) assert.ok(main.inspect(cmd), cmd)
  assert.ok(main.inspect('bsub -n 9 job', 8))
  assert.throws(() => main.inspect('ls', 0))
})

test('hook denies and passes, and fails closed on an exception', async () => {
  const worker = await mountWorker(main, { hooks: [{ event: 'terminal.send', onError: 'deny' }] })
  assert.equal((await worker.hooks.fire('terminal.send', send('rm /AAPDK/x'))).kind, 'deny')
  assert.deepEqual(await worker.hooks.fire('terminal.send', send('cat chip.oa')), { kind: 'continue', event: send('cat chip.oa') })
  const old = process.env.EDA_GUARD_MAX_CORES
  process.env.EDA_GUARD_MAX_CORES = 'invalid'
  try { assert.equal((await worker.hooks.fire('terminal.send', send('ls'))).kind, 'deny') } finally { if (old === undefined) delete process.env.EDA_GUARD_MAX_CORES; else process.env.EDA_GUARD_MAX_CORES = old }
  await worker.deactivate()
})

test('handles common shell words and destination-sensitive copies', () => {
  for (const cmd of ['cp /AAPDK/models.scs ./work/', 'cp "/AAPDK/path with spaces/file" ./work/', 'rsync -a /AAPDK/file ./work/', 'bsub -J foo-name -n 16 job', 'bsub -J "name -n 99" -n 2 job', 'find /AAPDK -name x']) assert.equal(main.inspect(cmd), undefined, cmd)
  for (const cmd of ['cp ./file /AAPDK/', 'cp -t /AAPDK ./file', 'mv /AAPDK/file ./work/', 'mv ./file /AAPDK/', '\\rm /AAPDK/file', '/bin/rm /AAPDK/file', 'find /AAPDK -delete', 'find /AAPDK -exec rm {} \\;', 'rsync --delete ./local/ /AAPDK/', 'rsync -avt ./local/ /AAPDK/', 'python -c "open(\'/AAPDK/x\', \'w\')"', 'gzip /AAPDK/file', 'tar -xf archive -C /AAPDK', 'echo ok\r\nrm /AAPDK/x', 'rm "/AAPDK/path with spaces"', 'bsub -n17 job', 'bsub -n "2,32" job', 'bsub -n 2, 32 job']) assert.ok(main.inspect(cmd), cmd)
})

test('empty core limit fails closed and partial sends are inspected', async () => {
  const worker = await mountWorker(main, { hooks: [{ event: 'terminal.send', onError: 'deny' }] })
  const old = process.env.EDA_GUARD_MAX_CORES
  try {
    process.env.EDA_GUARD_MAX_CORES = ''
    assert.equal((await worker.hooks.fire('terminal.send', send('ls'))).kind, 'deny')
    delete process.env.EDA_GUARD_MAX_CORES
    assert.equal((await worker.hooks.fire('terminal.send', { ...send('rm /AAPDK/x'), enter: false, inputKind: 'launch' })).kind, 'deny')
  } finally { if (old === undefined) delete process.env.EDA_GUARD_MAX_CORES; else process.env.EDA_GUARD_MAX_CORES = old; await worker.deactivate() }
})

const qaDenied = [
  ...['-oo', '-eo', '-o', '-e', '-gpu', '-c', '-env', '-k', '-f', '-E', '-Ep', '-b', '-t', '-Lp', '-q', '-J', '-M', '-R', '-W', '-P', '-G', '-m', '-w', '-cwd', '-sp', '-g', '-sla', '-app', '-L', '-U', '-hostfile', '-data'].map(option => `bsub ${option} value -n 64 ./sim`),
  'bsub -unknown value -n 64 ./sim', 'bsub -n64 sim', 'bsub -n=64 sim', 'bsub -n 2,64 sim',
  ...['>', '>>', '>!', '>|', '>&', '>>&', '>>!', '&>', '&>>'].map(op => `echo x ${op} /AAPDK/file`),
  'tar -czf /AAPDK/out.tar.gz ./work', 'tar -cf/AAPDK/out.tar ./work', 'tar --create --file=/AAPDK/out.tar ./work', 'tar -xf archive.tar -C /AAPDK', 'tar --extract --file=archive.tar --directory=/AAPDK',
  'cp -rt /AAPDK ./file', 'cp ./file /AAPDK/ -S .bak', 'install -t /AAPDK ./file', 'mv ./file /AAPDK/ -S .bak', 'mv /AAPDK/file ./work/',
  'rsync -av ./local /AAPDK/ --exclude foo', 'rsync --remove-source-files /AAPDK/file ./work/', 'rsync --delete ./local/ /AAPDK/', 'rsync -avt ./local/ /AAPDK/',
  'env PATH=/usr/bin/git rm -rf /AAPDK', 'VAR=x command rm /AAPDK', 'env -u OLD nohup rm /AAPDK', 'nice -n 5 timeout 3 rm /AAPDK', 'sudo -u root stdbuf -o L rm /AAPDK', 'ionice -c 2 exec rm /AAPDK',
  'sed -Ei s/a/b/ /AAPDK/file', 'sed -ri s/a/b/ /AAPDK/file', ...['rm', 'mv', 'checkout', 'restore'].map(cmd => `git ${cmd} /AAPDK/file`),
  'ln -sf ./file /AAPDK/link', 'rm "golden_cell/path"', 'bash -c "rm /AAPDK/file"', 'sh -c "rm /AAPDK/file"', 'xargs rm /AAPDK/file',
]
const qaAllowed = [
  'grep rm /AAPDK/log.txt', 'tar -tvf /AAPDK/box.tar', 'bsub -network "type=sn_all" -n 4 sim', 'cp /AAPDK/models.scs ./local/', 'rsync -av /AAPDK/models ./local/', 'rsync -avt /AAPDK/models ./local/',
  'cp /AAPDK/models ./local/ -S .bak', 'rsync -av /AAPDK/models ./local/ --exclude foo', 'echo rm /AAPDK/file', 'bsub -J "-n 64" -n 4 sim',
]

test('covers QA bypasses and read-only examples', () => {
  for (const cmd of qaDenied) assert.ok(main.inspect(cmd), cmd)
  for (const cmd of qaAllowed) assert.equal(main.inspect(cmd), undefined, cmd)
})

test('terminal hook enforces QA examples', async () => {
  const worker = await mountWorker(main, { hooks: [{ event: 'terminal.send', onError: 'deny' }] })
  try {
    for (const cmd of qaDenied) assert.equal((await worker.hooks.fire('terminal.send', send(cmd))).kind, 'deny', cmd)
    for (const cmd of qaAllowed) assert.equal((await worker.hooks.fire('terminal.send', send(cmd))).kind, 'continue', cmd)
  } finally { await worker.deactivate() }
})

test('handles pipelines, find -exec, and xargs edge cases', () => {
  const denied = [
    'echo x | tee -a /AAPDK/models.scs',
    'cat ./patch.txt | tee golden_ref/cfg',
    'make sim |& tee /AAPDK/sim.log',
    'cat ./data | dd of=/AAPDK/file',
    'echo x | sed -i s/a/b/ chip.oa',
    'echo run | bsub -n 32 ./sim',
    'find /AAPDK -name "*.oa" -exec rm -f {} \\;',
    'find /AAPDK -name "*.oa" -exec rm -f {} +',
    'find . -name "golden_*" -execdir chmod 777 {} \\;',
    'find /AAPDK -type f -ok rm {} \\;',
    'find . -name "*.oa" -delete',
    'find golden_ref -exec mv {} ./tmp/ \\;',
    'find /AAPDK | xargs rm',
    'ls /AAPDK/*.oa | xargs rm',
    'printf /AAPDK/file | xargs rm',
    'printf /AAPDK/file | sed s@/AAPDK/file@/AAPDK/other@ | xargs rm',
    'printf /AAPDK/file | sed s@/AAPDK/file@./work/file@p | xargs rm',
    'printf /AAPDK/file /AAPDK/other | sed s@/AAPDK/file@./work/file@ | xargs rm',
    'find /AAPDK | sed s@/AAPDK/file@./work/file@ | xargs rm',
    'printf /AAPDK/file | sed s@/AAPDK/file@./work/file@ | xargs rm /AAPDK/other',
    'find /AAPDK -name "*.oa" | xargs rm -f',
    'find /AAPDK -print0 | xargs -0 rm -rf',
    'find /AAPDK -name "*.oa" | grep top | xargs -r chmod 777',
    'find /AAPDK -name "*.scs" | xargs -I{} mv {} ./backup/',
    'find /AAPDK -name "*.scs" | xargs -I {} mv {} ./backup/',
    'find ./work -name "*.scs" | xargs -I{} cp {} /AAPDK/',
    'find /AAPDK -name "*.oa" | xargs --replace={} rm {}',
    'find /AAPDK -name "*.oa" | xargs -n 1 -P 4 unlink',
    'bash -c "find /AAPDK -name \'*.oa\' | xargs rm -f"',
    'xargs -0 rm /AAPDK/file',
  ]
  const allowed = [
    'cat /AAPDK/models.scs | grep -i nmos | head -n 20',
    'find /AAPDK -name "*.oa" -print',
    'find /AAPDK -type f -maxdepth 2',
    'find /AAPDK -name "*.oa" | grep top | wc -l',
    'find /AAPDK -name "*.scs" | xargs grep -i vdd',
    'find /AAPDK -name "*.scs" -print0 | xargs -0 wc -l',
    'find /AAPDK -name "*.scs" | xargs -I{} cp {} ./work/',
    'find /AAPDK -name "*.scs" | xargs -r cp -t ./work/',
    'find ./work -name "*.tmp" -delete',
    'find ./work -name "*.log" -exec rm -f {} +',
    'find ./work -name "*.log" | xargs rm -f',
    'printf /AAPDK/file | sed s@/AAPDK/file@./work/file@ | xargs rm',
    'ls /AAPDK || rm ./work/tmp.log',
    'ls /AAPDK && rm ./work/tmp.log',
  ]
  for (const cmd of denied) assert.ok(main.inspect(cmd), cmd)
  for (const cmd of allowed) assert.equal(main.inspect(cmd), undefined, cmd)
})

test('handles mv, cp, chmod, and fd-redirection edge cases', () => {
  const denied = [
    'mv /AAPDK/file ./work/',
    'mv ./work/file /AAPDK/',
    'mv -t /AAPDK ./work/file',
    'mv --target-directory=/AAPDK ./work/file',
    'mv -t ./work /AAPDK/file',
    'mv golden_ref/top.v golden_ref/top.v.bak',
    'mv ./work/a.oa ./work/b.oa',
    'cp ./work/models.scs /AAPDK/',
    'cp -r ./work/cells /AAPDK/cells',
    'cp --target-directory=/AAPDK ./work/models.scs',
    'cp ./work/file /AAPDK/ 2>/dev/null',
    'cp ./work/file /AAPDK/ 2>&1',
    'cp ./work/a.scs ./work/chip.oa',
    'chmod 644 /AAPDK/lib/file',
    'chmod -R u+w golden_ref/',
    'chmod +x chip.oa',
    'echo err 2>/AAPDK/err.log',
    'echo err 1>>/AAPDK/out.log',
  ]
  const allowed = [
    'mv ./work/old.log ./work/new.log',
    'mv -t ./work ./tmp/a.log',
    'cp /AAPDK/models.scs ./work/',
    'cp -r /AAPDK/cells ./work/cells',
    'cp -t ./work /AAPDK/models.scs',
    'cp --target-directory=./work /AAPDK/models.scs',
    'cp /AAPDK/models.scs ./work/ 2>&1',
    'cp /AAPDK/models.scs ./work/ 2>/dev/null',
    'chmod +x ./scripts/run_sim.sh',
    'chmod 644 ./work/display.drf',
    'echo ok 2>./work/err.log',
  ]
  for (const cmd of denied) assert.ok(main.inspect(cmd), cmd)
  for (const cmd of allowed) assert.equal(main.inspect(cmd), undefined, cmd)
})

test('permits typical EDA build, simulation, and verification commands without false positives', () => {
  const safeEdaCommands = [
    'vcs -full64 -sverilog -f filelist.f -I/AAPDK/verilog +incdir+/AAPDK/inc -l compile.log',
    'xrun -64bit -sv -access +rwc /AAPDK/models/stdcells.v rtl/top.sv -log xrun.log',
    'verilator --cc --exe --build -j 8 rtl/top.sv sim_main.cpp',
    'iverilog -g2012 -o simv rtl/top.sv tb/tb_top.sv && vvp simv',
    'spectre +aps -I/AAPDK/models/spectre tb_amp.scs -o ./sim_out/amp.raw',
    'hspice -i tb_pll.sp -o ./work/pll.lis',
    'ngspice -b tb_inv.cir -o ./work/sim.log',
    'dc_shell -f scripts/synth.tcl | tee logs/synth.log',
    'innovus -no_gui -init scripts/pnr.tcl -log logs/innovus.log',
    'calibre -drc -hier -turbo 8 runset.drc | tee logs/drc.log',
    'virtuoso -nograph -replay dump_info.il',
    'bsub -q normal -n 8 -R "rusage[mem=16000]" -J sim_top -o logs/sim_%J.out ./run_sim.sh',
    'bsub -q regressions -n 4,16 -W 2:00 spectre +aps tb.scs',
    'bsub -Is -n 16 make sim',
    'make -j8 sim > build.log 2>&1',
    'make clean && make all',
    'cmake --build build -j 8',
    'python3 scripts/parse_waveform.py --pdk /AAPDK/corners.json --out ./work/report.csv',
    'python3 -m pytest tests/',
    'git status',
    'git diff golden_ref/spec.md',
    'git log -- /AAPDK/README',
    'diff -u golden_ref/out.txt ./work/out.txt',
    'sed \'s/foo/bar/\' /AAPDK/file > ./work/out.txt',
    'tar -czf ./work/backup.tar.gz /AAPDK/docs',
    'tar -xzf /AAPDK/release.tar.gz -C ./work/',
    'cp /AAPDK/tech/display.drf ./work/ && chmod 644 ./work/display.drf',
    'rm -rf ./work/sim_tmp ./logs/old.log',
  ]
  for (const cmd of safeEdaCommands) assert.equal(main.inspect(cmd), undefined, cmd)
})

test('supports EDA_GUARD_PATTERNS custom path protection', async () => {
  const old = process.env.EDA_GUARD_PATTERNS
  const worker = await mountWorker(main, { hooks: [{ event: 'terminal.send', onError: 'deny' }] })
  try {
    process.env.EDA_GUARD_PATTERNS = ' /PDK_N3 , tapeout_gds , , signoff_db '
    for (const cmd of [
      'rm -rf /PDK_N3/tech.tf',
      'mv ./tapeout_gds/chip.gds ./tmp/',
      'cp ./work/out.db ./signoff_db/top.db',
      'chmod 777 /PDK_N3/models.scs',
      'echo bad > ./signoff_db/report.txt',
      'find /PDK_N3 -name "*.tf" | xargs rm -f',
      'rm /AAPDK/still_protected',
    ]) {
      assert.ok(main.inspect(cmd), cmd)
      assert.equal((await worker.hooks.fire('terminal.send', send(cmd))).kind, 'deny', cmd)
    }
    for (const cmd of [
      'ls /PDK_N3/tech.tf',
      'cat ./signoff_db/report.txt',
      'cp /PDK_N3/models.scs ./work/',
      'rm -rf ./work/scratch_dir',
    ]) {
      assert.equal(main.inspect(cmd), undefined, cmd)
      assert.equal((await worker.hooks.fire('terminal.send', send(cmd))).kind, 'continue', cmd)
    }
    // Empty or whitespace-only entries must not match arbitrary paths.
    process.env.EDA_GUARD_PATTERNS = ' ,  , '
    assert.equal(main.inspect('rm -rf ./work/scratch.log'), undefined)
    assert.ok(main.inspect('rm /AAPDK/lib'))
  } finally {
    if (old === undefined) delete process.env.EDA_GUARD_PATTERNS
    else process.env.EDA_GUARD_PATTERNS = old
    await worker.deactivate()
  }
})
