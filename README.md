# EDA Guard

An Orca trusted-worker hook that checks text sent through `terminal.send` before Orca sends it. Install it as an Orca plugin and approve its hook access. Orca 1.4.248 or newer is required. The hook is configured to deny if its worker fails or times out.

| Rule | Denied examples | Allowed examples |
| --- | --- | --- |
| Protected IC paths | `rm /AAPDK/lib`, `mv cell.oa backup`, `echo x > golden_ref`, `sed -i s/a/b/ cell.oa`, `git clean -fd -- golden_ref` | `ls /AAPDK`, `cat cell.oa`, `cp /AAPDK/models.scs ./work/` |
| LSF cores | `bsub -n 17 job`, `bsub -n 2,32 job` with the default limit | `bsub -n 16 job`, `bsub -n 2,16 job` |

The path rule checks common destructive commands, including `rm`, `mv`, `chmod`, `chown`, `truncate`, `dd`, `cp`, `rsync`, `find -delete` and `find -exec`, `tee`, in-place `sed`, `git clean`, `git reset`, and output redirection. It checks common command chains and quoted paths; copy and sync checks target their destination, while moves also check their source. Python `-c` with a protected path is conservatively denied. A nonliteral `bsub -n` is denied because its value cannot be verified.

Set environment variables in the Orca worker's environment before starting Orca:

| Variable | Default | Purpose |
| --- | --- | --- |
| `EDA_GUARD_MAX_CORES` | `16` | Maximum allowed `bsub -n` core count; a positive integer. An invalid value fails closed. |
| `EDA_GUARD_PATTERNS` | empty | Comma-separated additional literal path substrings to protect. |

This guard inspects command text, not actual filesystem operations. Shell variables, aliases, scripts, symlinks, working directories, indirect commands and unsupported shell syntax or tools can bypass it. Each send is inspected independently, including sends without Enter: splitting a command over multiple sends can bypass the guard, and it cannot reconstruct text already in the terminal. Manual typing and agent prompts are not covered by this hook. `onError: "deny"` handles worker errors and timeouts, not these coverage limits. It does not replace filesystem permissions, scheduler policy, backups, or human review. Protect parent directories and indirect paths using those controls.

Run `orca plugin validate . --json`, `orca plugin check . --json`, and `orca plugin test . --json` from the repository root.
