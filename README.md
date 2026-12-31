# EDA Guard

An Orca trusted-worker hook that inspects command text sent through `terminal.send` before Orca writes it to a terminal. Install it as an Orca plugin and approve its hook access. Orca 1.4.248 or newer is required.

The hook is configured with `onError: "deny"` so worker exceptions, invalid configuration, or hook timeouts fail closed.

## Protection Rules

| Rule | Denied examples | Allowed examples |
| --- | --- | --- |
| Protected IC paths (`/AAPDK`, `*.oa`, `golden_*`, or configured patterns) | `rm -rf /AAPDK/lib`, `mv cell.oa backup`, `cp ./work/a /AAPDK/`, `chmod 777 golden_cell`, `echo x > golden_ref`, `sed -i s/a/b/ cell.oa`, `find /AAPDK -name "*.oa" \| xargs rm -f`, `git clean -fd -- golden_ref` | `ls /AAPDK`, `cat cell.oa`, `cp /AAPDK/models.scs ./work/`, `find /AAPDK -name "*.scs" \| xargs grep -i vdd`, `vcs -full64 -I/AAPDK/verilog rtl/top.sv` |
| LSF core limits (`bsub -n`) | `bsub -n 17 job`, `bsub -n 2,32 job`, `bsub -n $CORES job` (with default limit `16`) | `bsub -n 16 job`, `bsub -n 2,16 job`, `bsub -q normal -n 8 ./run_sim.sh` |

The path rule checks common destructive commands — including `rm`, `mv`, `chmod`, `chown`, `truncate`, `dd`, `cp`, `install`, `ln`, `rsync`, `tar` (write/extract), `gzip`/`gunzip`, `unlink`, `shred`, `rmdir`, `find -delete`/`-exec`/`-execdir`/`-ok`, `xargs` (including piped paths from upstream commands), `tee`, in-place `sed`, `git clean`/`reset`/`rm`/`mv`/`checkout`/`restore`, and output/fd redirections (`>`, `>>`, `2>`, etc.).

For piped `xargs`, protected paths remain protected through unknown transforms. A literal `printf` followed by a single literal `sed` substitution is recognized when it rewrites the complete input to a safe path; more complex rewrites are treated conservatively.

- Copy and sync commands (`cp`, `install`, `ln`, `rsync`) inspect their destination so copying *from* a protected PDK into a local work directory remains allowed.
- Move commands (`mv`, `rsync --remove-source-files`) inspect both source and destination.
- `python -c` referencing a protected path and non-literal `bsub -n` values (e.g. `$CORES`) are conservatively denied because their runtime effect cannot be verified statically.

## Configuration

Set environment variables in the Orca worker's environment before starting Orca:

| Variable | Default | Description |
| --- | --- | --- |
| `EDA_GUARD_MAX_CORES` | `16` | Maximum allowed `bsub -n` core count (positive safe integer). An empty or invalid value fails closed (`deny`). |
| `EDA_GUARD_PATTERNS` | *(empty)* | Comma-separated additional literal path substrings to protect alongside the built-in `/AAPDK`, `*.oa`, and `golden_*` rules. |

Example shell configuration before launching Orca:

```sh
export EDA_GUARD_MAX_CORES=8
export EDA_GUARD_PATTERNS="/PDK_N3,tapeout_gds,signoff_db"
```

Notes on `EDA_GUARD_PATTERNS`:
- Entries are split on commas, trimmed of surrounding whitespace, and empty entries are ignored.
- Matching is a case-sensitive literal substring check against command operands and redirection targets, applied in addition to the built-in rules.
- Read-only commands and copying *from* a matched path into a non-protected destination remain allowed.

## Security Scope: Lightweight Guardrail vs. OS-Level Access Control

EDA Guard is a **lightweight mistake-prevention guardrail**, **not** an OS-level access control or security boundary.

| Aspect | EDA Guard (Lightweight Guardrail) | OS / Cluster Access Control |
| --- | --- | --- |
| Mechanism | Static text inspection of `terminal.send` payloads before reaching the PTY | Kernel / filesystem permissions, ACLs, mount flags, and scheduler policies |
| What it stops | Accidental destructive commands on protected paths and excessive `bsub -n` requests | Unauthorized writes, indirect mutations, and resource abuse regardless of syntax |
| Known coverage limits | Can be bypassed by shell variables, aliases, scripts/Makefiles, symlinks, relative working directories, split multi-send input, unsupported tools/syntax, manual typing, or non-terminal agent tools | Enforced on every syscall and job submission at runtime |

Important limitations to keep in mind:
- **Per-send static inspection**: Each `terminal.send` event is inspected independently (including sends without Enter). Splitting a command across multiple sends can bypass the guard, and it cannot reconstruct text already in the terminal buffer.
- **No runtime resolution**: The guard does not resolve symlinks, environment variables, shell functions, or the terminal's current working directory.
- **Fail-closed scope**: `onError: "deny"` ensures worker crashes, invalid `EDA_GUARD_MAX_CORES` values, and hook timeouts deny the send, but it cannot close static-inspection limits.
- **Defense in depth**: Always protect real PDKs, `.oa` databases, golden references, and compute queues using read-only POSIX/ACL permissions, LSF queue policies, version control, immutable backups, and human review.

## Development & Verification

Run the Orca plugin checks from the repository root:

```sh
orca plugin validate . --json
orca plugin check . --json
orca plugin test . --json
```

CI validation in [`.github/workflows/validate.yml`](.github/workflows/validate.yml) checks the `orca-plugin.json` manifest, runs TypeScript type-checking (`tsc --noEmit`), and executes the full `src/worker.test.ts` suite on every push and pull request.
