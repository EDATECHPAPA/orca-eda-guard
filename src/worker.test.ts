import { assert, mountWorker, test } from 'orca/testing'
import * as main from './worker'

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
